import type {
  CatalogClip,
  EditBlueprint,
  ResolvedStage1Bundle,
  SolvedTimelineScene,
  SolvedTransition,
} from "../types/core.js";

export interface SolvedTimelineResult {
  scenes: SolvedTimelineScene[];
  totalDurationSec: number;
  outroStartSec: number;
  outroDurationSec: number;
  outroTransition: SolvedTransition | null;
}

function roundTime(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveClipForScene(
  clipId: string,
  bundle: ResolvedStage1Bundle,
): { clip: CatalogClip; clipPath: string } {
  const clip = bundle.manifest.clips.find((c) => c.clip_id === clipId);
  if (!clip) {
    throw new Error(`Scene references unknown clip_id "${clipId}" not present in Stage 1 manifest.`);
  }
  const clipPath = bundle.resolvedClipPaths[clipId];
  if (!clipPath) {
    throw new Error(`Stage 1 bundle is missing resolved file path for clip_id "${clipId}".`);
  }
  return { clip, clipPath };
}

/**
 * Remotion `TransitionSeries`-inspired timeline solver with Stage 1 handle consumption.
 *
 * Key mathematical invariants:
 * 1. Every shader transition between Scene i and Scene i+1 consumes up to half its
 *    duration from Scene i's `handle_post_sec` and half from Scene i+1's `handle_pre_sec`,
 *    so BOTH clips carry live moving video across the entire shader transition window.
 * 2. When a clip's available pre/post handle is shorter than half the transition duration,
 *    the solver shifts the cut cleanly without ever producing `mediaStartSec < 0` or
 *    running past `clip_duration_sec`.
 * 3. `masterPeakSec` is mathematically exact for every scene:
 *    `mediaStartSec + (masterPeakSec - timelineStartSec) * playbackRate === trimStartSec + peakOffsetInSceneSec * playbackRate`.
 * 4. Outro CTA duration is appended cleanly (with an optional short shader cross-transition
 *    consuming the last scene's post-handle when available).
 */
export function solveTimeline(
  blueprint: EditBlueprint,
  bundle: ResolvedStage1Bundle,
): SolvedTimelineResult {
  if (blueprint.scenes.length === 0) {
    const outroDuration = Math.max(0, roundTime(blueprint.outroCta?.durationSec ?? 0));
    return {
      scenes: [],
      totalDurationSec: outroDuration,
      outroStartSec: 0,
      outroDurationSec: outroDuration,
      outroTransition: null,
    };
  }

  const resolvedPairs = blueprint.scenes.map((scene) => ({
    scene,
    ...resolveClipForScene(scene.clipId, bundle),
  }));

  // Pre-compute sanitized per-scene editorial parameters and available Stage 1 handles.
  const specs = resolvedPairs.map(({ scene, clip, clipPath }) => {
    const playbackRate = clamp(
      Number.isFinite(scene.playbackRate) && scene.playbackRate > 0 ? scene.playbackRate : 1,
      0.5,
      2.5,
    );
    const clipDuration = Math.max(0.5, clip.clip_duration_sec);
    const maxTrimStart = Math.max(0, clipDuration - 0.5);
    const trimStartSec = clamp(
      Number.isFinite(scene.trimStartSec) ? scene.trimStartSec : clip.in_clip_action_start_sec,
      0,
      maxTrimStart,
    );
    const maxPlayableFromTrim = Math.max(0.5, (clipDuration - trimStartSec) / playbackRate);
    const requestedDuration = Math.max(0.5, Number.isFinite(scene.durationSec) ? scene.durationSec : 3);
    const editorialDurationSec = Math.min(requestedDuration, maxPlayableFromTrim);
    const peakOffsetInSceneSec = clamp(
      Number.isFinite(scene.peakOffsetInSceneSec) ? scene.peakOffsetInSceneSec : editorialDurationSec * 0.5,
      0,
      editorialDurationSec,
    );

    // Pre-handle available in timeline seconds (media before trimStartSec).
    const availablePreMediaSec = Math.min(trimStartSec, Math.max(0, clip.handle_pre_sec));
    const availablePreTimelineSec = availablePreMediaSec / playbackRate;

    // Post-handle available in timeline seconds (media after trimStartSec + editorialDurationSec * rate).
    const editorialEndMediaSec = trimStartSec + editorialDurationSec * playbackRate;
    const remainingMediaAfterEditorial = Math.max(0, clipDuration - editorialEndMediaSec);
    const declaredPostMediaSec = Math.max(0, clip.handle_post_sec);
    // Allow consuming up to remaining clip media (preferring handle_post_sec budget).
    const availablePostMediaSec = Math.min(
      remainingMediaAfterEditorial,
      Math.max(declaredPostMediaSec, remainingMediaAfterEditorial),
    );
    const availablePostTimelineSec = availablePostMediaSec / playbackRate;

    return {
      scene,
      clip,
      clipPath,
      playbackRate,
      trimStartSec,
      editorialDurationSec,
      peakOffsetInSceneSec,
      availablePreTimelineSec,
      availablePostTimelineSec,
    };
  });

  // Compute transition durations between consecutive scenes.
  const n = specs.length;
  const transDur: number[] = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) {
    const curr = specs[i]!;
    const next = specs[i + 1]!;
    const shader = curr.scene.transitionOut?.shader ?? "none";
    const reqDur = curr.scene.transitionOut?.durationSec ?? 0;
    if (shader === "none" || reqDur <= 0) {
      transDur[i] = 0;
    } else {
      const maxAllowed = Math.min(1.2, curr.editorialDurationSec * 0.45, next.editorialDurationSec * 0.45);
      transDur[i] = roundTime(clamp(reqDur, 0.15, Math.max(0.15, maxAllowed)));
    }
  }

  // Solve editorial cursors, pre/post handle extensions, and exact transition windows.
  const editorialStart: number[] = new Array(n).fill(0);
  const preUsed: number[] = new Array(n).fill(0);
  const postUsed: number[] = new Array(n).fill(0);
  const solvedTransitions: Array<SolvedTransition | null> = new Array(n).fill(null);

  for (let i = 0; i < n - 1; i++) {
    const curr = specs[i]!;
    const next = specs[i + 1]!;
    const T = transDur[i]!;
    const nominalCut = editorialStart[i]! + curr.editorialDurationSec;

    if (T <= 0) {
      editorialStart[i + 1] = nominalCut;
      solvedTransitions[i] = null;
      continue;
    }

    // Ideal symmetric split: half into curr's post-handle, half into next's pre-handle.
    const half = T / 2;
    const postExt = Math.min(half, curr.availablePostTimelineSec);
    const preExt = Math.min(half, next.availablePreTimelineSec);

    // If one side has extra handle while the other fell short, rebalance up to T.
    const remainingAfterSymmetric = Math.max(0, T - (postExt + preExt));
    const extraPost = Math.min(remainingAfterSymmetric, Math.max(0, curr.availablePostTimelineSec - postExt));
    const finalPostExt = postExt + extraPost;

    const remainingAfterPost = Math.max(0, T - (finalPostExt + preExt));
    const extraPre = Math.min(remainingAfterPost, Math.max(0, next.availablePreTimelineSec - preExt));
    const finalPreExt = preExt + extraPre;

    // Any remaining shortfall overlaps the editorial windows cleanly.
    const editorialOverlap = Math.max(0, T - (finalPostExt + finalPreExt));

    // Scene i extends to `nominalCut + finalPostExt`.
    // Transition runs over `[transStart, transStart + T]` where `transStart + T = nominalCut + finalPostExt`.
    const transEnd = nominalCut + finalPostExt;
    const transStart = transEnd - T;

    // Scene i+1 begins its media element at `transStart` by consuming `finalPreExt` of its pre-handle,
    // so its editorial start lands at `transStart + finalPreExt = nominalCut - editorialOverlap`.
    postUsed[i] = finalPostExt;
    preUsed[i + 1] = finalPreExt;
    editorialStart[i + 1] = nominalCut - editorialOverlap;

    solvedTransitions[i] = {
      fromSceneId: curr.scene.sceneId,
      toSceneId: next.scene.sceneId,
      shader: curr.scene.transitionOut.shader,
      startSec: roundTime(transStart),
      durationSec: roundTime(T),
      sfx: curr.scene.transitionOut.sfx,
    };
  }

  // Handle outro CTA card (and transition from last scene into outro).
  const outroDurationSec = Math.max(0, roundTime(blueprint.outroCta?.durationSec ?? 0));
  const lastIdx = n - 1;
  const lastSpec = specs[lastIdx]!;
  const lastEditorialEnd = editorialStart[lastIdx]! + lastSpec.editorialDurationSec;

  let outroStartSec = roundTime(lastEditorialEnd);
  let outroTransition: SolvedTransition | null = null;

  if (outroDurationSec > 0) {
    const lastTransShader = lastSpec.scene.transitionOut?.shader ?? "none";
    const lastTransReq = lastSpec.scene.transitionOut?.durationSec ?? 0;
    const outroTransDur =
      lastTransShader === "none" || lastTransReq <= 0
        ? Math.min(0.35, outroDurationSec * 0.25, lastSpec.editorialDurationSec * 0.25)
        : clamp(
            lastTransReq,
            0.15,
            Math.min(0.8, outroDurationSec * 0.35, lastSpec.editorialDurationSec * 0.35),
          );

    const postExt = Math.min(outroTransDur, lastSpec.availablePostTimelineSec);
    postUsed[lastIdx] = postExt;
    const transEnd = lastEditorialEnd + postExt;
    const transStart = transEnd - outroTransDur;
    outroStartSec = roundTime(transStart);

    outroTransition = {
      fromSceneId: lastSpec.scene.sceneId,
      toSceneId: "scene-outro",
      shader: lastTransShader,
      startSec: roundTime(transStart),
      durationSec: roundTime(outroTransDur),
      sfx: lastSpec.scene.transitionOut?.sfx ?? "none",
    };
  }

  // Assemble SolvedTimelineScene array with exact peak alignment.
  const solvedScenes: SolvedTimelineScene[] = specs.map((spec, i) => {
    const timelineStart = editorialStart[i]! - preUsed[i]!;
    const timelineEnd = editorialStart[i]! + spec.editorialDurationSec + postUsed[i]!;
    const mediaStart = Math.max(0, spec.trimStartSec - preUsed[i]! * spec.playbackRate);
    const elementDuration = Math.max(0.25, timelineEnd - timelineStart);
    const masterPeak = editorialStart[i]! + spec.peakOffsetInSceneSec;

    return {
      sceneIndex: i,
      scene: spec.scene,
      clip: spec.clip,
      clipPath: spec.clipPath,
      timelineStartSec: roundTime(timelineStart),
      timelineEndSec: roundTime(timelineEnd),
      mediaStartSec: roundTime(mediaStart),
      elementDurationSec: roundTime(elementDuration),
      masterPeakSec: roundTime(masterPeak),
      transitionOut: i < n - 1 ? solvedTransitions[i]! : outroTransition,
    };
  });

  const lastSceneEnd = solvedScenes[lastIdx]!.timelineEndSec;
  const totalDurationSec =
    outroDurationSec > 0
      ? roundTime(Math.max(lastSceneEnd, outroStartSec + outroDurationSec))
      : roundTime(lastSceneEnd);

  return {
    scenes: solvedScenes,
    totalDurationSec,
    outroStartSec,
    outroDurationSec,
    outroTransition,
  };
}
