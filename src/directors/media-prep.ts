import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ensureWithinDirectory, sanitizeFilenameSafe, stripHeygenEnv } from "../security.js";
import type { CatalogClip, ClipMediaPrep, ResolvedStage1Bundle } from "../types/core.js";

const execFileAsync = promisify(execFile);

const PROBE_TIMEOUT_MS = 30_000;
const FFMPEG_TIMEOUT_MS = 90_000;

interface FfprobeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
}

interface FfprobeFormat {
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: FfprobeFormat;
}

export interface ProbedClipMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

function parseFrameRate(raw: string | undefined): number {
  if (!raw || raw === "0/0") return 30;
  const parts = raw.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const direct = Number(raw);
  return Number.isFinite(direct) && direct > 0 ? Math.round(direct * 100) / 100 : 30;
}

export async function probeClipMetadata(
  clipPath: string,
  fallbackDurationSec: number,
): Promise<ProbedClipMetadata> {
  const { stdout } = await execFileAsync(
    "ffprobe",
    [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_streams",
      "-show_format",
      "-i",
      clipPath,
    ],
    {
      env: stripHeygenEnv(process.env),
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    },
  );

  const parsed = JSON.parse(stdout) as FfprobeOutput;
  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");

  const durationCandidate = Number(parsed.format?.duration ?? videoStream?.duration);
  const durationSec =
    Number.isFinite(durationCandidate) && durationCandidate > 0
      ? Math.round(durationCandidate * 1000) / 1000
      : fallbackDurationSec;

  const width = videoStream?.width && videoStream.width > 0 ? videoStream.width : 1920;
  const height = videoStream?.height && videoStream.height > 0 ? videoStream.height : 1080;
  const fps = parseFrameRate(videoStream?.avg_frame_rate ?? videoStream?.r_frame_rate);

  return {
    durationSec,
    width,
    height,
    fps,
    hasAudio: Boolean(audioStream),
  };
}

function computeFilmstripTimestamps(clip: CatalogClip, durationSec: number): number[] {
  const maxT = Math.max(0.05, durationSec - 0.05);
  const clampT = (t: number): number =>
    Math.round(Math.max(0.02, Math.min(maxT, t)) * 1000) / 1000;

  const start = clampT(Math.min(0.1, durationSec * 0.02));
  const actionStart = clampT(
    clip.in_clip_action_start_sec > 0 ? clip.in_clip_action_start_sec : durationSec * 0.2,
  );
  const mid = clampT(
    (clip.in_clip_action_start_sec + clip.in_clip_action_end_sec) > 0
      ? (clip.in_clip_action_start_sec + clip.in_clip_action_end_sec) / 2
      : durationSec * 0.5,
  );
  const peak = clampT(
    clip.in_clip_peak_sec > 0 ? clip.in_clip_peak_sec : durationSec * 0.72,
  );
  const actionEnd = clampT(
    clip.in_clip_action_end_sec > 0 ? clip.in_clip_action_end_sec : durationSec * 0.92,
  );

  return [start, actionStart, mid, peak, actionEnd];
}

