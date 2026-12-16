import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { MasteringMetrics } from "../types/core.js";

const execFileAsync = promisify(execFile);

export interface LoudnormMeasurements {
  inputI: number;
  inputTp: number;
  inputLra: number;
  inputThresh: number;
  outputI: number;
  outputTp: number;
  outputLra: number;
  outputThresh: number;
  targetOffset: number;
}

export interface MasteringOptions {
  targetI?: number;
  targetTp?: number;
  targetLra?: number;
  preferNvenc?: boolean;
  streamCopyVideo?: boolean;
  audioBitrateKbps?: number;
  ffmpegBin?: string;
  ffprobeBin?: string;
}

type ActiveVideoEncoder = "copy" | "h264_nvenc" | "libx264";

const STREAM_COPY_COMPATIBLE_PIX_FMTS = new Set([
  "yuv420p",
  "yuvj420p",
  "nv12",
]);

let cachedNvencAvailable: boolean | null = null;

function parseFiniteNumber(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === "-inf" || trimmed === "inf" || trimmed === "nan") {
      return Number.NaN;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  return Number.NaN;
}

/**
 * Extracts the JSON summary printed by FFmpeg's `loudnorm=...:print_format=json` filter from stderr.
 */
export function parseLoudnormJson(stderr: string): LoudnormMeasurements | null {
  const matches = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/g);
  if (!matches || matches.length === 0) return null;

  const lastBlock = matches[matches.length - 1];
  if (!lastBlock) return null;

  try {
    const parsed = JSON.parse(lastBlock) as Record<string, unknown>;
    return {
      inputI: parseFiniteNumber(parsed.input_i),
      inputTp: parseFiniteNumber(parsed.input_tp),
      inputLra: parseFiniteNumber(parsed.input_lra),
      inputThresh: parseFiniteNumber(parsed.input_thresh),
      outputI: parseFiniteNumber(parsed.output_i),
      outputTp: parseFiniteNumber(parsed.output_tp),
      outputLra: parseFiniteNumber(parsed.output_lra),
      outputThresh: parseFiniteNumber(parsed.output_thresh),
      targetOffset: parseFiniteNumber(parsed.target_offset),
    };
  } catch {
    return null;
  }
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

/**
 * Detects whether `h264_nvenc` is both compiled into FFmpeg and actually runnable on this host GPU.
 * Falls back cleanly to `libx264` whenever NVENC is unavailable.
 */
export async function detectPreferredVideoEncoder(
  ffmpegBin = "ffmpeg",
  preferNvenc = true,
): Promise<"h264_nvenc" | "libx264"> {
  if (!preferNvenc) return "libx264";
  if (cachedNvencAvailable !== null) {
    return cachedNvencAvailable ? "h264_nvenc" : "libx264";
  }

  try {
    const { stdout } = await runExec(ffmpegBin, ["-hide_banner", "-encoders"]);
    if (!stdout.includes("h264_nvenc")) {
      cachedNvencAvailable = false;
      return "libx264";
    }

    // Probe real hardware initialization on a tiny 1-frame lavfi source (>= 145x49 for NVENC)
    await runExec(ffmpegBin, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=256x256:d=0.1",
      "-frames:v",
      "1",
      "-c:v",
      "h264_nvenc",
      "-pix_fmt",
      "yuv420p",
      "-f",
      "null",
      "-",
    ]);
    cachedNvencAvailable = true;
    return "h264_nvenc";
  } catch {
    cachedNvencAvailable = false;
    return "libx264";
  }
}

export function resetEncoderDetectionCache(): void {
  cachedNvencAvailable = null;
}

async function probeHasAudioStream(
  inputPath: string,
  ffprobeBin = "ffprobe",
): Promise<boolean> {
  const { stdout } = await runExec(ffprobeBin, [
    "-v",
    "error",
    "-select_streams",
    "a",
    "-show_entries",
    "stream=index",
    "-of",
    "json",
    inputPath,
  ]);
  const parsed = JSON.parse(stdout) as { streams?: unknown[] };
  return Array.isArray(parsed.streams) && parsed.streams.length > 0;
}

