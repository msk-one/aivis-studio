import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import {
  createHyperFramesRunner,
  extractJsonPayload,
  type HyperFramesRunner,
} from "../hyperframes/index.js";
import type { StudioConfig } from "../types/core.js";
import { probeMediaDurationSec, runFfmpeg } from "./voice.js";

export const MUSIC_MODEL = "lyria-3.5" as const;
export const MUSIC_API_VERSION = "v1beta" as const;
export const MUSIC_TIMEOUT_MS = 180_000;
export const MAX_MUSIC_KEYFRAMES = 4;

export interface InteractionAudioPart {
  type?: string;
  data?: string;
  mime_type?: string;
}

export interface InteractionStepLike {
  type?: string;
  content?: Array<InteractionAudioPart & Record<string, unknown>>;
}

export interface MusicInteractionResponseLike {
  id?: string;
  output_audio?: {
    data?: string;
    mime_type?: string;
  } | null;
  steps?: InteractionStepLike[];
}

export interface MusicClientLike {
  interactions: {
    create(params: Record<string, unknown>): Promise<MusicInteractionResponseLike>;
  };
}

export interface GenerateBgmTrackInput {
  prompt: string;
  targetDurationSec: number;
  targetBpm?: number;
  instrumentalOnly?: boolean;
  keyframePaths?: string[];
  outputDir: string;
  apiKey?: string;
  client?: MusicClientLike;
}

export interface GeneratedBgmTrack {
  bgmPath: string;
  rawPath: string;
  durationSec: number;
  detectedMimeType: string;
  leadingSilenceTrimmedSec: number;
}

export interface SynthesizeBgmTrackInput {
  prompt: string;
  targetDurationSec: number;
  targetBpm?: number;
  instrumentalOnly?: boolean;
  keyframePaths?: string[];
  outputDir: string;
  workDir?: string;
  config: StudioConfig;
  client?: MusicClientLike;
  runner?: HyperFramesRunner;
}

export interface SynthesizedBgmTrackResult {
  bgmPath: string;
  durationSec: number;
  source: "local_file" | "heygen_catalog" | "lyria";
  leadingSilenceTrimmedSec: number;
}

export function createMusicClient(apiKey?: string): GoogleGenAI {
  const resolvedKey = apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  return new GoogleGenAI({
    apiKey: resolvedKey,
    httpOptions: {
      apiVersion: MUSIC_API_VERSION,
      timeout: MUSIC_TIMEOUT_MS,
    },
  });
}

/**
 * Extract audio payload from an Interactions API response.
 * Prefers `interaction.output_audio?.data`, falling back to scanning `interaction.steps`
 * for the last `model_output` step containing an `audio` content block.
 */
export function extractAudioFromInteraction(
  interaction: MusicInteractionResponseLike | null | undefined,
): { data: Buffer; mimeType: string } | null {
  if (!interaction) return null;

  if (interaction.output_audio?.data) {
    return {
      data: Buffer.from(interaction.output_audio.data, "base64"),
      mimeType: interaction.output_audio.mime_type ?? "audio/wav",
    };
  }

  const steps = interaction.steps ?? [];
  for (let s = steps.length - 1; s >= 0; s--) {
    const step = steps[s];
    if (!step || step.type !== "model_output") continue;
    const content = step.content ?? [];
    for (let c = content.length - 1; c >= 0; c--) {
      const part = content[c];
      if (part && part.type === "audio" && typeof part.data === "string" && part.data.length > 0) {
        return {
          data: Buffer.from(part.data, "base64"),
          mimeType: typeof part.mime_type === "string" ? part.mime_type : "audio/wav",
        };
      }
    }
  }

  return null;
}

/** Extract a single keyframe PNG from a video clip at `timestampSec` using FFmpeg. */
export async function extractClipKeyframePng(
  clipPath: string,
  timestampSec: number,
  outPngPath: string,
  maxWidth = 960,
): Promise<string | null> {
  if (!existsSync(clipPath)) return null;
  mkdirSync(path.dirname(outPngPath), { recursive: true });
  const safeTs = Math.max(0, timestampSec);
  try {
    await runFfmpeg(
      [
        "-y",
        "-ss",
        safeTs.toFixed(3),
        "-i",
        clipPath,
        "-frames:v",
        "1",
        "-vf",
        `scale='min(${maxWidth},iw)':-2`,
        outPngPath,
      ],
      30_000,
    );
    return existsSync(outPngPath) ? outPngPath : null;
  } catch {
    return null;
  }
}

