import { GoogleGenAI } from "@google/genai";
import type { WordTimestamp } from "../types/core.js";
import { probeMediaDurationSec } from "./tts.js";

export const TRANSCRIBE_MODEL = "gemini-3.5-transcribe" as const;
export const TRANSCRIBE_API_VERSION = "v1beta" as const;
export const TRANSCRIBE_TIMEOUT_MS = 120_000;

export interface UploadedFileLike {
  name?: string;
  uri?: string;
  mimeType?: string;
  state?: string;
}

export interface WordInfoAnnotationLike {
  type?: string;
  text?: string;
  start_offset?: string | number;
  end_offset?: string | number;
  speaker?: string;
}

export interface TranscribeInteractionLike {
  output_text?: string | null;
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
      annotations?: WordInfoAnnotationLike[];
    }>;
  }>;
}

export interface TranscribeClientLike {
  files: {
    upload(params: {
      file: string;
      config?: { mimeType?: string };
    }): Promise<UploadedFileLike>;
    get(params: { name: string }): Promise<UploadedFileLike>;
    delete?(params: { name: string }): Promise<unknown>;
  };
  interactions: {
    create(params: Record<string, unknown>): Promise<TranscribeInteractionLike>;
  };
}

export interface AlignVoiceAudioInput {
  audioPath: string;
  scriptText: string;
  durationSec?: number;
  offsetSec?: number;
  idPrefix?: string;
  apiKey?: string;
  client?: TranscribeClientLike;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

export function createTranscribeClient(apiKey?: string): GoogleGenAI {
  const resolvedKey = apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  return new GoogleGenAI({
    apiKey: resolvedKey,
    httpOptions: {
      apiVersion: TRANSCRIBE_API_VERSION,
      timeout: TRANSCRIBE_TIMEOUT_MS,
    },
  });
}

/**
 * Parse a Gemini timestamp offset string or number into seconds.
 * Supports: number (seconds), `"1.250s"`, `"450ms"`, `"00:01.25"`, `"01:02:03.50"`.
 */
export function parseDurationOffsetSec(value: string | number | undefined | null): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s) return null;

  // Suffix forms: "450ms", "1.25s"
  const msMatch = /^(\d+(?:\.\d+)?)\s*ms$/i.exec(s);
  if (msMatch?.[1]) {
    const val = Number.parseFloat(msMatch[1]);
    return Number.isFinite(val) ? val / 1000 : null;
  }
  const secMatch = /^(\d+(?:\.\d+)?)\s*s$/i.exec(s);
  if (secMatch?.[1]) {
    const val = Number.parseFloat(secMatch[1]);
    return Number.isFinite(val) ? val : null;
  }

  // Clock forms: "MM:SS.mmm" or "HH:MM:SS.mmm"
  if (s.includes(":")) {
    const parts = s.split(":").map((p) => Number.parseFloat(p));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) {
      return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
    }
    if (parts.length === 3) {
      return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
    }
    return null;
  }

  // Bare numeric string
  const bare = Number.parseFloat(s);
  return Number.isFinite(bare) && bare >= 0 ? bare : null;
}

/** Estimate English syllable count for deterministic proportional timing weights. */
function estimateSyllables(word: string): number {
  const letters = word.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (letters.length === 0) return 1;
  if (letters.length <= 3) return 1;
  const trimmed = letters.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  const vowelGroups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, vowelGroups ? vowelGroups.length : 1);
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

  return normalizeWordTimings(results, offsetSec, safeDuration);
}