async function probeVideoStreamCodec(
  inputPath: string,
  ffprobeBin = "ffprobe",
): Promise<{ codecName: string | null; pixFmt: string | null }> {
  try {
    const { stdout } = await runExec(ffprobeBin, [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=codec_name,pix_fmt",
      "-of",
      "json",
      inputPath,
    ]);
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ codec_name?: string; pix_fmt?: string }>;
    };
    const stream = parsed.streams?.[0];
    return {
      codecName:
        typeof stream?.codec_name === "string" ? stream.codec_name.toLowerCase() : null,
      pixFmt: typeof stream?.pix_fmt === "string" ? stream.pix_fmt.toLowerCase() : null,
    };
  } catch {
    return { codecName: null, pixFmt: null };
  }
}

function buildVideoEncodeArgs(encoder: ActiveVideoEncoder): string[] {
  if (encoder === "copy") {
    return ["-c:v", "copy", "-movflags", "+faststart"];
  }
  if (encoder === "h264_nvenc") {
    return [
      "-c:v",
      "h264_nvenc",
      "-preset",
      "p5",
      "-rc",
      "vbr",
      "-cq",
      "19",
      "-b:v",
      "0",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
    ];
  }
  return [
    "-c:v",
    "libx264",
    "-crf",
    "18",
    "-preset",
    "medium",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
  ];
}

function finiteOrDefault(val: number, fallback: number): number {
  return Number.isFinite(val) ? Math.round(val * 100) / 100 : fallback;
}

/**
 * Masters a rendered MP4 using 2-pass FFmpeg EBU R128 loudness normalization (`-14 LUFS`,
 * `-1.0 dBTP`, `LRA=11`), H.264 (`h264_nvenc` with automatic `libx264 -crf 18 -preset medium`
 * fallback), `yuv420p`, `+faststart`, and AAC 256kbps 48kHz stereo.
 */