/** Detect raw audio format extension from mime_type and file magic bytes. */
export function detectRawAudioFormat(
  data: Buffer,
  mimeType: string,
): { ext: ".mp3" | ".wav" | ".ogg" | ".bin"; normalizedMime: string } {
  const lower = mimeType.toLowerCase();
  const isRiff =
    data.length >= 12 &&
    data.subarray(0, 4).toString("ascii") === "RIFF" &&
    data.subarray(8, 12).toString("ascii") === "WAVE";
  const isId3OrMp3 =
    data.length >= 3 &&
    (data.subarray(0, 3).toString("ascii") === "ID3" ||
      (data[0] === 0xff && ((data[1] ?? 0) & 0xe0) === 0xe0));

  if (isRiff || lower.includes("wav")) {
    return { ext: ".wav", normalizedMime: "audio/wav" };
  }
  if (isId3OrMp3 || lower.includes("mpeg") || lower.includes("mp3")) {
    return { ext: ".mp3", normalizedMime: "audio/mpeg" };
  }
  if (lower.includes("ogg") || lower.includes("opus")) {
    return { ext: ".ogg", normalizedMime: "audio/ogg" };
  }
  return { ext: ".mp3", normalizedMime: mimeType || "audio/mpeg" };
}

/**
 * Inspect leading silence duration using FFmpeg `silencedetect`.
 * Returns how many seconds of dead leading silence exist starting at t=0 (capped at 4s).
 */
export async function detectLeadingSilenceSec(
  audioPath: string,
  noiseDb = -42,
): Promise<number> {
  try {
    const { stderr } = await runFfmpeg(
      [
        "-hide_banner",
        "-i",
        audioPath,
        "-af",
        `silencedetect=noise=${noiseDb}dB:d=0.12`,
        "-f",
        "null",
        "-",
      ],
      30_000,
    );

    const startMatch = /silence_start:\s*([0-9.]+)/.exec(stderr);
    const endMatch = /silence_end:\s*([0-9.]+)/.exec(stderr);
    if (startMatch?.[1] && endMatch?.[1]) {
      const sStart = Number.parseFloat(startMatch[1]);
      const sEnd = Number.parseFloat(endMatch[1]);
      if (Number.isFinite(sStart) && Number.isFinite(sEnd) && sStart <= 0.08 && sEnd > 0.12) {
        return Math.min(4.0, Math.max(0, sEnd - 0.04));
      }
    }
  } catch {
    // Non-fatal: proceed from 0.0s
  }
  return 0;
}

/**
 * Transcode, skip leading silence, trim (or cleanly loop if shorter), and apply smooth
 * fade-in + 1.5s fade-out to produce a 48kHz stereo 16-bit PCM WAV BGM bed matching `targetDurationSec`.
 */
export async function prepareBgmBedWav(input: {
  rawAudioPath: string;
  outputWavPath: string;
  targetDurationSec: number;
  fadeOutSec?: number;
}): Promise<{ bgmPath: string; durationSec: number; leadingSilenceTrimmedSec: number }> {
  const { rawAudioPath, outputWavPath } = input;
  const targetDurationSec = Math.max(1.0, input.targetDurationSec);
  const fadeOutSec = Math.min(input.fadeOutSec ?? 1.5, Math.max(0.2, targetDurationSec * 0.35));
  const fadeInSec = Math.min(0.15, targetDurationSec * 0.1);

  mkdirSync(path.dirname(outputWavPath), { recursive: true });

  const rawDuration = await probeMediaDurationSec(rawAudioPath);
  const rawSilence = await detectLeadingSilenceSec(rawAudioPath);
  // Only skip leading silence if at least 2s (or 50% of track) remains after skipping
  const trimStartSec =
    rawSilence > 0.12 && rawDuration - rawSilence > Math.min(2.0, rawDuration * 0.5)
      ? rawSilence
      : 0;

  const usableDuration = Math.max(0.1, rawDuration - trimStartSec);
  const needsLoop = usableDuration < targetDurationSec - 0.05;
  const fadeOutStart = Math.max(0, targetDurationSec - fadeOutSec);

  const filterChain = [
    `aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo`,
    `atrim=0:${targetDurationSec.toFixed(4)}`,
    `asetpts=PTS-STARTPTS`,
    `afade=t=in:st=0:d=${fadeInSec.toFixed(3)}`,
    `afade=t=out:st=${fadeOutStart.toFixed(4)}:d=${fadeOutSec.toFixed(3)}`,
  ].join(",");

  const args: string[] = ["-y"];
  if (needsLoop) {
    args.push("-stream_loop", "-1");
  }
  if (trimStartSec > 0 && !needsLoop) {
    args.push("-ss", trimStartSec.toFixed(3));
  }
  args.push(
    "-i",
    rawAudioPath,
    "-vn",
    "-af",
    needsLoop && trimStartSec > 0
      ? `atrim=start=${trimStartSec.toFixed(3)},asetpts=PTS-STARTPTS,${filterChain}`
      : filterChain,
    "-t",
    targetDurationSec.toFixed(4),
    "-ar",
    "48000",
    "-ac",
    "2",
    "-c:a",
    "pcm_s16le",
    outputWavPath,
  );

  await runFfmpeg(args, 90_000);
  const finalDurationSec = await probeMediaDurationSec(outputWavPath);
  return {
    bgmPath: outputWavPath,
    durationSec: finalDurationSec,
    leadingSilenceTrimmedSec: trimStartSec,
  };
}