async function generateFiveFrameFilmstrip(
  clipPath: string,
  timestamps: number[],
  outputPngPath: string,
): Promise<void> {
  const args: string[] = ["-y", "-v", "error"];
  for (const ts of timestamps) {
    args.push("-ss", ts.toFixed(3), "-i", clipPath);
  }

  // Scale each frame to 320px wide (height proportional & divisible by 2) and tile horizontally (1600px wide)
  const scaleChains = timestamps
    .map((_, idx) => `[${idx}:v]scale=320:-2:flags=lanczos,setsar=1[v${idx}]`)
    .join(";");
  const stackInputs = timestamps.map((_, idx) => `[v${idx}]`).join("");
  const filterComplex = `${scaleChains};${stackInputs}hstack=inputs=${timestamps.length}[out]`;

  args.push(
    "-filter_complex",
    filterComplex,
    "-map",
    "[out]",
    "-frames:v",
    "1",
    "-update",
    "1",
    outputPngPath,
  );

  await execFileAsync("ffmpeg", args, {
    env: stripHeygenEnv(process.env),
    timeout: FFMPEG_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
}

function summarizeVolumedetectAndSilence(stderr: string, durationSec: number): string {
  const meanMatch = /mean_volume:\s*([-0-9.]+)\s*dB/i.exec(stderr);
  const maxMatch = /max_volume:\s*([-0-9.]+)\s*dB/i.exec(stderr);

  const meanDb = meanMatch?.[1] ? `${meanMatch[1]}dB` : "unknown";
  const maxDb = maxMatch?.[1] ? `${maxMatch[1]}dB` : "unknown";

  // Extract silence intervals to infer active speech/action windows
  const silenceStarts: number[] = [];
  const silenceEnds: number[] = [];
  const startRe = /silence_start:\s*([0-9.]+)/g;
  const endRe = /silence_end:\s*([0-9.]+)/g;

  let m: RegExpExecArray | null;
  while ((m = startRe.exec(stderr)) !== null) {
    const val = Number(m[1]);
    if (Number.isFinite(val)) silenceStarts.push(val);
  }
  while ((m = endRe.exec(stderr)) !== null) {
    const val = Number(m[1]);
    if (Number.isFinite(val)) silenceEnds.push(val);
  }

  const activeWindows: string[] = [];
  let cursor = 0;
  for (let i = 0; i < silenceStarts.length; i++) {
    const sStart = silenceStarts[i]!;
    if (sStart - cursor >= 0.25) {
      activeWindows.push(`${cursor.toFixed(1)}-${sStart.toFixed(1)}s`);
    }
    const sEnd = silenceEnds[i];
    if (sEnd !== undefined) {
      cursor = sEnd;
    } else {
      cursor = durationSec;
    }
  }
  if (durationSec - cursor >= 0.25) {
    activeWindows.push(`${cursor.toFixed(1)}-${durationSec.toFixed(1)}s`);
  }

  const activeStr =
    activeWindows.length > 0 ? activeWindows.slice(0, 6).join(",") : "low/ambient";
  return `audio=present mean=${meanDb} peak=${maxDb} active_windows=${activeStr}`;
}

async function analyzeAudioRmsSummary(
  clipPath: string,
  hasAudio: boolean,
  durationSec: number,
): Promise<string> {
  if (!hasAudio) {
    return "audio=none (silent clip)";
  }

  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      [
        "-v",
        "info",
        "-t",
        "45",
        "-i",
        clipPath,
        "-vn",
        "-af",
        "volumedetect,silencedetect=noise=-32dB:d=0.45",
        "-f",
        "null",
        "-",
      ],
      {
        env: stripHeygenEnv(process.env),
        timeout: FFMPEG_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
    );
    return summarizeVolumedetectAndSilence(stderr, Math.min(durationSec, 45));
  } catch (err) {
    // ffmpeg writes filter stats to stderr; if the clip had an unplayable audio track, degrade gracefully
    const errObj = err as { stderr?: string; message?: string };
    if (errObj.stderr && /mean_volume:/i.test(errObj.stderr)) {
      return summarizeVolumedetectAndSilence(errObj.stderr, Math.min(durationSec, 45));
    }
    return `audio=present (analysis_unavailable: ${errObj.message ?? "ffmpeg error"})`;
  }
}

/**
 * Probes clips via `ffprobe`, extracts 5-frame horizontal contact-sheet filmstrips via `ffmpeg`,
 * and computes concise RMS audio energy summaries so every Director (including image-native
 * `claude-fable-5-2`) has complete visual and audio beat visibility.
 */
export async function prepareClipMediaPreps(
  bundle: ResolvedStage1Bundle,
  workDir: string,
  clipIds?: string[],
): Promise<ClipMediaPrep[]> {
  const prepDir = ensureWithinDirectory(path.resolve(workDir), "media-prep");
  fs.mkdirSync(prepDir, { recursive: true });

  const requestedSet = clipIds ? new Set(clipIds) : null;
  const targetClips = bundle.manifest.clips.filter(
    (clip) => !requestedSet || requestedSet.has(clip.clip_id),
  );

  if (targetClips.length === 0) {
    return [];
  }

  const results = new Array<ClipMediaPrep>(targetClips.length);
  const concurrency = Math.min(4, targetClips.length);
  let nextIndex = 0;

  const processClip = async (clip: CatalogClip): Promise<ClipMediaPrep> => {
    const clipPath = bundle.resolvedClipPaths[clip.clip_id];
    if (!clipPath) {
      throw new Error(`Resolved clip path missing for clip_id="${clip.clip_id}"`);
    }

    const meta = await probeClipMetadata(clipPath, clip.clip_duration_sec);
    const timestamps = computeFilmstripTimestamps(clip, meta.durationSec);
    const safeName = sanitizeFilenameSafe(`${clip.clip_id}_filmstrip.png`, 96);
    const filmstripPath = ensureWithinDirectory(prepDir, safeName);

    await generateFiveFrameFilmstrip(clipPath, timestamps, filmstripPath);
    const rmsEnvelopeSummary = await analyzeAudioRmsSummary(
      clipPath,
      meta.hasAudio,
      meta.durationSec,
    );

    return {
      clipId: clip.clip_id,
      clipPath,
      durationSec: meta.durationSec,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      hasAudio: meta.hasAudio,
      filmstripPath,
      rmsEnvelopeSummary,
    };
  };

  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const idx = nextIndex++;
      if (idx >= targetClips.length) break;
      results[idx] = await processClip(targetClips[idx]!);
    }
  });

  await Promise.all(workers);
  return results;
}
