import { execFile } from "node:child_process";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { GoogleGenAI } from "@google/genai";
import type { VoiceoverSegmentPlan } from "../types/core.js";

const execFileAsync = promisify(execFile);

export const TTS_MODEL = "gemini-3.8-flash-tts" as const;
export const TTS_API_VERSION = "v1beta" as const;
export const TTS_TIMEOUT_MS = 120_000;

export interface InteractionAudioPart {
  type?: string;
  data?: string;
  mime_type?: string;
}

export interface InteractionStepLike {
  type?: string;
  content?: Array<InteractionAudioPart & Record<string, unknown>>;
}

export interface TtsInteractionResponseLike {
  id?: string;
  output_audio?: {
    data?: string;
    mime_type?: string;
  } | null;
  steps?: InteractionStepLike[];
}

export interface TtsClientLike {
  interactions: {
    create(params: Record<string, unknown>): Promise<TtsInteractionResponseLike>;
  };
}

export interface SynthesizeVoiceSegmentInput {
  segment: VoiceoverSegmentPlan;
  outputDir: string;
  defaultVoiceName?: string;
  apiKey?: string;
  client?: TtsClientLike;
  maxRetries?: number;
}

export interface SynthesizedVoiceAudio {
  id: string;
  audioPath: string;
  durationSec: number;
  mimeType: string;
}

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

/** Create a v1beta GoogleGenAI client configured for Gemini 3.8 Flash TTS. */
export function createTtsClient(apiKey?: string): GoogleGenAI {
  const resolvedKey = apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  return new GoogleGenAI({
    apiKey: resolvedKey,
    httpOptions: {
      apiVersion: TTS_API_VERSION,
      timeout: TTS_TIMEOUT_MS,
    },
  });
}

/**
 * Extract audio payload from an Interactions API response.
 * Prefers `interaction.output_audio?.data`, falling back to scanning `interaction.steps`
 * for the last `model_output` step containing an `audio` content block.
 */
export function extractAudioFromInteraction(
  interaction: TtsInteractionResponseLike | null | undefined,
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

/** Wrap raw 16-bit signed LE PCM bytes into a minimal RIFF/WAVE container. */
function wrapRawPcmAsWav(pcmBytes: Buffer, sampleRate = 24_000, channels = 1): Buffer {
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmBytes.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcmBytes.length, 40);
  return Buffer.concat([header, pcmBytes]);
}

function isWavBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WAVE"
  );
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Synthesize a single voiceover segment using `gemini-3.8-flash-tts` over `v1beta`
 * Interactions API with `speech_metadata` styling and `speech_config` voice selection.
 */
export async function synthesizeVoiceSegment(
  input: SynthesizeVoiceSegmentInput,
): Promise<SynthesizedVoiceAudio> {
  const { segment, outputDir, defaultVoiceName = "Kore", apiKey, maxRetries = 2 } = input;
  const trimmedText = segment.text.trim();
  if (!trimmedText) {
    throw new Error(`Voiceover segment "${segment.id}" has empty text`);
  }

  mkdirSync(outputDir, { recursive: true });
  const client: TtsClientLike =
    input.client ?? (createTtsClient(apiKey) as unknown as TtsClientLike);
  const voice = segment.voiceName?.trim() || defaultVoiceName || "Kore";
  const style =
    segment.stylePrompt?.trim() || "energetic, crisp, modern gaming highlight narrator";

  const requestPayload: Record<string, unknown> = {
    model: TTS_MODEL,
    input: [
      {
        type: "user_input",
        content: [
          {
            type: "text",
            text: trimmedText,
            annotations: [
              {
                type: "speech_metadata",
                style,
              },
            ],
          },
        ],
      },
    ],
    response_format: { type: "audio" },
    generation_config: {
      speech_config: [{ voice }],
    },
  };

  let lastError: unknown;
  let interaction: TtsInteractionResponseLike | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      interaction = await client.interactions.create(requestPayload);
      break;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        await sleepMs(400 * Math.pow(2, attempt));
      }
    }
  }

  if (!interaction) {
    throw new Error(
      `TTS synthesis failed for segment "${segment.id}" after ${maxRetries + 1} attempt(s): ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`,
    );
  }

  const extracted = extractAudioFromInteraction(interaction);
  if (!extracted || extracted.data.length === 0) {
    throw new Error(
      `Gemini TTS response for segment "${segment.id}" did not contain audio data`,
    );
  }

  const safeId = sanitizeFilename(segment.id, "vo_segment");
  const audioPath = path.join(outputDir, `${safeId}.wav`);

  if (isWavBuffer(extracted.data)) {
    writeFileSync(audioPath, extracted.data);
  } else if (
    extracted.mimeType.toLowerCase().includes("l16") ||
    extracted.mimeType.toLowerCase().includes("pcm")
  ) {
    writeFileSync(audioPath, wrapRawPcmAsWav(extracted.data, 24_000, 1));
  } else {
    // Non-WAV encoded audio (e.g. MP3/OGG) -> transcode to 48kHz WAV via FFmpeg
    const rawTmpPath = path.join(outputDir, `${safeId}_raw.bin`);
    writeFileSync(rawTmpPath, extracted.data);
    try {
      await runFfmpeg([
        "-y",
        "-i",
        rawTmpPath,
        "-ar",
        "48000",
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        audioPath,
      ]);
    } finally {
      try {
        unlinkSync(rawTmpPath);
      } catch {
        // Ignore temp file cleanup errors
      }
    }
  }

  const durationSec = await probeMediaDurationSec(audioPath);
  return {
    id: segment.id,
    audioPath,
    durationSec,
    mimeType: "audio/wav",
  };
}

/** Synthesize an ordered list of voiceover segments sequentially to preserve rate limits. */
export async function synthesizeVoiceoverSegments(input: {
  segments: VoiceoverSegmentPlan[];
  outputDir: string;
  defaultVoiceName?: string;
  apiKey?: string;
  client?: TtsClientLike;
  maxRetries?: number;
}): Promise<SynthesizedVoiceAudio[]> {
  const results: SynthesizedVoiceAudio[] = [];
  for (const segment of input.segments) {
    if (!segment.text.trim()) continue;
    const synthesized = await synthesizeVoiceSegment({
      segment,
      outputDir: input.outputDir,
      defaultVoiceName: input.defaultVoiceName,
      apiKey: input.apiKey,
      client: input.client,
      maxRetries: input.maxRetries,
    });
    results.push(synthesized);
  }
  return results;
}