/** Clamp and enforce strict monotonic order within `[offsetSec, offsetSec + durationSec]`. */
function normalizeWordTimings(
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

/** Parse word timestamps from native `WordInfo` annotations on `model_output` steps. */
function extractWordInfoAnnotations(
  interaction: TranscribeInteractionLike,
  offsetSec: number,
  idPrefix: string,
): WordTimestamp[] {
  const words: WordTimestamp[] = [];
  let idx = 0;

  for (const step of interaction.steps ?? []) {
    if (step.type !== "model_output") continue;
    for (const part of step.content ?? []) {
      for (const ann of part.annotations ?? []) {
        if (ann.type !== "word_info") continue;
        const text = (ann.text ?? "").trim();
        const start = parseDurationOffsetSec(ann.start_offset);
        const end = parseDurationOffsetSec(ann.end_offset);
        if (!text || start === null || end === null) continue;
        words.push({
          id: `${idPrefix}_${idx++}`,
          text,
          startSec: offsetSec + start,
          endSec: offsetSec + Math.max(start + 0.02, end),
          speaker: ann.speaker,
        });
      }
    }
  }

  return words;
}

/** Parse structured JSON word array from model text output (supports fenced JSON). */
function parseJsonWordTimestamps(
  rawText: string,
  offsetSec: number,
  idPrefix: string,
): WordTimestamp[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenceMatch?.[1]?.trim() ?? trimmed;
  if (!candidate.startsWith("[") && !candidate.startsWith("{")) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(candidate);
    let list: unknown[] = [];
    if (Array.isArray(parsed)) {
      list = parsed;
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.words)) list = obj.words;
      else if (Array.isArray(obj.segments)) list = obj.segments;
      else if (Array.isArray(obj.timestamps)) list = obj.timestamps;
    }

    const words: WordTimestamp[] = [];
    let idx = 0;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const textVal = rec.word ?? rec.text ?? rec.token;
      if (typeof textVal !== "string" || !textVal.trim()) continue;

      const startRaw = rec.startSec ?? rec.start_sec ?? rec.start ?? rec.start_offset ?? rec.startTime;
      const endRaw = rec.endSec ?? rec.end_sec ?? rec.end ?? rec.end_offset ?? rec.endTime;
      const start = parseDurationOffsetSec(
        typeof startRaw === "string" || typeof startRaw === "number" ? startRaw : undefined,
      );
      const end = parseDurationOffsetSec(
        typeof endRaw === "string" || typeof endRaw === "number" ? endRaw : undefined,
      );
      if (start === null || end === null) continue;

      words.push({
        id: `${idPrefix}_${idx++}`,
        text: textVal.trim(),
        startSec: offsetSec + start,
        endSec: offsetSec + Math.max(start + 0.02, end),
        speaker: typeof rec.speaker === "string" ? rec.speaker : undefined,
      });
    }
    return words;
  } catch {
    return [];
  }
}

/** Parse timestamped line formats such as `[0.00-0.35] word` or `[00:00.00 - 00:00.35] word`. */
function parseTimestampedLines(
  rawText: string,
  offsetSec: number,
  idPrefix: string,
): WordTimestamp[] {
  const words: WordTimestamp[] = [];
  const lineRegex =
    /^\s*\[?\s*(\d+(?::\d{1,2})*(?:\.\d+)?s?)\s*(?:-|–|->|to)\s*(\d+(?::\d{1,2})*(?:\.\d+)?s?)\s*\]?\s*:?\s+(.+?)\s*$/i;

  let idx = 0;
  for (const line of rawText.split(/\r?\n/)) {
    const match = lineRegex.exec(line);
    if (!match) continue;
    const start = parseDurationOffsetSec(match[1]);
    const end = parseDurationOffsetSec(match[2]);
    const segmentText = match[3]?.trim();
    if (start === null || end === null || !segmentText) continue;

    // If a single timestamped line contains multiple words, distribute proportionally within the line
    const subTokens = segmentText.split(/\s+/).filter(Boolean);
    if (subTokens.length === 1) {
      words.push({
        id: `${idPrefix}_${idx++}`,
        text: subTokens[0] ?? segmentText,
        startSec: offsetSec + start,
        endSec: offsetSec + Math.max(start + 0.02, end),
      });
    } else {
      const subWords = buildProportionalWordTimestamps(
        segmentText,
        Math.max(0.06, end - start),
        offsetSec + start,
        `${idPrefix}_ln${idx}`,
      );
      for (const sw of subWords) {
        words.push({ ...sw, id: `${idPrefix}_${idx++}` });
      }
    }
  }

  return words;
}

/**
 * Robustly extract word-level timestamps from any `gemini-3.5-transcribe` response shape,
 * seamlessly falling back to proportional character/syllable alignment if timestamps are missing.
 */
