import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import type {
  AspectFormat,
  BlueprintPatch,
  BrandStyleKit,
  CaptionPage,
  CompiledProjectInfo,
  DualCompiledProjects,
  EditBlueprint,
  ResolvedStage1Bundle,
  ScheduledSfxCue,
  StudioConfig,
  SynthesizedMediaBundle,
  WordTimestamp,
} from "../types/core.js";
import { writeProjectCreditLimit } from "../hyperframes/index.js";
import {
  computeVerticalFrameLayout,
  createTikTokStyleCaptions,
  solveTimeline,
  type SolvedTimelineResult,
} from "../remotion-bridge/index.js";
import {
  buildCompositionDocument,
  type CompiledBgmTrackRef,
  type CompiledBrandFontRef,
  type CompiledMediaAssetRefs,
  type CompiledSfxTrackRef,
  type CompiledVoiceTrackRef,
  type FormatVisualTweaks,
} from "./dom-builder.js";

export interface CompileDualProjectsInput {
  blueprint: EditBlueprint;
  bundle: ResolvedStage1Bundle;
  media: SynthesizedMediaBundle;
  runDir: string;
  config: StudioConfig;
  visualTweaks?: Partial<Record<AspectFormat, FormatVisualTweaks>>;
  brandKit?: BrandStyleKit;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round3(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

function sanitizeFileSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "asset";
}

function allocateDiscreteSfxTracks(
  cues: ReadonlyArray<ScheduledSfxCue>,
  totalDurationSec: number,
  sfxDir: string,
): { sfxTracks: CompiledSfxTrackRef[]; maxSfxLane: number } {
  const validCues: Array<{
    cue: ScheduledSfxCue;
    startSec: number;
    durationSec: number;
    relAssetName: string;
  }> = [];

  const linkedBySrcPath = new Map<string, string>();
  const usedRelNames = new Set<string>();
  let sfxDirCreated = false;

  for (const cue of cues) {
    if (!cue.audioPath || !existsSync(cue.audioPath)) continue;
    const startSec = round3(Math.max(0, cue.startSec));
    const remaining = totalDurationSec - startSec;
    const durationSec = round3(Math.min(cue.durationSec, remaining));
    if (durationSec < 0.05) continue;

    const absSrc = resolve(cue.audioPath);
    let relAssetName = linkedBySrcPath.get(absSrc);
    if (!relAssetName) {
      if (!sfxDirCreated) {
        mkdirSync(sfxDir, { recursive: true });
        sfxDirCreated = true;
      }
      const rawName = cue.relAssetName ? basename(cue.relAssetName) : basename(cue.audioPath);
      const ext = extname(rawName) || extname(cue.audioPath) || ".wav";
      const stem = sanitizeFileSegment(basename(rawName, extname(rawName)));
      let candidate = `${stem}${ext}`;
      let suffix = 1;
      while (usedRelNames.has(candidate)) {
        candidate = `${stem}_${suffix++}${ext}`;
      }
      usedRelNames.add(candidate);
      linkOrCopyFile(absSrc, join(sfxDir, candidate));
      relAssetName = candidate;
      linkedBySrcPath.set(absSrc, relAssetName);
    }

    validCues.push({ cue, startSec, durationSec, relAssetName });
  }

  // Sort chronologically for deterministic greedy lane packing.
  validCues.sort((a, b) => a.startSec - b.startSec || a.cue.id.localeCompare(b.cue.id));

  // Greedy non-overlapping lane allocator starting at Lane 5.
  const laneIntervals = new Map<number, Array<{ start: number; end: number }>>();
  const seenFingerprints = new Set<string>();
  const usedIds = new Set<string>();
  const sfxTracks: CompiledSfxTrackRef[] = [];
  let maxSfxLane = 4;

  for (const entry of validCues) {
    const src = `assets/sfx/${entry.relAssetName}`;
    const fingerprint = `${src}|${entry.startSec}|${entry.durationSec}`;
    if (seenFingerprints.has(fingerprint)) continue;
    seenFingerprints.add(fingerprint);

    const endSec = round3(entry.startSec + entry.durationSec);
    let assignedLane = 5;
    while (true) {
      const placed = laneIntervals.get(assignedLane) ?? [];
      const overlaps = placed.some(
        (iv) => iv.end > entry.startSec + 1e-6 && iv.start < endSec - 1e-6,
      );
      if (!overlaps) {
        placed.push({ start: entry.startSec, end: endSec });
        laneIntervals.set(assignedLane, placed);
        break;
      }
      assignedLane += 1;
    }

    if (assignedLane > maxSfxLane) {
      maxSfxLane = assignedLane;
    }

    const baseId = sanitizeFileSegment(entry.cue.id || `sfx_${sfxTracks.length}`);
    let uniqueId = baseId;
    let idCounter = 1;
    while (usedIds.has(uniqueId)) {
      uniqueId = `${baseId}_${idCounter++}`;
    }
    usedIds.add(uniqueId);

    sfxTracks.push({
      id: uniqueId,
      src,
      startSec: entry.startSec,
      durationSec: entry.durationSec,
      volume: round3(clamp(entry.cue.volume, 0, 1)),
      trackIndex: assignedLane,
    });
  }

  return { sfxTracks, maxSfxLane };
}

/**
 * Links `srcPath` into `destPath` using a zero-byte hardlink first, falling back
 * to a file copy if hardlinking fails (e.g., cross-volume `EXDEV` or filesystem restriction).
 */
function linkOrCopyFile(srcPath: string, destPath: string): void {
  const absSrc = resolve(srcPath);
  const absDest = resolve(destPath);
  if (absSrc === absDest) return;
  if (existsSync(absDest)) {
    rmSync(absDest, { force: true });
  }
  try {
    linkSync(absSrc, absDest);
  } catch {
    copyFileSync(absSrc, absDest);
  }
}

function copyVendorAssetsIntoProject(vendorAssetsDir: string, projectDir: string): void {
  const targetVendorDir = join(projectDir, "assets", "vendor");
  const targetFontsDir = join(targetVendorDir, "fonts");
  mkdirSync(targetFontsDir, { recursive: true });

  const vendorScripts: Array<{ srcName: string; destName: string }> = [
    { srcName: "gsap.min.js", destName: "gsap.min.js" },
    {
      srcName: "hyperframes-shader-transitions.js",
      destName: "hyperframes-shader-transitions.min.js",
    },
  ];
  for (const { srcName, destName } of vendorScripts) {
    const src = join(vendorAssetsDir, srcName);
    if (!existsSync(src)) {
      throw new Error(`Required local vendor script missing at ${src}`);
    }
    linkOrCopyFile(src, join(targetVendorDir, destName));
  }

  const srcFontsDir = join(vendorAssetsDir, "fonts");
  if (!existsSync(srcFontsDir)) {
    throw new Error(`Required local vendor fonts directory missing at ${srcFontsDir}`);
  }
  for (const entry of readdirSync(srcFontsDir)) {
    const srcFont = join(srcFontsDir, entry);
    if (!statSync(srcFont).isFile()) continue;
    linkOrCopyFile(srcFont, join(targetFontsDir, entry));
  }
}

/**
 * Fallback caption word generator when `media.allWordsTimeline` is empty and
 * Stage 1 clips contain spoken transcript segments inside the trimmed window.
 */
function buildFallbackTranscriptWords(timeline: SolvedTimelineResult): WordTimestamp[] {
  const words: WordTimestamp[] = [];
  let counter = 0;

  for (const solved of timeline.scenes) {
    const rate = solved.scene.playbackRate || 1;
    const clipWindowStart = solved.mediaStartSec;
    const clipWindowEnd = clipWindowStart + solved.elementDurationSec * rate;

    for (const seg of solved.clip.transcript) {
      if (seg.end_in_clip_sec <= clipWindowStart || seg.start_in_clip_sec >= clipWindowEnd) {
        continue;
      }
      const segStartClip = Math.max(clipWindowStart, seg.start_in_clip_sec);
      const segEndClip = Math.min(clipWindowEnd, seg.end_in_clip_sec);
      const segStartMaster = solved.timelineStartSec + (segStartClip - clipWindowStart) / rate;
      const segEndMaster = solved.timelineStartSec + (segEndClip - clipWindowStart) / rate;
      const tokens = seg.text.trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0 || segEndMaster <= segStartMaster + 0.05) continue;

      const step = (segEndMaster - segStartMaster) / tokens.length;
      for (let t = 0; t < tokens.length; t++) {
        words.push({
          id: `tr-w-${counter++}`,
          text: tokens[t]!,
          startSec: segStartMaster + t * step,
          endSec: segStartMaster + (t + 1) * step,
          speaker: seg.speaker_or_source,
        });
      }
    }
  }