/**
 * Generate a custom BGM soundtrack using `lyria-3.5` (with up to 4 clip keyframe PNGs
 * as multimodal visual context) and prepare a 48kHz stereo WAV bed matching `targetDurationSec`.
 */
export async function generateBgmTrack(
  input: GenerateBgmTrackInput,
): Promise<GeneratedBgmTrack> {
  const {
    prompt,
    targetDurationSec,
    targetBpm,
    instrumentalOnly = true,
    keyframePaths = [],
    outputDir,
    apiKey,
  } = input;

  mkdirSync(outputDir, { recursive: true });
  const client: MusicClientLike =
    input.client ?? (createMusicClient(apiKey) as unknown as MusicClientLike);

  const enrichedParts: string[] = [prompt.trim()];
  if (targetBpm && targetBpm > 0) {
    enrichedParts.push(`Target tempo around ${Math.round(targetBpm)} BPM.`);
  }
  if (instrumentalOnly) {
    enrichedParts.push("Strictly instrumental track with no vocals or singing.");
  }
  enrichedParts.push(
    `Compose an energetic modern editorial gaming montage bed (~${Math.max(15, Math.ceil(targetDurationSec))} seconds) with clean punchy percussion and immediate hook intro.`,
  );

  const multimodalInput: Array<Record<string, unknown>> = [
    {
      type: "text",
      text: enrichedParts.join(" "),
    },
  ];

  // Attach up to 4 extracted keyframe PNGs from the selected clips
  const validKeyframes = keyframePaths
    .filter((p) => Boolean(p) && existsSync(p))
    .slice(0, MAX_MUSIC_KEYFRAMES);

  for (const framePath of validKeyframes) {
    const pngBase64 = readFileSync(framePath).toString("base64");
    multimodalInput.push({
      type: "image",
      mime_type: "image/png",
      data: pngBase64,
    });
  }

  const interaction = await client.interactions.create({
    model: MUSIC_MODEL,
    input: multimodalInput,
  });

  const extracted = extractAudioFromInteraction(interaction);
  if (!extracted || extracted.data.length === 0) {
    throw new Error("Lyria 3.5 response did not include generated audio data");
  }

  const format = detectRawAudioFormat(extracted.data, extracted.mimeType);
  const rawPath = path.join(outputDir, `bgm_raw${format.ext}`);
  writeFileSync(rawPath, extracted.data);

  const bedPath = path.join(outputDir, "bgm_bed.wav");
  const prepared = await prepareBgmBedWav({
    rawAudioPath: rawPath,
    outputWavPath: bedPath,
    targetDurationSec,
    fadeOutSec: 1.5,
  });

  return {
    bgmPath: prepared.bgmPath,
    rawPath,
    durationSec: prepared.durationSec,
    detectedMimeType: format.normalizedMime,
    leadingSilenceTrimmedSec: prepared.leadingSilenceTrimmedSec,
  };
}

function resolveCandidateFilePath(rawCandidate: unknown, baseDir: string): string | null {
  if (typeof rawCandidate !== "string") return null;
  const trimmed = rawCandidate.trim();
  if (!trimmed) return null;
  const resolved = path.isAbsolute(trimmed) ? trimmed : path.resolve(baseDir, trimmed);
  return existsSync(resolved) ? resolved : null;
}

