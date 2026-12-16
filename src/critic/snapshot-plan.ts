import type { CompiledProjectInfo } from "../types/core.js";

const MIN_SNAPSHOT_COUNT = 6;
const MAX_SNAPSHOT_COUNT = 8;
const MIN_GAP_SEC = 0.2;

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
 * Selects 6-8 critical editorial timestamps for visual QA snapshots.
 *
 * Timestamps are clamped to `[0.25, totalDurationSec - 0.25]` (or safely
 * narrowed for ultra-short compositions) and cover:
 *  1. Hook opening (~0.5s)
 *  2. Early caption page midpoint
 *  3. Scene transition midpoint
 *  4. Master peak climax (`masterPeakSec` of top-scoring scene)
 *  5. Secondary scene peak / midpoint
 *  6. Late-stage transition or caption page
 *  7. Outro CTA card near the end
 */
export function buildSnapshotTimestamps(project: CompiledProjectInfo): number[] {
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

  // 1. Hook opening (0.5s)
  pushCandidate(0.5);

  // 2. Early caption page midpoint (prefer first caption page after hook)
  const earlyCaption =
    project.captionPages.find((p) => p.endSec > 0.75) ?? project.captionPages[0];
  if (earlyCaption) {
    pushCandidate((earlyCaption.startSec + earlyCaption.endSec) / 2);
  } else {
    pushCandidate(total * 0.16);
  }

  // 3. First scene transition midpoint
  const transitions = project.solvedScenes
    .map((s) => s.transitionOut)
    .filter((tr): tr is NonNullable<typeof tr> => tr !== null && tr.shader !== "none");

  const firstTransition = transitions[0];
  if (firstTransition) {
    pushCandidate(firstTransition.startSec + firstTransition.durationSec / 2);
  } else if (project.solvedScenes.length > 1) {
    const boundary = project.solvedScenes[0]?.timelineEndSec;
    pushCandidate(boundary);
  } else {
    pushCandidate(total * 0.34);
  }

  // 4. Master climax peak (`masterPeakSec` of highest-scoring scene)
  let peakScene = project.solvedScenes[0];
  for (const scene of project.solvedScenes) {
    const currentScore = peakScene?.clip?.scores?.composite_score ?? -1;
    const nextScore = scene.clip?.scores?.composite_score ?? -1;
    if (nextScore > currentScore) {
      peakScene = scene;
    }
  }
  if (peakScene) {
    pushCandidate(peakScene.masterPeakSec);
  } else {
    pushCandidate(total * 0.5);
  }

  // 5. Secondary scene peak / midpoint (distinct from climax scene)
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
    pushCandidate(total * 0.65);
  }

  // 6. Late transition midpoint or late caption page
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

  // 7. Outro card near the end
  pushCandidate(Math.max(minT, total - 0.65));

  // Deduplicate within MIN_GAP_SEC while respecting priority order
  const effectiveGap = Math.min(MIN_GAP_SEC, (maxT - minT) / (MIN_SNAPSHOT_COUNT + 1));
  const selected: number[] = [];
  for (const t of candidates) {
    if (selected.length >= MAX_SNAPSHOT_COUNT) break;
    if (isDistinct(t, selected, effectiveGap)) {
      selected.push(t);
    }
  }

  // Pad evenly across [minT, maxT] if fewer than 6 unique points were found
  if (selected.length < MIN_SNAPSHOT_COUNT) {
    const span = maxT - minT;
    const gridSlots = MIN_SNAPSHOT_COUNT + 2;
    for (let i = 1; i <= gridSlots && selected.length < MIN_SNAPSHOT_COUNT; i++) {
      const probe = clampT(minT + (span * i) / (gridSlots + 1));
      if (isDistinct(probe, selected, effectiveGap)) {
        selected.push(probe);
      }
    }
  }

  // If still fewer than 6 (very short timeline), relax gap slightly to guarantee coverage
  if (selected.length < MIN_SNAPSHOT_COUNT && maxT - minT >= 0.3) {
    const step = (maxT - minT) / (MIN_SNAPSHOT_COUNT - 1);
    for (let i = 0; i < MIN_SNAPSHOT_COUNT && selected.length < MIN_SNAPSHOT_COUNT; i++) {
      const probe = clampT(minT + step * i);
      if (isDistinct(probe, selected, 0.03)) {
        selected.push(probe);
      }
    }
  }

  selected.sort((a, b) => a - b);
  return selected.slice(0, MAX_SNAPSHOT_COUNT);
}