export async function masterVideoWithLoudnorm(
  inputMp4Path: string,
  outputMp4Path: string,
  opts: MasteringOptions = {},
): Promise<MasteringMetrics> {
  const ffmpegBin = opts.ffmpegBin ?? "ffmpeg";
  const ffprobeBin = opts.ffprobeBin ?? "ffprobe";
  const targetI = opts.targetI ?? -14;
  const targetTp = opts.targetTp ?? -1.0;
  const targetLra = opts.targetLra ?? 11;
  const audioBitrate = `${opts.audioBitrateKbps ?? 256}k`;

  await mkdir(path.dirname(outputMp4Path), { recursive: true });

  const hasAudio = await probeHasAudioStream(inputMp4Path, ffprobeBin);
  let canStreamCopy = false;
  if (opts.streamCopyVideo === true) {
    const videoProbe = await probeVideoStreamCodec(inputMp4Path, ffprobeBin);
    if (
      videoProbe.codecName === "h264" &&
      (videoProbe.pixFmt === null || STREAM_COPY_COMPATIBLE_PIX_FMTS.has(videoProbe.pixFmt))
    ) {
      canStreamCopy = true;
    }
  }

  let encoder: ActiveVideoEncoder = canStreamCopy
    ? "copy"
    : await detectPreferredVideoEncoder(ffmpegBin, opts.preferNvenc !== false);

  let pass1Measurements: LoudnormMeasurements | null = null;
  let audioFilterArg: string | null = null;

  if (hasAudio) {
    // Pass 1: Measure input loudness statistics
    const pass1Filter = `loudnorm=I=${targetI}:TP=${targetTp}:LRA=${targetLra}:print_format=json`;
    const pass1Result = await runExec(ffmpegBin, [
      "-hide_banner",
      "-nostats",
      "-y",
      "-i",
      inputMp4Path,
      "-vn",
      "-af",
      pass1Filter,
      "-f",
      "null",
      "-",
    ]);

    pass1Measurements = parseLoudnormJson(pass1Result.stderr);

    const hasFinitePass1 =
      pass1Measurements !== null &&
      Number.isFinite(pass1Measurements.inputI) &&
      Number.isFinite(pass1Measurements.inputTp) &&
      Number.isFinite(pass1Measurements.inputLra) &&
      Number.isFinite(pass1Measurements.inputThresh) &&
      Number.isFinite(pass1Measurements.targetOffset);

    if (hasFinitePass1 && pass1Measurements) {
      // Pass 2: Linear EBU R128 normalization using measured pass-1 stats
      audioFilterArg = [
        `loudnorm=I=${targetI}`,
        `TP=${targetTp}`,
        `LRA=${targetLra}`,
        `measured_I=${pass1Measurements.inputI}`,
        `measured_TP=${pass1Measurements.inputTp}`,
        `measured_LRA=${pass1Measurements.inputLra}`,
        `measured_thresh=${pass1Measurements.inputThresh}`,
        `offset=${pass1Measurements.targetOffset}`,
        "linear=true",
        "print_format=json",
      ].join(":");
    } else {
      // Fallback for near-silent inputs where pass-1 measured -inf
      audioFilterArg = `loudnorm=I=${targetI}:TP=${targetTp}:LRA=${targetLra}:print_format=json`;
    }
  }

  const buildPass2Args = (enc: ActiveVideoEncoder): string[] => {
    const args: string[] = [
      "-hide_banner",
      "-nostats",
      "-y",
      "-i",
      inputMp4Path,
      ...buildVideoEncodeArgs(enc),
    ];

    if (hasAudio && audioFilterArg) {
      args.push(
        "-af",
        audioFilterArg,
        "-c:a",
        "aac",
        "-b:a",
        audioBitrate,
        "-ar",
        "48000",
        "-ac",
        "2",
      );
    } else {
      args.push("-an");
    }

    args.push(outputMp4Path);
    return args;
  };

  let pass2Stderr = "";
  try {
    const res = await runExec(ffmpegBin, buildPass2Args(encoder));
    pass2Stderr = res.stderr;
  } catch (err) {
    if (encoder === "copy") {
      // Automatic fallback to H.264 re-encode if stream-copy fails
      encoder = await detectPreferredVideoEncoder(ffmpegBin, opts.preferNvenc !== false);
      try {
        const res = await runExec(ffmpegBin, buildPass2Args(encoder));
        pass2Stderr = res.stderr;
      } catch (reencodeErr) {
        if (encoder === "h264_nvenc") {
          cachedNvencAvailable = false;
          encoder = "libx264";
          const res = await runExec(ffmpegBin, buildPass2Args("libx264"));
          pass2Stderr = res.stderr;
        } else {
          throw reencodeErr;
        }
      }
    } else if (encoder === "h264_nvenc") {
      // Automatic fallback to libx264 if NVENC fails at runtime
      cachedNvencAvailable = false;
      encoder = "libx264";
      const res = await runExec(ffmpegBin, buildPass2Args("libx264"));
      pass2Stderr = res.stderr;
    } else {
      throw err;
    }
  }

  const pass2Measurements = hasAudio ? parseLoudnormJson(pass2Stderr) : null;

  return {
    inputIntegratedLufs: hasAudio
      ? finiteOrDefault(pass1Measurements?.inputI ?? Number.NaN, -99)
      : -99,
    outputIntegratedLufs: hasAudio
      ? finiteOrDefault(pass2Measurements?.outputI ?? Number.NaN, targetI)
      : -99,
    outputTruePeakDbtp: hasAudio
      ? finiteOrDefault(pass2Measurements?.outputTp ?? Number.NaN, targetTp)
      : -99,
    outputLraLu: hasAudio
      ? finiteOrDefault(pass2Measurements?.outputLra ?? Number.NaN, 0)
      : 0,
    videoCodec: "h264",
    audioCodec: hasAudio ? "aac" : "none",
    encoderUsed: encoder,
  };
}
