import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractJsonPayload, type HyperFramesRunner } from "../hyperframes/index.js";
import type { ReferenceVideoGrammar } from "../types/core.js";

export interface MeasureReferenceVideoGrammarInput {
  videoPath: string;
  runner: HyperFramesRunner;
  outDir?: string;
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

async function runMeasureJson(
  runner: HyperFramesRunner,
  args: string[],
): Promise<Record<string, unknown> | null> {
  try {
    const res = await runner.runRaw("measure", args, { timeoutMs: 120_000 });
    const parsed = extractJsonPayload<Record<string, unknown>>(res.stdout);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Runs HyperFrames' local `measure` toolchain (`probe`, `cuts`, `events --map`, `look`)
 * on a reference video to extract quantitative editing grammar (dimensions, pacing cadence,
 * first-3s hook density, color look) and actionable director notes.
 * Gracefully handles partial or unavailable command outputs.
 */
export async function measureReferenceVideoGrammar(
  input: MeasureReferenceVideoGrammarInput,
): Promise<ReferenceVideoGrammar> {
  const absVideoPath = path.resolve(input.videoPath);

  const [probeData, cutsData, eventsData, lookData] = await Promise.all([
    runMeasureJson(input.runner, ["probe", absVideoPath]),
    runMeasureJson(input.runner, ["cuts", absVideoPath]),
    runMeasureJson(input.runner, ["events", absVideoPath, "--map"]),
    runMeasureJson(input.runner, ["look", absVideoPath]),
  ]);

  const probeCanvas =
    probeData?.canvas && typeof probeData.canvas === "object"
      ? (probeData.canvas as Record<string, unknown>)
      : undefined;

  const width =
    asFiniteNumber(probeData?.width) ?? asFiniteNumber(probeCanvas?.width) ?? 0;
  const height =
    asFiniteNumber(probeData?.height) ?? asFiniteNumber(probeCanvas?.height) ?? 0;
  const fps =
    asFiniteNumber(probeData?.fps) ??
    asFiniteNumber(cutsData?.fps) ??
    asFiniteNumber(probeCanvas?.fps) ??
    30;
  const durationSec = round2(
    asFiniteNumber(probeData?.duration) ??
      asFiniteNumber(probeData?.picture_duration) ??
      asFiniteNumber(cutsData?.end) ??
      asFiniteNumber(lookData?.end) ??
      0,
  );

  const cutsList = Array.isArray(cutsData?.cuts)
    ? (cutsData.cuts as Array<Record<string, unknown>>)
    : [];
  const shotsList = Array.isArray(cutsData?.shots)
    ? (cutsData.shots as Array<Record<string, unknown>>)
    : [];

  const cutCount = cutsList.length;

  const shotDurations = shotsList
    .map((shot) => {
      const explicit = asFiniteNumber(shot.seconds);
      if (explicit !== undefined && explicit > 0) return explicit;
      const start = asFiniteNumber(shot.start);
      const end = asFiniteNumber(shot.end);
      if (start !== undefined && end !== undefined && end > start) {
        return end - start;
      }
      return undefined;
    })
    .filter((d): d is number => d !== undefined && d > 0);

  const medianShotDurationSec = round2(
    shotDurations.length > 0
      ? median(shotDurations)
      : durationSec > 0
        ? durationSec / Math.max(1, cutCount + 1)
        : 0,
  );

  const cutsPerMinute =
    durationSec > 0 ? round2((cutCount / durationSec) * 60) : 0;

  let first3sEventCount = 0;
  const eventsList = Array.isArray(eventsData?.events)
    ? (eventsData.events as Array<Record<string, unknown>>)
    : [];
  if (eventsList.length > 0) {
    first3sEventCount = eventsList.filter((ev) => {
      const t = asFiniteNumber(ev.t);
      return t !== undefined && t >= 0 && t <= 3.0;
    }).length;
  } else if (Array.isArray(eventsData?.windows)) {
    first3sEventCount = (eventsData.windows as Array<Record<string, unknown>>).filter(
      (win) => {
        const start = asFiniteNumber(win.start) ?? asFiniteNumber(win.t);
        return start !== undefined && start <= 3.0;
      },
    ).length;
  } else if (cutsList.length > 0) {
    first3sEventCount = cutsList.filter((c) => {
      const t = asFiniteNumber(c.t);
      return t !== undefined && t <= 3.0;
    }).length;
  }

  const brightness =
    asFiniteNumber(lookData?.luma) ?? asFiniteNumber(lookData?.brightness);
  const contrast = asFiniteNumber(lookData?.contrast);
  const saturation = asFiniteNumber(lookData?.saturation);
  const warmth = asFiniteNumber(lookData?.warmth);

  const lookSummary =
    brightness !== undefined ||
    contrast !== undefined ||
    saturation !== undefined ||
    warmth !== undefined
      ? {
          ...(brightness !== undefined ? { brightness: round2(brightness) } : {}),
          ...(contrast !== undefined ? { contrast: round2(contrast) } : {}),
          ...(saturation !== undefined ? { saturation: round2(saturation) } : {}),
          ...(warmth !== undefined ? { warmth: round2(warmth) } : {}),
        }
      : undefined;

  const notes: string[] = [];

  if (width > 0 && height > 0) {
    const orientation =
      height > width
        ? "vertical 9:16"
        : width > height
          ? "landscape 16:9"
          : "square 1:1";
    notes.push(
      `Measured ${orientation} reference (${width}x${height} @ ${round2(fps)}fps, ${durationSec.toFixed(1)}s).`,
    );
  } else {
    notes.push("Probe dimensions unavailable; using partial HyperFrames measure metrics.");
  }

  if (durationSec > 0) {
    const pacingBucket =
      medianShotDurationSec > 0 && medianShotDurationSec <= 2.2
        ? "rapid high-retention short-form cadence"
        : medianShotDurationSec <= 4.5
          ? "punchy viral montage cadence"
          : "deliberate showcase pacing";
    notes.push(
      `Pacing grammar: ${cutCount} hard cuts (${cutsPerMinute.toFixed(1)} cuts/min), median shot ${medianShotDurationSec.toFixed(2)}s (${pacingBucket}).`,
    );
  }

  if (first3sEventCount >= 3) {
    notes.push(
      `High opening hook density: ${first3sEventCount} visual/audio events within the first 3.0s — mirror with immediate motion, punch-zoom, and early title/feature beat.`,
    );
  } else if (first3sEventCount > 0) {
    notes.push(
      `Opening 3.0s contains ${first3sEventCount} measured event(s); open on crisp action at Frame 0 with zero dead lead-in.`,
    );
  }

  const soundObj =
    eventsData?.sound && typeof eventsData.sound === "object"
      ? (eventsData.sound as Record<string, unknown>)
      : undefined;
  const measuredBpm = asFiniteNumber(soundObj?.bpm);
  if (measuredBpm !== undefined && measuredBpm >= 60 && measuredBpm <= 200) {
    notes.push(
      `Detected audio rhythm around ${Math.round(measuredBpm)} BPM — align BGM target BPM and peak punch-ins to this pulse.`,
    );
  }

  if (lookSummary) {
    const toneParts: string[] = [];
    if (lookSummary.brightness !== undefined) {
      toneParts.push(`luma=${lookSummary.brightness}`);
    }
    if (lookSummary.contrast !== undefined) {
      toneParts.push(`contrast=${lookSummary.contrast}`);
    }
    if (lookSummary.saturation !== undefined) {
      toneParts.push(`sat=${lookSummary.saturation}`);
    }
    if (lookSummary.warmth !== undefined) {
      const warmthLabel =
        lookSummary.warmth > 8
          ? "warm"
          : lookSummary.warmth < -8
            ? "cool"
            : "neutral";
      toneParts.push(`warmth=${lookSummary.warmth} (${warmthLabel})`);
    }
    notes.push(`Visual grade profile: ${toneParts.join(", ")}.`);
  }

  if (Array.isArray(probeData?.notes)) {
    for (const rawNote of probeData.notes) {
      if (typeof rawNote === "string" && rawNote.trim()) {
        notes.push(`Probe note: ${rawNote.trim()}`);
      }
    }
  }

  const result: ReferenceVideoGrammar = {
    videoPath: absVideoPath,
    width: Math.round(width),
    height: Math.round(height),
    fps: round2(fps),
    durationSec,
    cutCount,
    medianShotDurationSec,
    cutsPerMinute,
    first3sEventCount,
    ...(lookSummary ? { lookSummary } : {}),
    notes,
  };

  if (input.outDir) {
    try {
      await mkdir(input.outDir, { recursive: true });
      const base = path.basename(absVideoPath, path.extname(absVideoPath)).replace(/[^a-zA-Z0-9_-]+/g, "_");
      const outPath = path.join(input.outDir, `${base || "reference"}_grammar.json`);
      await writeFile(outPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
    } catch {
      // Best-effort artifact write
    }
  }

  return result;
}