  return words;
}

/**
 * Pure immutable blueprint patcher used by the Critic/Director self-repair loop.
 * Applies `sceneOverrides` (by `sceneId`) and `overlayOverrides` (by `id`) with safe clamping.
 */
export function applyBlueprintPatch(
  blueprint: EditBlueprint,
  patch: BlueprintPatch,
): EditBlueprint {
  const sceneOverrideMap = new Map(
    (patch.sceneOverrides ?? []).map((ov) => [ov.sceneId, ov] as const),
  );
  const overlayOverrideMap = new Map(
    (patch.overlayOverrides ?? []).map((ov) => [ov.id, ov] as const),
  );

  // VFX Protection: if a repair patch attempts to strip transition shaders to "none" on EVERY
  // non-final scene at once, preserve each scene's existing non-"none" shader so visual polish isn't lost.
  const nonFinalScenes = blueprint.scenes.slice(0, Math.max(0, blueprint.scenes.length - 1));
  const nonFinalWithShader = nonFinalScenes.filter((s) => s.transitionOut.shader !== "none");
  const stripsAllNonFinalTransitions =
    nonFinalWithShader.length > 0 &&
    nonFinalWithShader.every((s) => sceneOverrideMap.get(s.sceneId)?.transitionShader === "none");

  const nextScenes = blueprint.scenes.map((scene) => {
    const ov = sceneOverrideMap.get(scene.sceneId);
    if (!ov) return { ...scene, transitionOut: { ...scene.transitionOut } };

    const nextShader =
      stripsAllNonFinalTransitions &&
      ov.transitionShader === "none" &&
      scene.transitionOut.shader !== "none"
        ? scene.transitionOut.shader
        : (ov.transitionShader ?? scene.transitionOut.shader);

    return {
      ...scene,
      verticalMode: ov.verticalMode ?? scene.verticalMode,
      focalCenterXNorm:
        ov.focalCenterXNorm !== undefined
          ? clamp(ov.focalCenterXNorm, 0.05, 0.95)
          : scene.focalCenterXNorm,
      focalCenterYNorm:
        ov.focalCenterYNorm !== undefined
          ? clamp(ov.focalCenterYNorm, 0.05, 0.95)
          : scene.focalCenterYNorm,
      peakPunchZoom:
        ov.peakPunchZoom !== undefined
          ? clamp(ov.peakPunchZoom, 1.0, 1.18)
          : scene.peakPunchZoom,
      durationSec:
        ov.durationSec !== undefined ? Math.max(0.5, ov.durationSec) : scene.durationSec,
      transitionOut: {
        ...scene.transitionOut,
        shader: nextShader,
      },
    };
  });

  const nextOverlays = blueprint.heroOverlays.map((overlay) => {
    const ov = overlayOverrideMap.get(overlay.id);
    if (!ov) return { ...overlay };

    return {
      ...overlay,
      kind: ov.kind ?? overlay.kind,
      headline: ov.headline ?? overlay.headline,
      subtext: ov.subtext !== undefined ? ov.subtext : overlay.subtext,
      startInSceneSec:
        ov.startInSceneSec !== undefined
          ? Math.max(0.15, ov.startInSceneSec)
          : overlay.startInSceneSec,
      durationSec:
        ov.durationSec !== undefined ? Math.max(0.5, ov.durationSec) : overlay.durationSec,
      position: ov.position ?? overlay.position,
      customHtmlFragment:
        ov.customHtmlFragment !== undefined ? ov.customHtmlFragment : overlay.customHtmlFragment,
      customCss: ov.customCss !== undefined ? ov.customCss : overlay.customCss,
    };
  });

  return {
    ...blueprint,
    theme: { ...blueprint.theme },
    outroCta: { ...blueprint.outroCta },
    scenes: nextScenes,
    voiceoverSegments: blueprint.voiceoverSegments.map((v) => ({ ...v })),
    heroOverlays: nextOverlays,
    graphicBadges: blueprint.graphicBadges.map((b) => ({ ...b })),
  };
}

