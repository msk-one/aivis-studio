import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import type { AspectFormat, PostVerifyReport } from "../types/core.js";
import { parseLoudnormJson } from "./mastering.js";

const execFileAsync = promisify(execFile);

export interface PostVerifyExpectations {
  format: AspectFormat;
  width: number;
  height: number;
  minDurationSec: number;
  requireAudio?: boolean;
  minLufs?: number;
  maxLufs?: number;
  maxBlackFrameRatio?: number;
  ffmpegBin?: string;
  ffprobeBin?: string;
}

interface FfprobeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    size?: string;
  };
}

async function runExec(
  bin: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync(bin, args, {
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  return { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
}

function parseFrameRate(raw: string | undefined): number {
  if (!raw || raw === "0/0") return 0;
  if (raw.includes("/")) {
    const [numStr, denStr] = raw.split("/");
    const num = Number(numStr);
    const den = Number(denStr);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
    return 0;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export function sumBlackDetectSeconds(stderr: string): number {
  let total = 0;
  const regex = /black_duration:\s*([0-9]+(?:\.[0-9]+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stderr)) !== null) {
    const dur = Number(match[1]);
    if (Number.isFinite(dur) && dur > 0) total += dur;
  }
  return total;
}

export function sumSilenceDetectSeconds(stderr: string, durationSec: number): number {
  let total = 0;
  const durationRegex = /silence_duration:\s*([0-9]+(?:\.[0-9]+)?)/g;
  let match: RegExpExecArray | null;
  let matchedEndCount = 0;
  while ((match = durationRegex.exec(stderr)) !== null) {
    const dur = Number(match[1]);
    if (Number.isFinite(dur) && dur > 0) {
      total += dur;
      matchedEndCount += 1;
    }
  }

  // Handle trailing silence that runs until EOF without an explicit silence_end
  const starts: number[] = [];
  const startRegex = /silence_start:\s*([0-9]+(?:\.[0-9]+)?)/g;
  while ((match = startRegex.exec(stderr)) !== null) {
    const startVal = Number(match[1]);
    if (Number.isFinite(startVal) && startVal >= 0) {
      starts.push(startVal);
    }
  }
  if (starts.length > matchedEndCount && durationSec > 0) {
    const lastStart = starts[starts.length - 1];
    if (lastStart !== undefined && durationSec > lastStart) {
      total += durationSec - lastStart;
    }
  }

  return total;
}

/**
 * Verifies a rendered/mastered MP4 using `ffprobe`, FFmpeg `blackdetect`, `silencedetect`,
 * and EBU R128 loudness measurement.
 */
export async function verifyRenderedVideo(
  videoPath: string,
  expected: PostVerifyExpectations,
): Promise<PostVerifyReport> {
  const ffmpegBin = expected.ffmpegBin ?? "ffmpeg";
  const ffprobeBin = expected.ffprobeBin ?? "ffprobe";
  const requireAudio = expected.requireAudio !== false;
  const minLufs = expected.minLufs ?? -16.5;
  const maxLufs = expected.maxLufs ?? -12.0;
  const maxBlackFrameRatio = expected.maxBlackFrameRatio ?? 0.08;

  const issues: string[] = [];
  const fileStat = await stat(videoPath);
  const fileSizeBytes = fileStat.size;
  if (fileSizeBytes <= 0) {
    issues.push("Rendered video file is empty (0 bytes).");
  }

  const probeRes = await runExec(ffprobeBin, [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    videoPath,
  ]);

  const probe = JSON.parse(probeRes.stdout) as FfprobeOutput;
  const streams = probe.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");

  const hasVideoStream = Boolean(videoStream);
  const hasAudioStream = Boolean(audioStream);
  const width = videoStream?.width ?? 0;
  const height = videoStream?.height ?? 0;
  const fps = parseFrameRate(
    videoStream?.avg_frame_rate !== "0/0"
      ? videoStream?.avg_frame_rate
      : videoStream?.r_frame_rate,
  );
  const rawDuration = Number(
    probe.format?.duration ?? videoStream?.duration ?? 0,
  );
  const durationSec = Number.isFinite(rawDuration)
    ? Math.round(rawDuration * 1000) / 1000
    : 0;

  if (!hasVideoStream) {
    issues.push("Missing video stream.");
  }
  if (requireAudio && !hasAudioStream) {
    issues.push("Missing audio stream.");
  }
  if (hasVideoStream && (width !== expected.width || height !== expected.height)) {
    issues.push(
      `Dimension mismatch: expected ${expected.width}x${expected.height}, got ${width}x${height}.`,
    );
  }
  if (durationSec < expected.minDurationSec) {
    issues.push(
      `Duration too short: ${durationSec.toFixed(2)}s < minimum ${expected.minDurationSec.toFixed(2)}s.`,
    );
  }

  // Run blackdetect and audio analysis (silencedetect + EBU R128 loudness) in parallel
  const blackPromise = hasVideoStream
    ? runExec(ffmpegBin, [
        "-hide_banner",
        "-nostats",
        "-i",
        videoPath,
        "-vf",
        "blackdetect=d=0.5:pix_th=0.05",
        "-an",
        "-f",
        "null",
        "-",
      ])
    : Promise.resolve({ stdout: "", stderr: "" });

  const audioPromise = hasAudioStream
    ? runExec(ffmpegBin, [
        "-hide_banner",
        "-nostats",
        "-i",
        videoPath,
        "-vn",
        "-af",
        "silencedetect=n=-50dB:d=1.5,loudnorm=I=-14:TP=-1.0:LRA=11:print_format=json",
        "-f",
        "null",
        "-",
      ])
    : Promise.resolve({ stdout: "", stderr: "" });

  const [blackRes, audioRes] = await Promise.all([blackPromise, audioPromise]);

  const totalBlackSec = sumBlackDetectSeconds(blackRes.stderr);
  const blackFrameRatio =
    durationSec > 0
      ? Math.round(Math.min(1, totalBlackSec / durationSec) * 10000) / 10000
      : 1;

  if (blackFrameRatio >= maxBlackFrameRatio) {
    issues.push(
      `Black frame ratio too high: ${(blackFrameRatio * 100).toFixed(1)}% >= ${(maxBlackFrameRatio * 100).toFixed(1)}%.`,
    );
  }

  let silentDurationRatio = 0;
  let measuredIntegratedLufs = -99;
  let measuredTruePeakDbtp = -99;

  if (hasAudioStream) {
    const totalSilentSec = sumSilenceDetectSeconds(audioRes.stderr, durationSec);
    silentDurationRatio =
      durationSec > 0
        ? Math.round(Math.min(1, totalSilentSec / durationSec) * 10000) / 10000
        : 0;

    const loudness = parseLoudnormJson(audioRes.stderr);
    if (loudness && Number.isFinite(loudness.inputI)) {
      measuredIntegratedLufs = Math.round(loudness.inputI * 100) / 100;
      measuredTruePeakDbtp = Number.isFinite(loudness.inputTp)
        ? Math.round(loudness.inputTp * 100) / 100
        : -99;

      if (measuredIntegratedLufs < minLufs || measuredIntegratedLufs > maxLufs) {
        issues.push(
          `Integrated loudness out of range: ${measuredIntegratedLufs.toFixed(2)} LUFS (expected [${minLufs}, ${maxLufs}] LUFS).`,
        );
      }
    } else {
      issues.push(
        "Unable to measure finite integrated loudness (audio track may be completely silent).",
      );
    }
  }

  return {
    format: expected.format,
    videoPath,
    passed: issues.length === 0,
    width,
    height,
    fps,
    durationSec,
    fileSizeBytes,
    hasVideoStream,
    hasAudioStream,
    measuredIntegratedLufs,
    measuredTruePeakDbtp,
    blackFrameRatio,
    silentDurationRatio,
    issues,
  };
}
