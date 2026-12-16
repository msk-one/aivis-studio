import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { buildHyperFramesChildEnv } from "../hyperframes/index.js";
import type {
  StudioConfig,
  SynthesizedVoiceClip,
  VoiceoverSegmentPlan,
  WordTimestamp,
} from "../types/core.js";

const execFileAsync = promisify(execFile);

export const ELEVENLABS_API_BASE = "https://api.elevenlabs.io/v1" as const;
export const DEFAULT_ELEVENLABS_VOICE_ID = "SAz9YHcvj6GT2YYXdXww" as const;
export const DEFAULT_ELEVENLABS_MODEL_ID = "eleven_multilingual_v2" as const;

export type ActiveTtsProvider = "elevenlabs" | "heygen" | "none";

export interface ElevenLabsCharacterAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

export interface ElevenLabsWithTimestampsResponse {
  audio_base64?: string;
  alignment?: ElevenLabsCharacterAlignment | null;
  normalized_alignment?: ElevenLabsCharacterAlignment | null;
}

export type ExecScriptImpl = (
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

export interface SynthesizedVoiceResult {
  audioPath: string;
  durationSec: number;
  words: WordTimestamp[];
}

export interface SynthesizeElevenLabsVoiceInput {
  text: string;
  voiceId?: string;
  modelId?: string;
  apiKey: string;
  outputWavPath: string;
  idPrefix?: string;
  fetchImpl?: typeof fetch;
}

export interface SynthesizeHeyGenVoiceInput {
  text: string;
  voiceId?: string;
  outputWavPath: string;
  config: StudioConfig;
  idPrefix?: string;
  execImpl?: ExecScriptImpl;
}

export interface SynthesizeAllVoiceSegmentsInput {
  segments: VoiceoverSegmentPlan[];
  outputDir: string;
  config: StudioConfig;
  fetchImpl?: typeof fetch;
  execImpl?: ExecScriptImpl;
  /** Optional override for testing `~/.hyperframes/credentials` auto-detection. */
  credentialsPath?: string;
}

// ---------------------------------------------------------------------------
// Shared Filename & FFmpeg / FFprobe Utilities
// ---------------------------------------------------------------------------

export function sanitizeFilename(raw: string, fallback = "asset"): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned : fallback;
}