function stageSingleFormatProject(opts: {
  format: AspectFormat;
  width: number;
  height: number;
  projectDir: string;
  blueprint: EditBlueprint;
  timeline: SolvedTimelineResult;
  captionPages: CaptionPage[];
  burnCaptions: boolean;
  media: SynthesizedMediaBundle;
  config: StudioConfig;
  visualTweaks?: FormatVisualTweaks;
  brandKit?: BrandStyleKit;
}): CompiledProjectInfo {
  const {
    format,
    width,
    height,
    projectDir,
    blueprint,
    timeline,
    captionPages,
    burnCaptions,
    media,
    config,
    visualTweaks,
    brandKit,
  } = opts;

  const clipsDir = join(projectDir, "assets", "clips");
  const badgesDir = join(projectDir, "assets", "badges");
  mkdirSync(clipsDir, { recursive: true });
  mkdirSync(badgesDir, { recursive: true });

  // 1. Copy/link vendor assets (gsap, shader transitions, local woff2 fonts).
  copyVendorAssetsIntoProject(config.vendorAssetsDir, projectDir);

  // 2. Hardlink (or copy) video clips + zero-byte secondary aliases for split/cinema modes.
  const primaryClipSrcByScene: Record<number, string> = {};
  const facecamAliasSrcByScene: Record<number, string> = {};
  const backdropAliasSrcByScene: Record<number, string> = {};
  const linkedByClipId = new Map<string, string>();

  for (const solved of timeline.scenes) {
    const ext = extname(solved.clipPath) || ".mp4";
    const safeId = sanitizeFileSegment(solved.clip.clip_id);
    let relPath = linkedByClipId.get(solved.clip.clip_id);
    if (!relPath) {
      const fileName = `${safeId}${ext}`;
      linkOrCopyFile(solved.clipPath, join(clipsDir, fileName));
      relPath = `assets/clips/${fileName}`;
      linkedByClipId.set(solved.clip.clip_id, relPath);
    }
    primaryClipSrcByScene[solved.sceneIndex] = relPath;

    const layout = computeVerticalFrameLayout(solved.scene, solved.clip, width, height);
    if (layout.mode === "facecam_split") {
      const aliasName = `${safeId}_s${solved.sceneIndex}_cam${ext}`;
      linkOrCopyFile(solved.clipPath, join(clipsDir, aliasName));
      facecamAliasSrcByScene[solved.sceneIndex] = `assets/clips/${aliasName}`;
    } else if (layout.mode === "cinema_hud_card") {
      const aliasName = `${safeId}_s${solved.sceneIndex}_bg${ext}`;
      linkOrCopyFile(solved.clipPath, join(clipsDir, aliasName));
      backdropAliasSrcByScene[solved.sceneIndex] = `assets/clips/${aliasName}`;
    }
  }

  // 3. Stage audio tracks:
  //    Backward compatibility: use legacy monolithic `master_audio.wav` ONLY when explicitly
  //    provided AND there are no discrete `sfxCues` and no discrete `voiceClips`.
  //    Otherwise emit discrete Studio-native audio lanes (Lane 4 voice, Lane 5+ SFX, max+1 BGM).
  const hasDiscreteVoice = media.voiceClips.length > 0;
  const hasDiscreteSfx = Boolean(media.sfxCues && media.sfxCues.length > 0);
  const hasMasterAudioFile = Boolean(media.masterAudioPath && existsSync(media.masterAudioPath));
  const useLegacyMasterAudio = hasMasterAudioFile && !hasDiscreteSfx && !hasDiscreteVoice;

  let masterAudioSrc: string | null = null;
  let fallbackBgmSrc: string | null = null;
  const voiceTracks: CompiledVoiceTrackRef[] = [];
  let sfxTracks: CompiledSfxTrackRef[] = [];
  let bgmTrack: CompiledBgmTrackRef | null = null;

  if (useLegacyMasterAudio && media.masterAudioPath) {
    const ext = extname(media.masterAudioPath) || ".wav";
    const fileName = `master_audio${ext}`;
    linkOrCopyFile(media.masterAudioPath, join(projectDir, "assets", fileName));
    masterAudioSrc = `assets/${fileName}`;
  } else {
    // Lane 4: Discrete Voiceover Clips -> assets/voice/<filename>
    if (media.voiceClips.length > 0) {
      const voiceDir = join(projectDir, "assets", "voice");
      let voiceDirCreated = false;
      const usedVoiceNames = new Set<string>();

      let voiceCursorSec = 0;
      const orderedVoice = media.voiceClips
        .map((vc, idx) => {
          const solved = timeline.scenes[vc.sceneIndex];
          const rawAbsStart = round3(
            Math.max(0, (solved ? solved.timelineStartSec : 0) + Math.max(0, vc.offsetInSceneSec)),
          );
          return { vc, idx, rawAbsStart };
        })
        .sort((a, b) => a.rawAbsStart - b.rawAbsStart || a.idx - b.idx);

      for (const { vc, idx, rawAbsStart } of orderedVoice) {
        if (!vc.audioPath || !existsSync(vc.audioPath)) continue;

        const absStart = round3(Math.max(rawAbsStart, voiceCursorSec));
        const dur = round3(Math.min(vc.durationSec, timeline.totalDurationSec - absStart));
        if (dur < 0.05) continue;
        voiceCursorSec = round3(absStart + dur + 0.05);

        if (!voiceDirCreated) {
          mkdirSync(voiceDir, { recursive: true });
          voiceDirCreated = true;
        }
        const ext = extname(vc.audioPath) || ".wav";
        const stem = sanitizeFileSegment(basename(vc.audioPath, ext));
        let fileName = `${stem}${ext}`;
        let suffix = 1;
        while (usedVoiceNames.has(fileName)) {
          fileName = `${stem}_${suffix++}${ext}`;
        }
        usedVoiceNames.add(fileName);
        linkOrCopyFile(vc.audioPath, join(voiceDir, fileName));

        voiceTracks.push({
          id: `vo-${idx}`,
          src: `assets/voice/${fileName}`,
          startSec: absStart,
          durationSec: dur,
          volume: 1,
        });
      }
    }

    // Lane 5+: Discrete SFX Clips -> assets/sfx/<filename> (greedy non-overlapping allocator)
    let maxSfxLane = 4;
    if (media.sfxCues && media.sfxCues.length > 0) {
      const allocated = allocateDiscreteSfxTracks(
        media.sfxCues,
        timeline.totalDurationSec,
        join(projectDir, "assets", "sfx"),
      );
      sfxTracks = allocated.sfxTracks;
      maxSfxLane = allocated.maxSfxLane;
    }

    // Music Lane (maxSfxLane + 1): Optional BGM Bed -> assets/music/<filename>
    if (media.bgmPath && existsSync(media.bgmPath)) {
      const musicDir = join(projectDir, "assets", "music");
      mkdirSync(musicDir, { recursive: true });
      const ext = extname(media.bgmPath) || ".wav";
      const stem = sanitizeFileSegment(basename(media.bgmPath, ext));
      const fileName = `${stem}${ext}`;
      linkOrCopyFile(media.bgmPath, join(musicDir, fileName));

      const rawBgmDur =
        media.bgmDurationSec > 0 ? media.bgmDurationSec : timeline.totalDurationSec;
      const bgmDur = round3(Math.min(rawBgmDur, timeline.totalDurationSec));
      if (bgmDur >= 0.05) {
        const bgmBaseVolume = clamp(blueprint.bgmBaseVolume ?? 0.22, 0.02, 1);
        bgmTrack = {
          id: "bgm-bed",
          src: `assets/music/${fileName}`,
          startSec: 0,
          durationSec: bgmDur,
          baseVolume: bgmBaseVolume,
          trackIndex: Math.max(4, maxSfxLane) + 1,
        };
      }
    }
  }

  // 4. Hardlink/copy graphic badges and brand assets (fonts & logo).
  const badgeSrcById: Record<string, string> = {};
  for (const [badgeId, badgePath] of Object.entries(media.badgeAssetPaths)) {
    if (!badgePath || !existsSync(badgePath)) continue;
    const ext = extname(badgePath) || ".png";
    const fileName = `${sanitizeFileSegment(badgeId)}_${sanitizeFileSegment(basename(badgePath, ext))}${ext}`;
    linkOrCopyFile(badgePath, join(badgesDir, fileName));
    badgeSrcById[badgeId] = `assets/badges/${fileName}`;
  }

  const brandFonts: CompiledBrandFontRef[] = [];
  let brandLogoSrc: string | null = null;
  let outroBrandLogoSrc: string | null = null;
  if (brandKit) {
    if (brandKit.fonts.length > 0) {
      const brandFontsDir = join(projectDir, "assets", "brand", "fonts");
      let createdBrandFontsDir = false;
      const usedBrandFontNames = new Set<string>();
      for (const fontAsset of brandKit.fonts) {
        if (!fontAsset.sourcePath || !existsSync(fontAsset.sourcePath)) continue;
        if (!createdBrandFontsDir) {
          mkdirSync(brandFontsDir, { recursive: true });
          createdBrandFontsDir = true;
        }
        const ext = extname(fontAsset.sourcePath) || ".woff2";
        const stem = sanitizeFileSegment(basename(fontAsset.sourcePath, ext));
        let fileName = `${stem}${ext}`;
        let suffix = 1;
        while (usedBrandFontNames.has(fileName)) {
          fileName = `${stem}_${suffix++}${ext}`;
        }
        usedBrandFontNames.add(fileName);
        linkOrCopyFile(fontAsset.sourcePath, join(brandFontsDir, fileName));
        brandFonts.push({
          family: fontAsset.family,
          weight: fontAsset.weight,
          style: fontAsset.style,
          src: `assets/brand/fonts/${fileName}`,
          format: fontAsset.format,
        });
      }
    }

    if (brandKit.logoAssetPath && existsSync(brandKit.logoAssetPath)) {
      const brandDir = join(projectDir, "assets", "brand");
      mkdirSync(brandDir, { recursive: true });
      const ext = extname(brandKit.logoAssetPath) || ".svg";
      const stem = sanitizeFileSegment(basename(brandKit.logoAssetPath, ext));
      const fileName = `${stem}${ext}`;
      linkOrCopyFile(brandKit.logoAssetPath, join(brandDir, fileName));
      brandLogoSrc = `assets/brand/${fileName}`;
      if (!brandKit.inlineLogoSvg) {
        const outroAlias = `${stem}_outro${ext}`;
        linkOrCopyFile(brandKit.logoAssetPath, join(brandDir, outroAlias));
        outroBrandLogoSrc = `assets/brand/${outroAlias}`;
      }
    }
  }

  const assetRefs: CompiledMediaAssetRefs = {
    primaryClipSrcByScene,
    facecamAliasSrcByScene,
    backdropAliasSrcByScene,
    useLegacyMasterAudio,
    masterAudioSrc,
    fallbackBgmSrc,
    voiceTracks,
    sfxTracks,
    bgmTrack,
    badgeSrcById,
    brandFonts,
    brandLogoSrc,
    outroBrandLogoSrc,
  };

  // 5. Build and emit index.html and hyperframes.json.
  const built = buildCompositionDocument({
    format,
    width,
    height,
    blueprint,
    timeline,
    captionPages: burnCaptions ? captionPages : [],
    assets: assetRefs,
    visualTweaks,
    brandKit,
    burnCaptions,
  });

  const indexHtmlPath = join(projectDir, "index.html");
  const hyperframesJsonPath = join(projectDir, "hyperframes.json");
  writeFileSync(indexHtmlPath, built.html, "utf-8");
  writeFileSync(hyperframesJsonPath, built.hyperframesJson, "utf-8");

  if (config.hyperframesMode === "heygen" && config.hyperframesCreditLimit) {
    writeProjectCreditLimit(projectDir, config.hyperframesCreditLimit);
  }

  return {
    format,
    projectDir,
    indexHtmlPath,
    hyperframesJsonPath,
    width,
    height,
    fps: blueprint.fps,
    totalDurationSec: timeline.totalDurationSec,
    solvedScenes: timeline.scenes,
    captionPages,
  };
}

