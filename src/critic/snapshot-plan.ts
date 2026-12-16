import type { CompiledProjectInfo } from "../types/core.js";

const DEFAULT_MAX_SNAPSHOT_COUNT = 4;
const ABSOLUTE_MAX_SNAPSHOT_COUNT = 8;
const MIN_GAP_SEC = 0.2;

export interface SnapshotPlanOptions {
  /** Target maximum number of snapshot frames to sample (defaults to 4 key moments). */
  maxFrames?: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isDistinct(candidate: number, existing: number[], minGap: number): boolean {
  return existing.every((t) => Math.abs(t - candidate) >= minGap);
}

/**
 * Selects critical editorial timestamps for visual QA snapshots (defaulting to 4 lean key moments:
 * hook ~0.6s, mid-scene/transition, climax peak, and outro; expandable up to 8 via `options.maxFrames`).
 *
 * Timestamps are clamped to `[0.25, totalDurationSec - 0.25]` (or safely
 * narrowed for ultra-short compositions).
 */
export function buildSnapshotTimestamps(
  project: CompiledProjectInfo,
  options: SnapshotPlanOptions = {},
): number[] {
  const targetCount = Math.max(
    1,
    Math.min(
      ABSOLUTE_MAX_SNAPSHOT_COUNT,
      Math.round(options.maxFrames ?? DEFAULT_MAX_SNAPSHOT_COUNT),
    ),
  );

  const total = Number.isFinite(project.totalDurationSec) && project.totalDurationSec > 0
    ? project.totalDurationSec
    : 1.0;

  const edgeMargin = total >= 1.0 ? 0.25 : Math.max(0.05, total * 0.1);
  const minT = round2(Math.min(edgeMargin, total / 2));
  const maxT = round2(Math.max(minT, total - edgeMargin));

  if (maxT - minT < 0.05) {
    return [round2(total / 2)];
  }

  const clampT = (t: number): number => round2(clamp(t, minT, maxT));
  const candidates: number[] = [];
  const pushCandidate = (t: number | undefined): void => {
    if (t === undefined || !Number.isFinite(t)) return;
    candidates.push(clampT(t));
  };

  // Identify climax scene (highest composite score) and transitions up front
  let peakScene = project.solvedScenes[0];
  for (const scene of project.solvedScenes) {
    const currentScore = peakScene?.clip?.scores?.composite_score ?? -1;
    const nextScore = scene.clip?.scores?.composite_score ?? -1;
    if (nextScore > currentScore) {
      peakScene = scene;
    }
  }

  const transitions = project.solvedScenes
    .map((s) => s.transitionOut)
    .filter((tr): tr is NonNullable<typeof tr> => tr !== null && tr.shader !== "none");

  // Core 4 key moments (hook ~0.6s, mid-scene, climax-peak, outro)
  // 1. Hook opening (~0.6s)
  pushCandidate(0.6);

  // 2. Master climax peak (`masterPeakSec` of highest-scoring scene)
  if (peakScene) {
    pushCandidate(peakScene.masterPeakSec);
  } else {
    pushCandidate(total * 0.62);
  }

  // 3. Mid-scene (first transition midpoint, scene boundary, or mid-timeline)
  const firstTransition = transitions[0];
  if (firstTransition) {
    pushCandidate(firstTransition.startSec + firstTransition.durationSec / 2);
  } else if (project.solvedScenes.length > 1) {
    const boundary = project.solvedScenes[0]?.timelineEndSec;
    pushCandidate(boundary);
  } else {
    pushCandidate(total * 0.38);
  }

  // 4. Outro card near the end
  pushCandidate(Math.max(minT, total - 0.65));

  // Additional editorial moments when caller requests > 4 frames
  // 5. Early caption page midpoint (prefer first caption page after hook)
  const earlyCaption =
    project.captionPages.find((p) => p.endSec > 0.75) ?? project.captionPages[0];
  if (earlyCaption) {
    pushCandidate((earlyCaption.startSec + earlyCaption.endSec) / 2);
  } else {
    pushCandidate(total * 0.2);
  }

  // 6. Secondary scene peak / midpoint (distinct from climax scene)
  const secondaryScene =
    project.solvedScenes.find((s) => s.sceneIndex !== peakScene?.sceneIndex) ??
    project.solvedScenes[Math.floor(project.solvedScenes.length / 2)];
  if (secondaryScene) {
    const secondaryT =
      Number.isFinite(secondaryScene.masterPeakSec)
        ? secondaryScene.masterPeakSec
        : (secondaryScene.timelineStartSec + secondaryScene.timelineEndSec) / 2;
    pushCandidate(secondaryT);
  } else {
    pushCandidate(total * 0.5);
  }

  // 7. Late transition midpoint or late caption page
  const secondTransition = transitions[1];
  if (secondTransition) {
    pushCandidate(secondTransition.startSec + secondTransition.durationSec / 2);
  } else if (project.captionPages.length > 2) {
    const lateCaption = project.captionPages[project.captionPages.length - 2];
    if (lateCaption) {
      pushCandidate((lateCaption.startSec + lateCaption.endSec) / 2);
    }
  } else {
    pushCandidate(total * 0.78);
  }

  // Deduplicate within effectiveGap while respecting priority order
  const effectiveGap = Math.min(MIN_GAP_SEC, (maxT - minT) / (targetCount + 1));
  const selected: number[] = [];
  for (const t of candidates) {
    if (selected.length >= targetCount) break;
    if (isDistinct(t, selected, effectiveGap)) {
      selected.push(t);
    }
  }

  // Pad evenly across [minT, maxT] if fewer than targetCount unique points were found
  if (selected.length < targetCount) {
    const span = maxT - minT;
    const gridSlots = targetCount + 2;
    for (let i = 1; i <= gridSlots && selected.length < targetCount; i++) {
      const probe = clampT(minT + (span * i) / (gridSlots + 1));
      if (isDistinct(probe, selected, effectiveGap)) {
        selected.push(probe);
      }
    }
  }

  // If still fewer than targetCount (very short timeline), relax gap slightly to guarantee coverage
  if (selected.length < targetCount && targetCount > 1 && maxT - minT >= 0.3) {
    const step = (maxT - minT) / (targetCount - 1);
    for (let i = 0; i < targetCount && selected.length < targetCount; i++) {
      const probe = clampT(minT + step * i);
      if (isDistinct(probe, selected, 0.03)) {
        selected.push(probe);
      }
    }
  }

  selected.sort((a, b) => a - b);
  return selected.slice(0, targetCount);
}