export async function runFfmpeg(
  args: string[],
  timeoutMs = 120_000,
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync("ffmpeg", args, {
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  return { stdout, stderr };
}

export async function runFfprobe(
  args: string[],
  timeoutMs = 30_000,
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync("ffprobe", args, {
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  return { stdout, stderr };
}

/** Probe exact media duration in seconds using ffprobe. */
export async function probeMediaDurationSec(filePath: string): Promise<number> {
  const { stdout } = await runFfprobe([
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    filePath,
  ]);
  const parsed = Number.parseFloat(stdout.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    // Fallback to stream duration if container format duration is N/A
    const streamProbe = await runFfprobe([
      "-v",
      "error",
      "-select_streams",
      "a:0",
      "-show_entries",
      "stream=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    const streamDur = Number.parseFloat(streamProbe.stdout.trim());
    if (!Number.isFinite(streamDur) || streamDur <= 0) {
      throw new Error(`Unable to probe valid duration for ${filePath} (got "${stdout.trim()}")`);
    }
    return streamDur;
  }
  return parsed;
}

/** Check whether a media file contains at least one audio stream. */
export async function probeMediaHasAudio(filePath: string): Promise<boolean> {
  try {
    const { stdout } = await runFfprobe([
      "-v",
      "error",
      "-select_streams",
      "a",
      "-show_entries",
      "stream=index",
      "-of",
      "csv=p=0",
      filePath,
    ]);
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Deterministic Word Alignment Helpers
// ---------------------------------------------------------------------------

/** Estimate English syllable count for deterministic proportional timing weights. */
function estimateSyllables(word: string): number {
  const letters = word.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (letters.length === 0) return 1;
  if (letters.length <= 3) return 1;
  const trimmed = letters.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  const vowelGroups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, vowelGroups ? vowelGroups.length : 1);
}

/** Clamp and enforce strict monotonic order within `[offsetSec, offsetSec + durationSec]`. */
function normalizeBoundedWordTimings(
  rawWords: WordTimestamp[],
  offsetSec: number,
  durationSec: number,
): WordTimestamp[] {
  if (rawWords.length === 0) return [];
  const minT = offsetSec;
  const maxT = offsetSec + Math.max(0.05, durationSec);
  const minWordDur = Math.min(0.04, (maxT - minT) / Math.max(1, rawWords.length * 2));

  const out: WordTimestamp[] = [];
  let prevEnd = minT;

  for (let i = 0; i < rawWords.length; i++) {
    const w = rawWords[i];
    if (!w || !w.text.trim()) continue;

    let start = Math.max(prevEnd, Math.min(maxT - minWordDur, w.startSec));
    let end = Math.max(start + minWordDur, Math.min(maxT, w.endSec));

    if (end > maxT) {
      end = maxT;
      start = Math.max(minT, Math.min(start, end - 0.005));
    }

    out.push({
      ...w,
      text: w.text.trim(),
      startSec: Number(start.toFixed(4)),
      endSec: Number(end.toFixed(4)),
    });
    prevEnd = end;
  }

  return out;
}

/**
 * Deterministic character + syllable-weighted fallback aligner.
 * Guarantees every word gets clean, strictly monotonic `[startSec, endSec]`
 * timings bounded inside `[offsetSec, offsetSec + durationSec]`.
 */
export function buildProportionalWordTimestamps(
  text: string,
  durationSec: number,
  offsetSec = 0,
  idPrefix = "w",
): WordTimestamp[] {
  const rawTokens = text
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  if (rawTokens.length === 0 || !Number.isFinite(durationSec) || durationSec <= 0) {
    return [];
  }

  const safeDuration = Math.max(0.08, durationSec);
  const leadPad = Math.min(0.03, safeDuration * 0.04);
  const tailPad = Math.min(0.04, safeDuration * 0.05);
  const activeSpan = Math.max(0.04, safeDuration - leadPad - tailPad);

  const wordWeights: number[] = [];
  const pauseWeights: number[] = [];

  for (let i = 0; i < rawTokens.length; i++) {
    const token = rawTokens[i] ?? "";
    const alphaLen = Math.max(1, token.replace(/[^a-zA-Z0-9]/g, "").length);
    const syllables = estimateSyllables(token);
    const weight = 0.45 * alphaLen + 0.55 * (syllables * 2.4) + 0.8;
    wordWeights.push(weight);

    if (i < rawTokens.length - 1) {
      if (/[.!?]["']?$/.test(token)) {
        pauseWeights.push(2.2);
      } else if (/[,;:—–-]["']?$/.test(token)) {
        pauseWeights.push(1.1);
      } else {
        pauseWeights.push(0.22);
      }
    } else {
      pauseWeights.push(0);
    }
  }

  const totalWeight =
    wordWeights.reduce((acc, w) => acc + w, 0) +
    pauseWeights.reduce((acc, p) => acc + p, 0);

  const results: WordTimestamp[] = [];
  let cursor = offsetSec + leadPad;
  const maxEnd = offsetSec + safeDuration;

  for (let i = 0; i < rawTokens.length; i++) {
    const token = rawTokens[i] ?? "";
    const wDur = ((wordWeights[i] ?? 1) / totalWeight) * activeSpan;
    const pDur = ((pauseWeights[i] ?? 0) / totalWeight) * activeSpan;

    const startSec = Number(Math.min(cursor, maxEnd - 0.01).toFixed(4));
    const rawEnd = cursor + Math.max(0.03, wDur);
    const endSec = Number(
      Math.min(maxEnd, Math.max(startSec + 0.01, rawEnd)).toFixed(4),
    );

    results.push({
      id: `${idPrefix}_${i}`,
      text: token,
      startSec,
      endSec,
    });

    cursor = Math.min(maxEnd, cursor + wDur + pDur);
  }

  return normalizeBoundedWordTimings(results, offsetSec, safeDuration);
}

/**
 * Convert ElevenLabs character-level alignment arrays into clean, strictly monotonic
 * word tokens (`endSec > startSec`, non-decreasing start times, no empty tokens).
 */
export function characterAlignmentToWords(
  alignment: ElevenLabsCharacterAlignment | null | undefined,
  offsetSec = 0,
  idPrefix = "w",
): WordTimestamp[] {
  if (
    !alignment ||
    !Array.isArray(alignment.characters) ||
    !Array.isArray(alignment.character_start_times_seconds) ||
    !Array.isArray(alignment.character_end_times_seconds)
  ) {
    return [];
  }

  const len = Math.min(
    alignment.characters.length,
    alignment.character_start_times_seconds.length,
    alignment.character_end_times_seconds.length,
  );
  if (len === 0) return [];

  const rawWords: WordTimestamp[] = [];
  let currentChars: string[] = [];
  let currentStart: number | null = null;
  let currentEnd: number | null = null;
  let wordIdx = 0;

  const flush = (): void => {
    if (currentChars.length === 0) return;
    const text = currentChars.join("").trim();
    currentChars = [];
    const s = currentStart;
    const e = currentEnd;
    currentStart = null;
    currentEnd = null;
    if (!text) return;

    const startSec = offsetSec + (s !== null && Number.isFinite(s) && s >= 0 ? s : 0);
    const endSec =
      offsetSec + (e !== null && Number.isFinite(e) && e >= 0 ? e : Math.max(0, s ?? 0) + 0.02);

    rawWords.push({
      id: `${idPrefix}_${wordIdx++}`,
      text,
      startSec,
      endSec,
    });
  };

  for (let i = 0; i < len; i++) {
    const ch = alignment.characters[i] ?? "";
    const chStart = alignment.character_start_times_seconds[i];
    const chEnd = alignment.character_end_times_seconds[i];

    if (ch.length === 0 || /^\s+$/.test(ch)) {
      flush();
      continue;
    }

    // Handle multi-character tokens that embed whitespace safely
    if (/\s/.test(ch)) {
      for (const subCh of ch) {
        if (/\s/.test(subCh)) {
          flush();
        } else {
          if (currentStart === null && typeof chStart === "number" && Number.isFinite(chStart)) {
            currentStart = chStart;
          }
          if (typeof chEnd === "number" && Number.isFinite(chEnd)) {
            currentEnd = chEnd;
          }
          currentChars.push(subCh);
        }
      }
      continue;
    }

    if (currentStart === null && typeof chStart === "number" && Number.isFinite(chStart)) {
      currentStart = chStart;
    }
    if (typeof chEnd === "number" && Number.isFinite(chEnd)) {
      currentEnd = chEnd;
    }
    currentChars.push(ch);
  }
  flush();

  if (rawWords.length === 0) return [];

  // Clamp strictly monotonic order with endSec > startSec
  const out: WordTimestamp[] = [];
  let prevEnd = offsetSec;
  for (const w of rawWords) {
    const start = Math.max(prevEnd, Number.isFinite(w.startSec) ? w.startSec : prevEnd);
    const rawEnd = Number.isFinite(w.endSec) ? w.endSec : start + 0.02;
    const end = Math.max(start + 0.01, rawEnd);
    out.push({
      ...w,
      startSec: Number(start.toFixed(4)),
      endSec: Number(end.toFixed(4)),
    });
    prevEnd = end;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Provider Resolution
// ---------------------------------------------------------------------------

function getHyperFramesCredentialsPath(overridePath?: string): string {
  if (overridePath) return overridePath;
  const cfgDir = process.env.HYPERFRAMES_CONFIG_DIR?.trim();
  if (cfgDir) {
    return path.join(cfgDir, "credentials");
  }
  return path.join(os.homedir(), ".hyperframes", "credentials");
}

/**
 * Determine which TTS provider is active for this run:
 * - `"none"`: skip voiceover synthesis cleanly.
 * - `"elevenlabs"`: ElevenLabs REST `/with-timestamps` (returns audio + exact word alignment in 1 call).
 * - `"heygen"`: HyperFrames HeyGen Starfish TTS script (`--words`, requires `hyperframesMode === "heygen"`).
 * - `"auto"`: HeyGen (when in `"heygen"` mode with API key or `~/.hyperframes/credentials`) -> ElevenLabs (when `elevenlabsApiKey` is set) -> `"none"`.
 */
export function resolveActiveTtsProvider(
  config: StudioConfig,
  options?: { credentialsPath?: string },
): ActiveTtsProvider {
  const requested = config.ttsProvider ?? "auto";

  if (requested === "none") {
    return "none";
  }

  if (requested === "elevenlabs") {
    return "elevenlabs";
  }

  if (requested === "heygen") {
    if (config.hyperframesMode !== "heygen") {
      throw new Error(
        'TTS provider "heygen" requires HyperFrames HeyGen mode. Pass --hf-mode heygen or set HYPERFRAMES_MODE=heygen.',
      );
    }
    return "heygen";
  }

  // requested === "auto"
  const credPath = getHyperFramesCredentialsPath(options?.credentialsPath);
  if (
    config.hyperframesMode === "heygen" &&
    (Boolean(config.heygenApiKey?.trim()) || existsSync(credPath))
  ) {
    return "heygen";
  }

  if (config.elevenlabsApiKey?.trim()) {
    return "elevenlabs";
  }

  return "none";
}

// ---------------------------------------------------------------------------
// ElevenLabs REST `/with-timestamps` TTS Adapter
// ---------------------------------------------------------------------------

/**
 * Synthesize a single voiceover clip via ElevenLabs REST API
 * `POST /v1/text-to-speech/{voiceId}/with-timestamps`.
 * Decodes `audio_base64`, transcodes to 48kHz stereo 16-bit PCM WAV, probes exact duration,
 * and converts character timestamps into word-level `WordTimestamp[]`.
 */
export async function synthesizeElevenLabsVoice(
  input: SynthesizeElevenLabsVoiceInput,
): Promise<SynthesizedVoiceResult> {
  const trimmedText = input.text.trim();
  if (!trimmedText) {
    throw new Error("ElevenLabs TTS input text must be non-empty.");
  }

  const apiKey = input.apiKey?.trim();
  if (!apiKey) {
    throw new Error(
      "Missing ELEVENLABS_API_KEY for ElevenLabs TTS synthesis. Set ELEVENLABS_API_KEY in .env or pass --tts none.",
    );
  }

  const voiceId = input.voiceId?.trim() || DEFAULT_ELEVENLABS_VOICE_ID;
  const modelId = input.modelId?.trim() || DEFAULT_ELEVENLABS_MODEL_ID;
  const idPrefix = input.idPrefix ?? "el_w";
  const fetchFn = input.fetchImpl ?? globalThis.fetch;

  if (typeof fetchFn !== "function") {
    throw new Error("Global fetch is unavailable for ElevenLabs TTS synthesis.");
  }

  const url = `${ELEVENLABS_API_BASE}/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`;
  const response = await fetchFn(url, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      text: trimmedText,
      model_id: modelId,
    }),
  });

  if (!response.ok) {
    let errText = "";
    try {
      errText = await response.text();
    } catch {
      errText = response.statusText || "unknown error";
    }
    throw new Error(
      `ElevenLabs TTS request failed (HTTP ${response.status}): ${errText.slice(0, 400)}`,
    );
  }

  const json = (await response.json()) as ElevenLabsWithTimestampsResponse;
  if (!json?.audio_base64 || typeof json.audio_base64 !== "string") {
    throw new Error("ElevenLabs TTS response did not include audio_base64.");
  }

  const audioBuffer = Buffer.from(json.audio_base64, "base64");
  if (audioBuffer.length === 0) {
    throw new Error("ElevenLabs TTS returned an empty audio payload.");
  }

  mkdirSync(path.dirname(input.outputWavPath), { recursive: true });
  const tempMp3Path = `${input.outputWavPath}.tmp.mp3`;
  writeFileSync(tempMp3Path, audioBuffer);

  try {
    await runFfmpeg([
      "-y",
      "-i",
      tempMp3Path,
      "-ar",
      "48000",
      "-ac",
      "2",
      "-c:a",
      "pcm_s16le",
      input.outputWavPath,
    ]);
  } finally {
    try {
      unlinkSync(tempMp3Path);
    } catch {
      // Ignore temp cleanup errors
    }
  }

  const durationSec = await probeMediaDurationSec(input.outputWavPath);

  let words = characterAlignmentToWords(json.alignment, 0, idPrefix);
  if (words.length === 0) {
    words = characterAlignmentToWords(json.normalized_alignment, 0, idPrefix);
  }
  if (words.length === 0) {
    words = buildProportionalWordTimestamps(trimmedText, durationSec, 0, idPrefix);
  }

  return {
    audioPath: input.outputWavPath,
    durationSec,
    words,
  };
}

// ---------------------------------------------------------------------------
// HeyGen HyperFrames Skill (`heygen-tts.mjs`) Adapter
// ---------------------------------------------------------------------------

function defaultExecScript(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      rejectPromise(new Error("HeyGen TTS script timed out after 120000ms"));
    }, 120_000);

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

interface HeyGenWordItem {
  id?: string;
  text?: string;
  start?: number;
  end?: number;
  startSec?: number;
  endSec?: number;
}

function parseHeyGenWordsJson(
  wordsJsonPath: string,
  durationSec: number,
  idPrefix: string,
): WordTimestamp[] {
  if (!existsSync(wordsJsonPath)) return [];
  try {
    const raw = JSON.parse(readFileSync(wordsJsonPath, "utf8")) as unknown;
    const list: HeyGenWordItem[] = Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object" && Array.isArray((raw as { words?: unknown }).words)
        ? ((raw as { words: HeyGenWordItem[] }).words ?? [])
        : [];

    const mapped: WordTimestamp[] = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || typeof item.text !== "string" || !item.text.trim()) continue;
      const start =
        typeof item.start === "number"
          ? item.start
          : typeof item.startSec === "number"
            ? item.startSec
            : NaN;
      const end =
        typeof item.end === "number"
          ? item.end
          : typeof item.endSec === "number"
            ? item.endSec
            : NaN;
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

      mapped.push({
        id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `${idPrefix}_${i}`,
        text: item.text.trim(),
        startSec: Math.max(0, start),
        endSec: Math.max(start + 0.01, end),
      });
    }

    return normalizeBoundedWordTimings(mapped, 0, Math.max(durationSec, 0.1));
  } catch {
    return [];
  }
}

/**
 * Synthesize a single voiceover clip via HyperFrames' HeyGen Starfish TTS script
 * (`skills/media-use/audio/scripts/heygen-tts.mjs`) with `--words` output.
 * Requires `config.hyperframesMode === "heygen"`.
 */
export async function synthesizeHeyGenVoice(
  input: SynthesizeHeyGenVoiceInput,
): Promise<SynthesizedVoiceResult> {
  const { config, outputWavPath } = input;
  if (config.hyperframesMode !== "heygen") {
    throw new Error(
      'HeyGen TTS requires HyperFrames HeyGen mode. Pass --hf-mode heygen or set HYPERFRAMES_MODE=heygen.',
    );
  }

  const trimmedText = input.text.trim();
  if (!trimmedText) {
    throw new Error("HeyGen TTS input text must be non-empty.");
  }

  mkdirSync(path.dirname(outputWavPath), { recursive: true });
  const scriptPath = path.join(
    config.hyperframesSubmoduleDir,
    "skills",
    "media-use",
    "audio",
    "scripts",
    "heygen-tts.mjs",
  );
  const wordsJsonPath = `${outputWavPath.replace(/\.wav$/i, "")}.words.json`;
  const voiceId = input.voiceId?.trim() || config.heygenVoiceId?.trim() || undefined;
  const idPrefix = input.idPrefix ?? "hg_w";

  const args = [
    scriptPath,
    "-o",
    outputWavPath,
    "--words",
    wordsJsonPath,
    ...(voiceId ? ["--voice", voiceId] : []),
    "--",
    trimmedText,
  ];

  const env = buildHyperFramesChildEnv(config);
  const execFn = input.execImpl ?? defaultExecScript;
  const res = await execFn(process.execPath, args, env);

  if (res.exitCode !== 0) {
    const details = [res.stderr, res.stdout].filter(Boolean).join("\n").trim().slice(0, 600);
    throw new Error(`HeyGen TTS script failed (exit ${res.exitCode}): ${details}`);
  }

  if (!existsSync(outputWavPath)) {
    throw new Error(`HeyGen TTS script completed but did not write WAV at ${outputWavPath}`);
  }

  const durationSec = await probeMediaDurationSec(outputWavPath);
  const parsedWords = parseHeyGenWordsJson(wordsJsonPath, durationSec, idPrefix);
  const words =
    parsedWords.length > 0
      ? parsedWords
      : buildProportionalWordTimestamps(trimmedText, durationSec, 0, idPrefix);

  return {
    audioPath: outputWavPath,
    durationSec,
    words,
  };
}

// ---------------------------------------------------------------------------
// Multi-Segment Orchestrator
// ---------------------------------------------------------------------------

function pickElevenLabsVoiceId(segmentVoiceName: string | undefined, config: StudioConfig): string {
  const candidate = segmentVoiceName?.trim() ?? "";
  // ElevenLabs voice IDs are opaque ~20-char alphanumeric IDs; ignore generic names like "Kore"
  if (/^[a-zA-Z0-9]{15,}$/.test(candidate)) {
    return candidate;
  }
  return config.elevenlabsVoiceId?.trim() || DEFAULT_ELEVENLABS_VOICE_ID;
}

function pickHeyGenVoiceId(
  segmentVoiceName: string | undefined,
  config: StudioConfig,
): string | undefined {
  const candidate = segmentVoiceName?.trim() ?? "";
  if (/^[a-fA-F0-9]{24,}$/.test(candidate)) {
    return candidate;
  }
  return config.heygenVoiceId?.trim() || undefined;
}

/**
 * Orchestrate voiceover synthesis for all blueprint segments using the resolved TTS provider
 * (`"elevenlabs"` | `"heygen"` | `"none"`). Returns `[]` cleanly when resolved provider is `"none"`.
 */
export async function synthesizeAllVoiceSegments(
  input: SynthesizeAllVoiceSegmentsInput,
): Promise<SynthesizedVoiceClip[]> {
  const { segments, outputDir, config, fetchImpl, execImpl, credentialsPath } = input;
  const provider = resolveActiveTtsProvider(config, { credentialsPath });

  if (provider === "none" || segments.length === 0) {
    return [];
  }

  if (provider === "elevenlabs" && !config.elevenlabsApiKey?.trim()) {
    throw new Error(
      'TTS provider is set to "elevenlabs" but ELEVENLABS_API_KEY is missing. Set ELEVENLABS_API_KEY in .env or pass --tts none.',
    );
  }

  mkdirSync(outputDir, { recursive: true });
  const nonEmptySegments = segments.filter((seg) => seg.text.trim().length > 0);
  if (nonEmptySegments.length === 0) {
    return [];
  }

  const clips = new Array<SynthesizedVoiceClip>(nonEmptySegments.length);
  const concurrency = Math.min(3, nonEmptySegments.length);
  let nextIndex = 0;

  const synthesizeSegment = async (seg: VoiceoverSegmentPlan): Promise<SynthesizedVoiceClip> => {
    const trimmed = seg.text.trim();
    const safeId = sanitizeFilename(seg.id, "vo_segment");
    const outputWavPath = path.join(outputDir, `${safeId}.wav`);

    const synthesized =
      provider === "elevenlabs"
        ? await synthesizeElevenLabsVoice({
            text: trimmed,
            voiceId: pickElevenLabsVoiceId(seg.voiceName, config),
            modelId: config.elevenlabsModelId || DEFAULT_ELEVENLABS_MODEL_ID,
            apiKey: config.elevenlabsApiKey ?? "",
            outputWavPath,
            idPrefix: `vo_${safeId}`,
            fetchImpl,
          })
        : await synthesizeHeyGenVoice({
            text: trimmed,
            voiceId: pickHeyGenVoiceId(seg.voiceName, config),
            outputWavPath,
            config,
            idPrefix: `vo_${safeId}`,
            execImpl,
          });

    return {
      id: seg.id,
      sceneIndex: seg.sceneIndex,
      offsetInSceneSec: seg.offsetInSceneSec,
      audioPath: synthesized.audioPath,
      durationSec: synthesized.durationSec,
      text: seg.text,
      words: synthesized.words,
    };
  };

  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const idx = nextIndex++;
      if (idx >= nonEmptySegments.length) break;
      clips[idx] = await synthesizeSegment(nonEmptySegments[idx]!);
    }
  });

  await Promise.all(workers);
  return clips;
}