/**
 * Compiles editorial markdown deliverables (`BRIEF.md`, `STORYBOARD.md`, `SCRIPT.md`, `edl.json`)
 * and two fully self-contained open-source HyperFrames projects (`projects/9x16/` and `projects/16x9/`).
 */
export async function compileDualHyperFramesProjects(
  input: CompileDualProjectsInput,
): Promise<DualCompiledProjects> {
  const { blueprint, bundle, media, runDir, config, visualTweaks, brandKit } = input;
  mkdirSync(runDir, { recursive: true });

  const timeline = solveTimeline(blueprint, bundle);

  const captionWords =
    media.allWordsTimeline.length > 0
      ? media.allWordsTimeline
      : buildFallbackTranscriptWords(timeline);

  const captionMaxDurationSec =
    timeline.outroDurationSec > 0 && timeline.outroStartSec > 1.5
      ? round3(timeline.outroStartSec - 0.05)
      : timeline.totalDurationSec;

  const captionPages9x16 = createTikTokStyleCaptions(captionWords, {
    maxWordsPerPage: 3,
    maxCharsPerPage: 20,
    minStartSec: 0.15,
    maxDurationSec: captionMaxDurationSec,
  });
  const captionPages16x9 = createTikTokStyleCaptions(captionWords, {
    maxWordsPerPage: 4,
    maxCharsPerPage: 26,
    minStartSec: 0.15,
    maxDurationSec: captionMaxDurationSec,
  });

  // Write editorial artifacts at runDir root.
  const briefPath = join(runDir, "BRIEF.md");
  const storyboardPath = join(runDir, "STORYBOARD.md");
  const scriptPath = join(runDir, "SCRIPT.md");
  const edlPath = join(runDir, "edl.json");

  writeFileSync(
    briefPath,
    blueprint.briefMarkdown.trim()
      ? `${blueprint.briefMarkdown.trim()}\n`
      : `# ${blueprint.title}\n\n${blueprint.narrativeGoal}\n`,
    "utf-8",
  );
  writeFileSync(
    storyboardPath,
    blueprint.storyboardMarkdown.trim()
      ? `${blueprint.storyboardMarkdown.trim()}\n`
      : `# Storyboard — ${blueprint.title}\n`,
    "utf-8",
  );
  writeFileSync(
    scriptPath,
    blueprint.scriptMarkdown.trim()
      ? `${blueprint.scriptMarkdown.trim()}\n`
      : `# Script — ${blueprint.title}\n`,
    "utf-8",
  );
  writeFileSync(
    edlPath,
    `${JSON.stringify(
      {
        schemaVersion: blueprint.schemaVersion,
        title: blueprint.title,
        directorModel: blueprint.directorModel,
        fps: blueprint.fps,
        totalDurationSec: timeline.totalDurationSec,
        outroStartSec: timeline.outroStartSec,
        outroDurationSec: timeline.outroDurationSec,
        scenes: timeline.scenes,
        captionPages9x16,
        captionPages16x9,
      },
      null,
      2,
    )}\n`,
    "utf-8",
  );

  // Compile both self-contained HyperFrames projects.
  const verticalDir = join(runDir, "projects", "9x16");
  const landscapeDir = join(runDir, "projects", "16x9");

  const burn9x16 = config.burnCaptions9x16 ?? brandKit?.captions?.burnIn9x16 ?? true;
  const burn16x9 = config.burnCaptions16x9 ?? brandKit?.captions?.burnIn16x9 ?? false;

  const vertical = stageSingleFormatProject({
    format: "9x16",
    width: 1080,
    height: 1920,
    projectDir: verticalDir,
    blueprint,
    timeline,
    captionPages: captionPages9x16,
    burnCaptions: burn9x16,
    media,
    config,
    visualTweaks: visualTweaks?.["9x16"],
    brandKit,
  });

  const landscape = stageSingleFormatProject({
    format: "16x9",
    width: 1920,
    height: 1080,
    projectDir: landscapeDir,
    blueprint,
    timeline,
    captionPages: captionPages16x9,
    burnCaptions: burn16x9,
    media,
    config,
    visualTweaks: visualTweaks?.["16x9"],
    brandKit,
  });

  return {
    runDir,
    briefPath,
    storyboardPath,
    scriptPath,
    edlPath,
    vertical,
    landscape,
  };
}