export function parseTranscriptionWords(
  interaction: TranscribeInteractionLike | null | undefined,
  fallbackText: string,
  durationSec: number,
  offsetSec = 0,
  idPrefix = "w",
): WordTimestamp[] {
  if (!interaction) {
    return buildProportionalWordTimestamps(fallbackText, durationSec, offsetSec, idPrefix);
  }

  // 1. Native WordInfo annotations from Gemini 3.5 Transcribe
  const annotatedWords = extractWordInfoAnnotations(interaction, offsetSec, idPrefix);
  if (annotatedWords.length > 0) {
    return normalizeWordTimings(annotatedWords, offsetSec, durationSec);
  }

  // Collect combined text from output_text or model_output steps
  let textOutput = interaction.output_text ?? "";
  if (!textOutput && interaction.steps) {
    const parts: string[] = [];
    for (const step of interaction.steps) {
      if (step.type !== "model_output") continue;
      for (const item of step.content ?? []) {
        if (item.type === "text" && typeof item.text === "string") {
          parts.push(item.text);
        }
      }
    }
    textOutput = parts.join("\n").trim();
  }

  // 2. Structured JSON array/object
  const jsonWords = parseJsonWordTimestamps(textOutput, offsetSec, idPrefix);
  if (jsonWords.length > 0) {
    return normalizeWordTimings(jsonWords, offsetSec, durationSec);
  }

  // 3. Timestamped lines (`[0.00-0.35] word`)
  const lineWords = parseTimestampedLines(textOutput, offsetSec, idPrefix);
  if (lineWords.length > 0) {
    return normalizeWordTimings(lineWords, offsetSec, durationSec);
  }

  // 4. Plain transcript text or original script fallback -> deterministic proportional alignment
  const plainText = textOutput.trim() || fallbackText;
  return buildProportionalWordTimestamps(plainText, durationSec, offsetSec, idPrefix);
}

async function waitForFileActive(
  client: TranscribeClientLike,
  uploaded: UploadedFileLike,
  pollIntervalMs: number,
  maxPollAttempts: number,
): Promise<UploadedFileLike> {
  let current = uploaded;
  if (!current.state || current.state === "ACTIVE") {
    return current;
  }

  for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
    if (current.state === "ACTIVE") return current;
    if (current.state === "FAILED") {
      throw new Error(`Uploaded transcription file ${current.name ?? ""} failed processing`);
    }
    if (!current.name) break;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    current = await client.files.get({ name: current.name });
  }

  if (current.state && current.state !== "ACTIVE") {
    throw new Error(
      `Timed out waiting for uploaded file ${current.name ?? ""} to become ACTIVE (last state: ${current.state})`,
    );
  }
  return current;
}

/**
 * Align a voiceover WAV file to word-level timestamps using `gemini-3.5-transcribe` (v1beta).
 * Falls back cleanly to deterministic `buildProportionalWordTimestamps` on any transient API error
 * or un-timestamped response so captions never fail.
 */
export async function alignVoiceAudio(
  input: AlignVoiceAudioInput,
): Promise<WordTimestamp[]> {
  const {
    audioPath,
    scriptText,
    offsetSec = 0,
    idPrefix = "w",
    apiKey,
    pollIntervalMs = 500,
    maxPollAttempts = 60,
  } = input;

  const durationSec =
    input.durationSec && input.durationSec > 0
      ? input.durationSec
      : await probeMediaDurationSec(audioPath);

  const hasApiKey = Boolean(
    apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY,
  );
  if (!input.client && !hasApiKey) {
    return buildProportionalWordTimestamps(scriptText, durationSec, offsetSec, idPrefix);
  }

  const client: TranscribeClientLike =
    input.client ?? (createTranscribeClient(apiKey) as unknown as TranscribeClientLike);

  let uploadedName: string | undefined;
  try {
    const uploaded = await client.files.upload({
      file: audioPath,
      config: { mimeType: "audio/wav" },
    });
    uploadedName = uploaded.name;

    const activeFile = await waitForFileActive(
      client,
      uploaded,
      pollIntervalMs,
      maxPollAttempts,
    );

    if (!activeFile.uri) {
      return buildProportionalWordTimestamps(scriptText, durationSec, offsetSec, idPrefix);
    }

    const interaction = await client.interactions.create({
      model: TRANSCRIBE_MODEL,
      input: [
        {
          type: "audio",
          uri: activeFile.uri,
          mime_type: activeFile.mimeType ?? "audio/wav",
        },
      ],
      generation_config: {
        transcription_config: {
          mode: {
            type: "verbatim",
            timestamp_granularities: ["word"],
          },
        },
      },
    });

    return parseTranscriptionWords(interaction, scriptText, durationSec, offsetSec, idPrefix);
  } catch {
    return buildProportionalWordTimestamps(scriptText, durationSec, offsetSec, idPrefix);
  } finally {
    if (uploadedName && typeof client.files.delete === "function") {
      try {
        await client.files.delete({ name: uploadedName });
      } catch {
        // Ignore best-effort remote file cleanup errors
      }
    }
  }
}