function extractResolvedBgmPath(stdout: string, baseDir: string): string | null {
  const payload = extractJsonPayload<{
    path?: string;
    file?: string;
    audioPath?: string;
    localPath?: string;
    outputPath?: string;
    asset?: { path?: string; localPath?: string };
    result?: { path?: string; localPath?: string };
  }>(stdout);

  if (payload) {
    const candidates = [
      payload.path,
      payload.file,
      payload.audioPath,
      payload.localPath,
      payload.outputPath,
      payload.asset?.path,
      payload.asset?.localPath,
      payload.result?.path,
      payload.result?.localPath,
    ];
    for (const c of candidates) {
      const found = resolveCandidateFilePath(c, baseDir);
      if (found) return found;
    }
  }

  for (const line of stdout.split(/\r?\n/)) {
    const found = resolveCandidateFilePath(line, baseDir);
    if (found) return found;
  }

  return null;
}

/**
 * Synthesize or resolve an optional BGM bed with strict fallback priority:
 * 1. Local `config.bgmFilePath` (if configured and exists on disk) -> trimmed/faded 48kHz stereo WAV
 * 2. HeyGen HyperFrames catalog (`hyperframes media-use resolve --type bgm`) when `hyperframesMode === "heygen"`
 * 3. Optional `lyria-3.5` when `config.geminiApiKey` (or injected `client`) is present, gracefully returning `null` on HTTP 402/403/quota or API failure.
 */
export async function synthesizeBgmTrack(
  input: SynthesizeBgmTrackInput,
): Promise<SynthesizedBgmTrackResult | null> {
  const {
    prompt,
    targetDurationSec,
    targetBpm,
    instrumentalOnly = true,
    keyframePaths = [],
    outputDir,
    workDir,
    config,
    client,
    runner,
  } = input;

  mkdirSync(outputDir, { recursive: true });
  const bedPath = path.join(outputDir, "bgm_bed.wav");

  // 1. User-supplied local BGM track
  if (config.bgmFilePath && existsSync(config.bgmFilePath)) {
    const prepared = await prepareBgmBedWav({
      rawAudioPath: config.bgmFilePath,
      outputWavPath: bedPath,
      targetDurationSec,
      fadeOutSec: 1.5,
    });
    return {
      bgmPath: prepared.bgmPath,
      durationSec: prepared.durationSec,
      source: "local_file",
      leadingSilenceTrimmedSec: prepared.leadingSilenceTrimmedSec,
    };
  }

  // 2. HeyGen mode: optional HyperFrames media-use BGM catalog resolver
  if (config.hyperframesMode === "heygen" && prompt.trim()) {
    try {
      const hfRunner = runner ?? createHyperFramesRunner(config);
      const projectDir = workDir ?? outputDir;
      const res = await hfRunner.runRaw(
        "media-use",
        ["resolve", "--type", "bgm", "--intent", prompt.trim(), "--project", projectDir],
        { timeoutMs: 90_000 },
      );
      if (res.exitCode === 0) {
        const resolvedAudio = extractResolvedBgmPath(res.stdout, projectDir);
        if (resolvedAudio) {
          const prepared = await prepareBgmBedWav({
            rawAudioPath: resolvedAudio,
            outputWavPath: bedPath,
            targetDurationSec,
            fadeOutSec: 1.5,
          });
          return {
            bgmPath: prepared.bgmPath,
            durationSec: prepared.durationSec,
            source: "heygen_catalog",
            leadingSilenceTrimmedSec: prepared.leadingSilenceTrimmedSec,
          };
        }
      }
    } catch {
      // Non-fatal: fall through cleanly
    }
  }

  // 3. Optional Lyria 3.5 (gracefully catch HTTP 402/403/quota or network errors)
  if ((client || config.geminiApiKey?.trim()) && prompt.trim()) {
    try {
      const generated = await generateBgmTrack({
        prompt,
        targetDurationSec,
        targetBpm,
        instrumentalOnly,
        keyframePaths,
        outputDir,
        apiKey: config.geminiApiKey,
        client,
      });
      return {
        bgmPath: generated.bgmPath,
        durationSec: generated.durationSec,
        source: "lyria",
        leadingSilenceTrimmedSec: generated.leadingSilenceTrimmedSec,
      };
    } catch {
      return null;
    }
  }

  return null;
}
