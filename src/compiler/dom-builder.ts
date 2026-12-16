import type {
  AspectFormat,
  CaptionPage,
  EditBlueprint,
  HeroOverlaySpec,
  SolvedTimelineScene,
} from "../types/core.js";
import {
  computeVerticalFrameLayout,
  fitCaptionFontSize,
  fitHeadlineFontSize,
  getOverlaySlotBox,
  getSafeZoneBounds,
  type FrameLayoutSpec,
  type SolvedTimelineResult,
} from "../remotion-bridge/index.js";
import { sanitizeHeroOverlay } from "./overlay-sanitizer.js";
import {
  buildHyperShaderInitScript,
  resolveShaderTransitionConfig,
  type HyperShaderTransitionEntry,
} from "./shaders.js";

export interface FormatVisualTweaks {
  captionScaleMultiplier?: number;
  captionBottomOffsetDeltaPx?: number;
  overlayScrimOpacity?: number;
}

export interface CompiledVoiceTrackRef {
  id: string;
  src: string;
  startSec: number;
  durationSec: number;
  volume?: number;
}

export interface CompiledSfxTrackRef {
  id: string;
  src: string;
  startSec: number;
  durationSec: number;
  volume: number;
  trackIndex: number;
}

export interface CompiledBgmTrackRef {
  id: string;
  src: string;
  startSec: number;
  durationSec: number;
  baseVolume: number;
  trackIndex: number;
}

export interface CompiledMediaAssetRefs {
  /** Map from sceneIndex -> relative asset path (e.g. `assets/clips/clip_01.mp4`). */
  primaryClipSrcByScene: Record<number, string>;
  /** Optional zero-byte hardlink alias for secondary facecam video in `facecam_split`. */
  facecamAliasSrcByScene: Record<number, string>;
  /** Optional zero-byte hardlink alias for blurred backdrop video in `cinema_hud_card`. */
  backdropAliasSrcByScene: Record<number, string>;
  /** True when using legacy monolithic `master_audio.wav` instead of discrete Studio lanes. */
  useLegacyMasterAudio?: boolean;
  /** Relative path to legacy master mixed audio (`assets/master_audio.wav`), or null if none. */
  masterAudioSrc: string | null;
  /** Fallback BGM relative path when no master audio mix exists. */
  fallbackBgmSrc: string | null;
  /** Discrete Studio-editable voiceover clips (Lane 4). */
  voiceTracks?: CompiledVoiceTrackRef[];
  /** Discrete Studio-editable SFX clips (Lane 5+ greedy non-overlapping allocation). */
  sfxTracks?: CompiledSfxTrackRef[];
  /** Optional discrete BGM bed (Music Lane = maxSfxLane + 1). */
  bgmTrack?: CompiledBgmTrackRef | null;
  /** Map from badgeAssetId -> relative path (`assets/badges/<file>`). */
  badgeSrcById: Record<string, string>;
}

export interface BuildCompositionHtmlInput {
  format: AspectFormat;
  width: number;
  height: number;
  blueprint: EditBlueprint;
  timeline: SolvedTimelineResult;
  captionPages: CaptionPage[];
  assets: CompiledMediaAssetRefs;
  visualTweaks?: FormatVisualTweaks;
}

export interface BuiltCompositionDocument {
  html: string;
  hyperframesJson: string;
  layoutsByScene: FrameLayoutSpec[];
  sanitizerWarnings: string[];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function serializeDoubleQuotedJsonAttr(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function serializeSingleQuotedJsonAttr(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/&/g, "&amp;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

interface TimeWindow {
  startSec: number;
  endSec: number;
}

interface VolumeAutomationPoint {
  t: number;
  v: number;
}

/**
 * Builds a HyperFrames `data-automation` volume ducking envelope in clip-local time `[0, clipDurationSec]`.
 * Starts at `t = 0` with `baseVolume`, dips smoothly (`rampSec = 0.15s`) to `duckVolume` across
 * each overlapping voiceover window, and returns smoothly afterward.
 */
export function buildVolumeDuckingAutomation(params: {
  clipStartSec: number;
  clipDurationSec: number;
  baseVolume: number;
  duckVolume: number;
  voiceWindows: ReadonlyArray<TimeWindow>;
  rampSec?: number;
}): { version: 1; lanes: Array<{ target: "volume"; points: VolumeAutomationPoint[] }> } | null {
  const { clipStartSec, clipDurationSec } = params;
  if (clipDurationSec <= 0.05) return null;

  const baseVol = round3(clamp(params.baseVolume, 0, 1));
  const duckVol = round3(clamp(params.duckVolume, 0, baseVol));
  const ramp = clamp(params.rampSec ?? 0.15, 0.02, 0.5);
  const clipEndSec = clipStartSec + clipDurationSec;

  // Clip voiceover windows to this clip's timeline range and convert to clip-local seconds.
  const localWindows: TimeWindow[] = [];
  for (const win of params.voiceWindows) {
    const overlapStart = Math.max(clipStartSec, win.startSec);
    const overlapEnd = Math.min(clipEndSec, win.endSec);
    if (overlapEnd - overlapStart < 0.02) continue;
    localWindows.push({
      startSec: clamp(overlapStart - clipStartSec, 0, clipDurationSec),
      endSec: clamp(overlapEnd - clipStartSec, 0, clipDurationSec),
    });
  }

  if (localWindows.length === 0) return null;

  localWindows.sort((a, b) => a.startSec - b.startSec);
  const merged: TimeWindow[] = [];
  for (const win of localWindows) {
    const prev = merged[merged.length - 1];
    if (prev && win.startSec <= prev.endSec + ramp * 2) {
      prev.endSec = Math.max(prev.endSec, win.endSec);
    } else {
      merged.push({ ...win });
    }
  }

  const rawPoints: VolumeAutomationPoint[] = [{ t: 0, v: baseVol }];
  const pushPoint = (t: number, v: number): void => {
    const clampedT = round3(clamp(t, 0, clipDurationSec));
    const clampedV = round3(clamp(v, 0, 1));
    const last = rawPoints[rawPoints.length - 1];
    if (last && Math.abs(last.t - clampedT) < 0.001) {
      if (clampedT === 0 && rawPoints.length === 1) {
        // Preserve explicit t=0 baseVol point; nudge dip slightly forward if needed
        if (clampedV !== last.v && clipDurationSec > 0.02) {
          rawPoints.push({ t: round3(Math.min(clipDurationSec, 0.01)), v: clampedV });
        }
        return;
      }
      last.v = clampedV;
      return;
    }
    if (last && clampedT < last.t) return;
    rawPoints.push({ t: clampedT, v: clampedV });
  };

  for (const win of merged) {
    const preRamp = win.startSec - ramp;
    if (preRamp > 0.005) {
      pushPoint(preRamp, baseVol);
      pushPoint(win.startSec, duckVol);
    } else if (win.startSec > 0.005) {
      pushPoint(win.startSec, duckVol);
    } else {
      const dipAt = Math.min(ramp, Math.max(0.01, win.endSec * 0.5));
      pushPoint(dipAt, duckVol);
    }

    pushPoint(win.endSec, duckVol);

    const postRamp = win.endSec + ramp;
    if (win.endSec < clipDurationSec - 0.005) {
      pushPoint(Math.min(clipDurationSec, postRamp), baseVol);
    }
  }

  return {
    version: 1,
    lanes: [
      {
        target: "volume",
        points: rawPoints.slice(0, 512),
      },
    ],
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round3(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

function safeHex(hex: string | undefined, fallback: string): string {
  if (!hex) return fallback;
  const trimmed = hex.trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ? trimmed : fallback;
}

function wordCount(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function fontFamilyCss(name: "Anton" | "Space Grotesk" | "Inter"): string {
  if (name === "Anton") return '"Anton", "Space Grotesk", "Inter", sans-serif';
  if (name === "Space Grotesk") return '"Space Grotesk", "Inter", sans-serif';
  return '"Inter", sans-serif';
}

function buildFontFaceCss(): string {
  return [
    `@font-face { font-family: "Anton"; font-style: normal; font-weight: 400; font-display: block; src: url("assets/vendor/fonts/anton-latin-400-normal.woff2") format("woff2"); }`,
    `@font-face { font-family: "Space Grotesk"; font-style: normal; font-weight: 500; font-display: block; src: url("assets/vendor/fonts/space-grotesk-latin-500-normal.woff2") format("woff2"); }`,
    `@font-face { font-family: "Space Grotesk"; font-style: normal; font-weight: 700; font-display: block; src: url("assets/vendor/fonts/space-grotesk-latin-700-normal.woff2") format("woff2"); }`,
    `@font-face { font-family: "Inter"; font-style: normal; font-weight: 400; font-display: block; src: url("assets/vendor/fonts/inter-latin-400-normal.woff2") format("woff2"); }`,
    `@font-face { font-family: "Inter"; font-style: normal; font-weight: 700; font-display: block; src: url("assets/vendor/fonts/inter-latin-700-normal.woff2") format("woff2"); }`,
    `@font-face { font-family: "Inter"; font-style: normal; font-weight: 900; font-display: block; src: url("assets/vendor/fonts/inter-latin-900-normal.woff2") format("woff2"); }`,
  ].join("\n    ");
}

function buildSceneVideoMarkup(
  solved: SolvedTimelineScene,
  layout: FrameLayoutSpec,
  assets: CompiledMediaAssetRefs,
  useLegacyMasterAudio: boolean,
  voiceWindows: ReadonlyArray<TimeWindow>,
  primaryTrackIndex: number,
): string {
  const i = solved.sceneIndex;
  const primarySrc = assets.primaryClipSrcByScene[i];
  if (!primarySrc) {
    throw new Error(`Missing compiled primary clip asset for scene index ${i}`);
  }
  const rate = clamp(solved.scene.playbackRate || 1, 0.5, 2.5);
  const start = round3(solved.timelineStartSec);
  const dur = round3(solved.elementDurationSec);
  const mediaStart = round3(solved.mediaStartSec);
  const clipHasAudio = solved.clip.audio_tracks.length > 0;

  // HyperFrames rule: timed <video> MUST declare either `muted` or `data-has-audio="true"` (never both, never neither).
  // Mixing rule: a `volume` automation lane multiplies `data-volume`, so write the level in ONLY ONE of them.
  let audioAttr = "muted";
  if (clipHasAudio && !useLegacyMasterAudio) {
    const baseVol = round3(clamp(solved.scene.gameplayVolume ?? 1, 0, 1));
    const duckVol = round3(Math.min(0.28, baseVol * 0.35));
    const automation = buildVolumeDuckingAutomation({
      clipStartSec: start,
      clipDurationSec: dur,
      baseVolume: baseVol,
      duckVolume: duckVol,
      voiceWindows,
      rampSec: 0.15,
    });
    if (automation) {
      audioAttr = `data-has-audio="true" data-fade-in="0.06" data-fade-out="0.06" data-automation="${serializeDoubleQuotedJsonAttr(automation)}"`;
    } else {
      audioAttr = `data-has-audio="true" data-volume="${baseVol}" data-fade-in="0.06" data-fade-out="0.06"`;
    }
  }

  if (layout.mode === "facecam_split" && layout.facecamVideo) {
    const camSrc = assets.facecamAliasSrcByScene[i] ?? primarySrc;
    const camBox = layout.facecamVideo.box;
    const gameBox = layout.primaryVideo.box;
    const zoom = layout.facecamVideo.zoomScale;
    const camW = Math.round(camBox.width * zoom);
    const camH = Math.round(camBox.height * zoom);
    const camOffsetX = Math.round((camBox.width - camW) / 2);
    const camOffsetY = Math.round((camBox.height - camH) / 2);

    return [
      `      <div id="scene-motion-${i}" class="scene-motion-wrap" data-layout-allow-overflow>`,
      `        <div class="split-facecam-slot" data-layout-allow-overflow style="left:${camBox.left}px;top:${camBox.top}px;width:${camBox.width}px;height:${camBox.height}px;">`,
      `          <video id="vid-cam-${i}" class="clip video-cover" src="${escapeHtml(camSrc)}" data-start="${start}" data-duration="${dur}" data-media-start="${mediaStart}" data-playback-rate="${rate}" data-track-index="0" playsinline muted style="left:${camOffsetX}px;top:${camOffsetY}px;width:${camW}px;height:${camH}px;object-position:${layout.facecamVideo.objectPositionCss};"></video>`,
      `        </div>`,
      `        <div class="split-divider" data-layout-ignore style="top:${layout.facecamVideo.dividerTopPx - 2}px;"></div>`,
      `        <div class="split-gameplay-slot" data-layout-allow-overflow style="left:${gameBox.left}px;top:${gameBox.top}px;width:${gameBox.width}px;height:${gameBox.height}px;">`,
      `          <video id="vid-scene-${i}" class="clip video-cover" src="${escapeHtml(primarySrc)}" data-start="${start}" data-duration="${dur}" data-media-start="${mediaStart}" data-playback-rate="${rate}" data-track-index="${primaryTrackIndex}" playsinline ${audioAttr} style="left:0;top:0;width:${gameBox.width}px;height:${gameBox.height}px;object-position:${layout.primaryVideo.objectPositionCss};"></video>`,
      `        </div>`,
      `      </div>`,
    ].join("\n");
  }

  if (layout.mode === "cinema_hud_card" && layout.blurredBackdrop) {
    const bgSrc = assets.backdropAliasSrcByScene[i] ?? primarySrc;
    const card = layout.primaryVideo.box;
    const bgW = Math.round(layout.safeZone.canvasWidth * layout.blurredBackdrop.scale);
    const bgH = Math.round(layout.safeZone.canvasHeight * layout.blurredBackdrop.scale);
    const bgLeft = Math.round((layout.safeZone.canvasWidth - bgW) / 2);
    const bgTop = Math.round((layout.safeZone.canvasHeight - bgH) / 2);

    return [
      `      <div id="scene-motion-${i}" class="scene-motion-wrap" data-layout-allow-overflow>`,
      `        <div class="cinema-backdrop-slot" data-layout-allow-overflow data-layout-ignore>`,
      `          <video id="vid-bg-${i}" class="clip video-blur-bg" src="${escapeHtml(bgSrc)}" data-start="${start}" data-duration="${dur}" data-media-start="${mediaStart}" data-playback-rate="${rate}" data-track-index="0" playsinline muted data-layout-allow-overflow data-layout-ignore style="left:${bgLeft}px;top:${bgTop}px;width:${bgW}px;height:${bgH}px;object-position:${layout.blurredBackdrop.objectPositionCss};"></video>`,
      `        </div>`,
      `        <div class="cinema-hud-card" style="left:${card.left}px;top:${card.top}px;width:${card.width}px;height:${card.height}px;border-radius:${card.borderRadiusPx}px;">`,
      `          <video id="vid-scene-${i}" class="clip video-contain" src="${escapeHtml(primarySrc)}" data-start="${start}" data-duration="${dur}" data-media-start="${mediaStart}" data-playback-rate="${rate}" data-track-index="${primaryTrackIndex}" playsinline ${audioAttr} style="left:0;top:0;width:${card.width}px;height:${card.height}px;"></video>`,
      `        </div>`,
      `      </div>`,
    ].join("\n");
  }

  // `focal_crop` (9:16) or `landscape_full` (16:9)
  const box = layout.primaryVideo.box;
  return [
    `      <div id="scene-motion-${i}" class="scene-motion-wrap" data-layout-allow-overflow>`,
    `        <video id="vid-scene-${i}" class="clip video-cover" src="${escapeHtml(primarySrc)}" data-start="${start}" data-duration="${dur}" data-media-start="${mediaStart}" data-playback-rate="${rate}" data-track-index="${primaryTrackIndex}" playsinline ${audioAttr} style="left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;object-position:${layout.primaryVideo.objectPositionCss};"></video>`,
    `      </div>`,
  ].join("\n");
}

interface ResolvedOverlayRenderItem {
  overlayIndex: number;
  domId: string;
  animId: string;
  overlay: HeroOverlaySpec;
  startSec: number;
  endSec: number;
  slotLeft: number;
  slotTop: number;
  slotMaxWidth: number;
  headlineFontPx: number;
  subtextFontPx: number;
  eyebrowFontPx: number;
  badgeSrc: string | null;
  sanitizedHtml: string;
  sanitizedCss: string;
}

function resolveHeroOverlays(
  blueprint: EditBlueprint,
  timeline: SolvedTimelineResult,
  width: number,
  height: number,
  assets: CompiledMediaAssetRefs,
): { items: ResolvedOverlayRenderItem[]; warnings: string[] } {
  const safeZone = getSafeZoneBounds(width, height);
  const warnings: string[] = [];
  const items: ResolvedOverlayRenderItem[] = [];
  const isVertical = safeZone.format === "9x16";

  blueprint.heroOverlays.forEach((overlay, idx) => {
    const solved = timeline.scenes[overlay.sceneIndex];
    if (!solved) return;

    const slot = getOverlaySlotBox(overlay.position, safeZone);
    const domId = `hero-overlay-${idx}`;
    const animId = `hero-overlay-anim-${idx}`;

    const words =
      wordCount(overlay.headline) +
      wordCount(overlay.subtext ?? "") +
      wordCount(overlay.eyebrow ?? "");
    // HyperFrames readability craft floor: hold >= 0.5s + 0.3s/word.
    const minReadSec = 0.5 + words * 0.3;
    const rawStart = solved.timelineStartSec + Math.max(0.15, overlay.startInSceneSec);
    const maxEnd = Math.min(timeline.totalDurationSec - 0.1, solved.timelineEndSec - 0.08);
    if (maxEnd <= rawStart + 0.45) return;

    const desiredDur = Math.max(overlay.durationSec, minReadSec);
    const endSec = round3(Math.min(maxEnd, rawStart + desiredDur));
    const startSec = round3(Math.max(0.15, Math.min(rawStart, endSec - 0.55)));

    const innerTextWidth = Math.max(240, slot.maxWidth - 64);
    const headlineBase = isVertical ? 58 : 74;
    const headlineFontPx = fitHeadlineFontSize(overlay.headline, innerTextWidth, headlineBase, 36);
    const subtextFontPx = isVertical ? 32 : 34;
    const eyebrowFontPx = 32;

    const sanitized = sanitizeHeroOverlay(overlay, `#${domId} .overlay-custom-slot`);
    for (const reason of sanitized.strippedReasons) {
      warnings.push(`[overlay ${overlay.id}] ${reason}`);
    }

    const badgeSrc =
      overlay.badgeAssetId && assets.badgeSrcById[overlay.badgeAssetId]
        ? assets.badgeSrcById[overlay.badgeAssetId]!
        : null;

    items.push({
      overlayIndex: idx,
      domId,
      animId,
      overlay,
      startSec,
      endSec,
      slotLeft: slot.left,
      slotTop: slot.top,
      slotMaxWidth: slot.maxWidth,
      headlineFontPx,
      subtextFontPx,
      eyebrowFontPx,
      badgeSrc,
      sanitizedHtml: sanitized.customHtml,
      sanitizedCss: sanitized.customCss,
    });
  });

  return { items, warnings };
}

function buildSceneMotionScript(
  solved: SolvedTimelineScene,
  layout: FrameLayoutSpec,
): string[] {
  const target = `#scene-motion-${solved.sceneIndex}`;
  const start = round3(solved.timelineStartSec);
  const end = round3(solved.timelineEndSec);
  const dur = Math.max(0.25, round3(end - start));
  const peak = clamp(solved.masterPeakSec, start + 0.18, end - 0.24);
  const punch = layout.peakPunchZoom;

  // Strictly sequential, non-overlapping scale tweens so `overlapping_gsap_tweens` never triggers.
  if (punch > 1.015 && dur >= 0.9) {
    const preEnd = round3(Math.max(start + 0.1, peak - 0.14));
    const punchInDur = round3(Math.max(0.08, peak - preEnd));
    const punchOutEnd = round3(Math.min(end - 0.05, peak + 0.24));
    const punchOutDur = round3(Math.max(0.08, punchOutEnd - peak));
    const tailDur = round3(Math.max(0.05, end - punchOutEnd));
    const preDur = round3(Math.max(0.05, preEnd - start));

    return [
      `  tl.fromTo(${JSON.stringify(target)}, { scale: 1 }, { scale: 1.018, duration: ${preDur}, ease: "none" }, ${start});`,
      `  tl.to(${JSON.stringify(target)}, { scale: ${round3(punch)}, duration: ${punchInDur}, ease: "power2.out" }, ${preEnd});`,
      `  tl.to(${JSON.stringify(target)}, { scale: 1.022, duration: ${punchOutDur}, ease: "power2.inOut" }, ${round3(peak)});`,
      `  tl.to(${JSON.stringify(target)}, { scale: 1.035, duration: ${tailDur}, ease: "none" }, ${punchOutEnd});`,
    ];
  }

  return [
    `  tl.fromTo(${JSON.stringify(target)}, { scale: 1 }, { scale: 1.035, duration: ${dur}, ease: "none" }, ${start});`,
  ];
}

function buildOverlayMotionScript(item: ResolvedOverlayRenderItem): string[] {
  const target = `#${item.animId}`;
  const start = item.startSec;
  const end = item.endSec;
  const span = Math.max(0.4, end - start);
  const enterDur = round3(Math.min(0.22, span * 0.25));
  const exitDur = round3(Math.min(0.16, span * 0.2));
  const exitStart = round3(Math.max(start + enterDur + 0.05, end - exitDur));

  const lines: string[] = [];
  switch (item.overlay.entranceAnimation) {
    case "slam":
      lines.push(
        `  tl.fromTo(${JSON.stringify(target)}, { opacity: 0, visibility: "visible", scale: 1.18, y: -12 }, { opacity: 1, visibility: "visible", scale: 1, y: 0, duration: ${enterDur}, ease: "power4.out" }, ${start});`,
      );
      break;
    case "scale_pop":
      lines.push(
        `  tl.fromTo(${JSON.stringify(target)}, { opacity: 0, visibility: "visible", scale: 0.86 }, { opacity: 1, visibility: "visible", scale: 1, duration: ${enterDur}, ease: "back.out(1.4)" }, ${start});`,
      );
      break;
    case "glitch_in":
      lines.push(
        `  tl.fromTo(${JSON.stringify(target)}, { opacity: 0, visibility: "visible", x: -18 }, { opacity: 1, visibility: "visible", x: 0, duration: ${enterDur}, ease: "power3.out" }, ${start});`,
      );
      break;
    case "slide_up":
    default:
      lines.push(
        `  tl.fromTo(${JSON.stringify(target)}, { opacity: 0, visibility: "visible", y: 24 }, { opacity: 1, visibility: "visible", y: 0, duration: ${enterDur}, ease: "power3.out" }, ${start});`,
      );
      break;
  }

  lines.push(
    `  tl.to(${JSON.stringify(target)}, { opacity: 0, duration: ${exitDur}, ease: "power2.in" }, ${exitStart});`,
  );
  lines.push(
    `  tl.set(${JSON.stringify(target)}, { opacity: 0, visibility: "hidden" }, ${end});`,
  );
  return lines;
}

/**
 * Compiles one complete self-contained HyperFrames composition (`index.html` + `hyperframes.json`)
 * for either `9x16` (`1080x1920`) or `16x9` (`1920x1080`).
 */
export function buildCompositionDocument(
  input: BuildCompositionHtmlInput,
): BuiltCompositionDocument {
  const { format, width, height, blueprint, timeline, captionPages, assets, visualTweaks } = input;
  const theme = blueprint.theme;
  const groundHex = safeHex(theme.groundHex, "#0B0E14");
  const surfaceHex = safeHex(theme.surfaceHex, "#141925");
  const inkHex = safeHex(theme.inkHex, "#F8FAFC");
  const accentHex = safeHex(theme.accentHex, "#FF4D2D");
  const accentBrightHex = safeHex(theme.accentBrightHex, "#FFD166");
  const scrimOpacity = clamp(visualTweaks?.overlayScrimOpacity ?? 0.78, 0.72, 0.94);
  const vignetteOpacity = clamp(theme.vignetteOpacity ?? 0.22, 0, 0.42);
  const safeZone = getSafeZoneBounds(width, height);
  const isVertical = format === "9x16";

  const layoutsByScene = timeline.scenes.map((solved) =>
    computeVerticalFrameLayout(solved.scene, solved.clip, width, height),
  );

  const voiceTracks = assets.voiceTracks ?? [];
  const sfxTracks = assets.sfxTracks ?? [];
  const bgmTrack = assets.bgmTrack ?? null;
  const useLegacyMasterAudio =
    assets.useLegacyMasterAudio ??
    (Boolean(assets.masterAudioSrc) && voiceTracks.length === 0 && sfxTracks.length === 0);

  const voiceWindows: TimeWindow[] = voiceTracks.map((v) => ({
    startSec: v.startSec,
    endSec: v.startSec + v.durationSec,
  }));

  const hasOutro = timeline.outroDurationSec > 0;
  const totalDuration = Math.max(0.5, round3(timeline.totalDurationSec));

  // Editable HyperFrames Studio variables declared on <html>.
  const compositionVariables: Array<{
    id: string;
    type: "color" | "string";
    label: string;
    default: string;
  }> = [
    { id: "accentColor", type: "color", label: "Accent Color", default: accentHex },
    { id: "outroHeadline", type: "string", label: "Outro Headline", default: blueprint.outroCta.headline },
    { id: "outroSubtext", type: "string", label: "Outro Subtext", default: blueprint.outroCta.subtext },
    ...blueprint.heroOverlays.map((ov, idx) => ({
      id: `overlay_${idx}_headline`,
      type: "string" as const,
      label: `Overlay ${idx + 1} Headline`,
      default: ov.headline,
    })),
  ];

  // Build scene DOM list and matching HyperShader transition entries.
  // For audible video clips that overlap across a shader crossfade, alternate between
  // Lane 1 and Lane 0 (A/B roll crossfade per HyperFrames mixing.md) so `duplicate_audio_track` never triggers.
  const sceneIds: string[] = [];
  const transitions: HyperShaderTransitionEntry[] = [];
  const sceneHtmlBlocks: string[] = [];
  const audibleVideoLaneWindows = new Map<number, TimeWindow[]>();

  for (let i = 0; i < timeline.scenes.length; i++) {
    const solved = timeline.scenes[i]!;
    const layout = layoutsByScene[i]!;
    const sceneDomId = `scene-${i}`;
    sceneIds.push(sceneDomId);

    let primaryTrackIndex = 1;
    const isAudible = solved.clip.audio_tracks.length > 0 && !useLegacyMasterAudio;
    if (isAudible) {
      const sStart = round3(solved.timelineStartSec);
      const sEnd = round3(solved.timelineStartSec + solved.elementDurationSec);
      const lane1Windows = audibleVideoLaneWindows.get(1) ?? [];
      const overlapsLane1 = lane1Windows.some(
        (w) => w.endSec > sStart + 1e-6 && w.startSec < sEnd - 1e-6,
      );
      if (overlapsLane1) {
        primaryTrackIndex = 0;
      }
      const targetList = audibleVideoLaneWindows.get(primaryTrackIndex) ?? [];
      targetList.push({ startSec: sStart, endSec: sEnd });
      audibleVideoLaneWindows.set(primaryTrackIndex, targetList);
    }

    sceneHtmlBlocks.push(
      [
        `    <div id="${sceneDomId}" class="scene" style="z-index:${10 + i};">`,
        buildSceneVideoMarkup(
          solved,
          layout,
          assets,
          useLegacyMasterAudio,
          voiceWindows,
          primaryTrackIndex,
        ),
        `    </div>`,
      ].join("\n"),
    );

    if (i < timeline.scenes.length - 1) {
      const tr = solved.transitionOut;
      if (tr) {
        transitions.push(resolveShaderTransitionConfig(tr));
      } else {
        transitions.push({
          time: round3(Math.max(0, solved.timelineEndSec - 0.08)),
          duration: 0.08,
          ease: "power2.inOut",
        });
      }
    }
  }

  // Append Outro CTA scene when outroDurationSec > 0.
  if (hasOutro) {
    sceneIds.push("scene-outro");
    if (timeline.scenes.length > 0) {
      if (timeline.outroTransition) {
        transitions.push(resolveShaderTransitionConfig(timeline.outroTransition));
      } else {
        transitions.push({
          time: round3(Math.max(0, timeline.outroStartSec)),
          duration: 0.3,
          ease: "power2.inOut",
        });
      }
    }

    const outroMaxWidth = isVertical
      ? safeZone.rightLower - safeZone.left
      : Math.min(1280, safeZone.rightUpper - safeZone.left);
    const outroLeft = isVertical
      ? safeZone.left
      : Math.round((width - outroMaxWidth) / 2);
    const outroTop = isVertical ? 480 : 300;
    const outroHeadlinePx = fitHeadlineFontSize(
      blueprint.outroCta.headline,
      outroMaxWidth - 72,
      isVertical ? 64 : 84,
      40,
    );
    const outroSubPx = isVertical ? 34 : 38;

    sceneHtmlBlocks.push(
      [
        `    <div id="scene-outro" class="scene scene-outro" data-track-index="2" data-track-kind="graphics" style="z-index:${10 + timeline.scenes.length};">`,
        `      <div class="outro-backdrop" data-layout-ignore style="background:${groundHex};"></div>`,
        `      <div class="outro-safe-wrap" style="left:${outroLeft}px;top:${outroTop}px;width:${outroMaxWidth}px;">`,
        `        <div id="outro-card-anim" class="outro-card" style="background:rgba(10,12,18,${scrimOpacity});">`,
        `          <div class="outro-accent-rule" data-layout-ignore></div>`,
        `          <h2 class="outro-headline" data-var-text="outroHeadline" style="font-size:${outroHeadlinePx}px;color:${inkHex};">${escapeHtml(blueprint.outroCta.headline)}</h2>`,
        `          <p class="outro-subtext" data-var-text="outroSubtext" style="font-size:${outroSubPx}px;color:${accentBrightHex};">${escapeHtml(blueprint.outroCta.subtext)}</p>`,
        `        </div>`,
        `      </div>`,
        `    </div>`,
      ].join("\n"),
    );
  }

  // Audio elements (no crossorigin, explicit closing tags).
  const audioBlocks: string[] = [];
  if (useLegacyMasterAudio && assets.masterAudioSrc) {
    audioBlocks.push(
      `    <audio id="audio-master" class="clip" src="${escapeHtml(assets.masterAudioSrc)}" data-start="0" data-duration="${totalDuration}" data-track-index="5" data-volume="1"></audio>`,
    );
  } else {
    // Lane 4: Discrete Voiceover Clips
    for (const vo of voiceTracks) {
      const voStart = round3(Math.max(0, vo.startSec));
      const voDur = round3(Math.min(vo.durationSec, totalDuration - voStart));
      if (voDur < 0.05) continue;
      const voVol = round3(clamp(vo.volume ?? 1, 0, 1));
      audioBlocks.push(
        `    <audio id="${escapeHtml(vo.id)}" class="clip" src="${escapeHtml(vo.src)}" data-start="${voStart}" data-duration="${voDur}" data-track-index="4" data-volume="${voVol}"></audio>`,
      );
    }

    // Lane 5+: Discrete SFX Clips (greedy non-overlapping lane allocation)
    for (const sfx of sfxTracks) {
      const sfxStart = round3(Math.max(0, sfx.startSec));
      const sfxDur = round3(Math.min(sfx.durationSec, totalDuration - sfxStart));
      if (sfxDur < 0.05) continue;
      const sfxVol = round3(clamp(sfx.volume, 0, 1));
      const sfxLane = Math.max(5, Math.floor(sfx.trackIndex));
      audioBlocks.push(
        `    <audio id="${escapeHtml(sfx.id)}" class="clip" src="${escapeHtml(sfx.src)}" data-start="${sfxStart}" data-duration="${sfxDur}" data-track-index="${sfxLane}" data-volume="${sfxVol}"></audio>`,
      );
    }

    // Music Lane (maxSfxLane + 1): Optional BGM bed with voiceover ducking automation
    if (bgmTrack) {
      const bgmStart = round3(Math.max(0, bgmTrack.startSec));
      const bgmDur = round3(Math.min(bgmTrack.durationSec, totalDuration - bgmStart));
      if (bgmDur >= 0.05) {
        const bgmBaseVol = round3(clamp(bgmTrack.baseVolume, 0.02, 1));
        const bgmDuckVol = round3(bgmBaseVol * 0.4);
        const bgmAutomation = buildVolumeDuckingAutomation({
          clipStartSec: bgmStart,
          clipDurationSec: bgmDur,
          baseVolume: bgmBaseVol,
          duckVolume: bgmDuckVol,
          voiceWindows,
          rampSec: 0.15,
        });
        const bgmGainAttr = bgmAutomation
          ? `data-automation="${serializeDoubleQuotedJsonAttr(bgmAutomation)}"`
          : `data-volume="${bgmBaseVol}"`;
        audioBlocks.push(
          `    <audio id="${escapeHtml(bgmTrack.id)}" class="clip" src="${escapeHtml(bgmTrack.src)}" data-start="${bgmStart}" data-duration="${bgmDur}" data-track-index="${Math.max(5, Math.floor(bgmTrack.trackIndex))}" data-fade-in="0.3" data-fade-out="1.5" ${bgmGainAttr}></audio>`,
        );
      }
    } else if (assets.fallbackBgmSrc) {
      const bgmVol = round3(clamp(blueprint.bgmBaseVolume ?? 0.25, 0, 1));
      const fallbackLane =
        sfxTracks.reduce((maxLane, s) => Math.max(maxLane, s.trackIndex), 4) + 1;
      audioBlocks.push(
        `    <audio id="bgm-bed" class="clip" src="${escapeHtml(assets.fallbackBgmSrc)}" data-start="0" data-duration="${totalDuration}" data-track-index="${fallbackLane}" data-fade-in="0.3" data-fade-out="1.5" data-volume="${bgmVol}"></audio>`,
      );
    }
  }

  // Hero overlays inside safe zones.
  const { items: overlayItems, warnings: sanitizerWarnings } = resolveHeroOverlays(
    blueprint,
    timeline,
    width,
    height,
    assets,
  );
  const customOverlayCssBlocks = overlayItems
    .map((item) => item.sanitizedCss)
    .filter((css) => css.length > 0);

  const overlayHtmlBlocks = overlayItems.map((item) => {
    const eyebrowHtml = item.overlay.eyebrow
      ? `\n          <div class="hero-eyebrow" style="font-size:${item.eyebrowFontPx}px;color:${accentBrightHex};">${escapeHtml(item.overlay.eyebrow)}</div>`
      : "";
    const subtextHtml = item.overlay.subtext
      ? `\n          <p class="hero-subtext" style="font-size:${item.subtextFontPx}px;color:${inkHex};">${escapeHtml(item.overlay.subtext)}</p>`
      : "";
    const badgeHtml = item.badgeSrc
      ? `\n          <img class="overlay-badge" src="${escapeHtml(item.badgeSrc)}" alt="" />`
      : "";
    const customHtml = item.sanitizedHtml
      ? `\n          <div class="overlay-custom-slot">${item.sanitizedHtml}</div>`
      : "";

    return [
      `      <div id="${item.domId}" class="hero-overlay-slot" style="left:${item.slotLeft}px;top:${item.slotTop}px;max-width:${item.slotMaxWidth}px;">`,
      `        <div id="${item.animId}" class="hero-overlay-anim" style="background:rgba(10,12,18,${scrimOpacity});">${badgeHtml}${eyebrowHtml}`,
      `          <h1 class="hero-headline" data-var-text="overlay_${item.overlayIndex}_headline" style="font-size:${item.headlineFontPx}px;color:${inkHex};">${escapeHtml(item.overlay.headline)}</h1>${subtextHtml}${customHtml}`,
      `        </div>`,
      `      </div>`,
    ].join("\n");
  });

  // Captions layer strictly inside safe zones.
  const bottomDelta = visualTweaks?.captionBottomOffsetDeltaPx ?? 0;
  const captionBottomPx = isVertical
    ? Math.round(clamp(safeZone.captionBottomPx + bottomDelta, 672, 1180))
    : Math.round(clamp(safeZone.captionBottomPx + bottomDelta, 80, 240));
  const captionLeftPx = safeZone.captionLeftPx;
  const captionMaxWidthPx = safeZone.captionMaxWidthPx;
  const emphasisScale = theme.captionStyle === "kinetic_slam" ? 1.06 : 1.04;

  const captionGroupsHtml = captionPages.map((page, idx) => {
    const fontSize = fitCaptionFontSize(page.text, captionMaxWidthPx - 56, {
      basePx: isVertical ? 52 : 64,
      minPx: 36,
      emphasisScale,
      scaleMultiplier: visualTweaks?.captionScaleMultiplier ?? 1,
    });
    const wordSpans = page.tokens
      .map(
        (tok, tIdx) =>
          `<span id="cw-${idx}-${tIdx}" class="caption-word${tok.emphasis ? " is-emphasis" : ""}">${escapeHtml(tok.displayText)}</span>`,
      )
      .join("");
    return `      <div id="${escapeHtml(page.id)}" class="caption-group" style="font-size:${fontSize}px;"><span class="caption-pill" style="background:rgba(10,12,18,${scrimOpacity});">${wordSpans}</span></div>`;
  });

  // Inline TRANSCRIPT array (satisfies HyperFrames `caption_transcript_not_inline`).
  const inlineTranscript = captionPages.flatMap((page) =>
    page.tokens.map((tok) => ({
      id: tok.id,
      text: tok.text,
      start: tok.startSec,
      end: tok.endSec,
    })),
  );

  // Caption animation data payload for the inline deterministic GSAP script.
  const captionAnimData = captionPages.map((page, idx) => ({
    id: page.id,
    start: page.startSec,
    end: page.endSec,
    words: page.tokens.map((tok, tIdx) => ({
      id: `cw-${idx}-${tIdx}`,
      start: tok.startSec,
      end: tok.endSec,
      emphasis: tok.emphasis,
    })),
  }));

  // Build deterministic GSAP timeline script.
  const motionLines: string[] = [
    `  const TOTAL_DURATION = ${totalDuration};`,
    `  const tl = gsap.timeline({ paused: true });`,
    `  tl.to({ p: 0 }, { p: 1, duration: TOTAL_DURATION, ease: "none" }, 0);`,
    `  tl.fromTo("#timeline-progress-fill", { scaleX: 0 }, { scaleX: 1, duration: TOTAL_DURATION, ease: "none" }, 0);`,
  ];

  // Scene subtle motion & peak punch-ins on untimed wrappers.
  for (let i = 0; i < timeline.scenes.length; i++) {
    motionLines.push(...buildSceneMotionScript(timeline.scenes[i]!, layoutsByScene[i]!));
  }

  // Outro animation.
  if (hasOutro) {
    const outroStart = round3(timeline.outroStartSec);
    const enterDur = round3(Math.min(0.32, timeline.outroDurationSec * 0.25));
    const driftStart = round3(outroStart + enterDur + 0.04);
    const driftDur = round3(Math.max(0.2, totalDuration - driftStart));
    motionLines.push(
      `  tl.fromTo("#outro-card-anim", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: ${enterDur}, ease: "power3.out" }, ${outroStart});`,
      `  tl.fromTo("#outro-card-anim", { scale: 1 }, { scale: 1.03, duration: ${driftDur}, ease: "none" }, ${driftStart});`,
    );
  }

  // Hero overlays animations.
  for (const item of overlayItems) {
    motionLines.push(...buildOverlayMotionScript(item));
  }

  // HyperShader initialization (must be after scene setup, before final registration).
  const hyperShaderScript = buildHyperShaderInitScript({
    bgColor: groundHex,
    accentColor: accentHex,
    sceneIds,
    transitions,
    compositionId: "main",
  });

  // Caption GSAP block with mandatory hard kill (`caption_exit_missing_hard_kill`).
  const captionScriptBlock =
    captionPages.length > 0
      ? [
          `  var TRANSCRIPT = ${JSON.stringify(inlineTranscript)};`,
          `  var CAPTION_PAGES = ${JSON.stringify(captionAnimData)};`,
          `  CAPTION_PAGES.forEach(function (group) {`,
          `    var groupEl = document.getElementById(group.id);`,
          `    if (!groupEl) return;`,
          `    var span = Math.max(0.18, group.end - group.start);`,
          `    var enterDur = Math.min(0.08, span * 0.25);`,
          `    var exitDur = Math.min(0.10, span * 0.30);`,
          `    var exitAt = Math.max(group.start + enterDur + 0.02, group.end - exitDur);`,
          `    tl.fromTo(groupEl, { opacity: 0, visibility: "visible", y: 8 }, { opacity: 1, visibility: "visible", y: 0, duration: enterDur, ease: "power2.out" }, group.start);`,
          `    group.words.forEach(function (w) {`,
          `      var wordEl = document.getElementById(w.id);`,
          `      if (!wordEl) return;`,
          `      var wSpan = Math.max(0.06, w.end - w.start);`,
          `      var upDur = Math.min(0.06, wSpan * 0.45);`,
          `      var peakScale = w.emphasis ? ${emphasisScale} : 1.025;`,
          `      tl.to(wordEl, { color: ${JSON.stringify(accentBrightHex)}, scale: peakScale, duration: upDur, ease: "power2.out" }, w.start);`,
          `      tl.to(wordEl, { color: ${JSON.stringify(inkHex)}, scale: 1, duration: Math.min(0.06, wSpan * 0.45), ease: "power2.in" }, Math.max(w.start + upDur + 0.01, w.end - 0.04));`,
          `    });`,
          `    tl.to(groupEl, { opacity: 0, duration: exitDur, ease: "power2.in" }, exitAt);`,
          `    tl.set(groupEl, { opacity: 0, visibility: "hidden" }, group.end);`,
          `  });`,
        ].join("\n")
      : `  var TRANSCRIPT = [];`;

  const displayFontCss = fontFamilyCss(theme.displayFont);
  const bodyFontCss = fontFamilyCss(theme.bodyFont);

  const html = `<!DOCTYPE html>
<html lang="en" data-composition-variables='${serializeSingleQuotedJsonAttr(compositionVariables)}'>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=${width}, height=${height}, initial-scale=1.0">
  <title>${escapeHtml(blueprint.title)} (${format})</title>
  <style>
    ${buildFontFaceCss()}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px;
      height: ${height}px;
      overflow: hidden;
      font-family: ${bodyFontCss};
      color: ${inkHex};
      -webkit-font-smoothing: antialiased;
    }
    #root {
      position: relative;
      width: ${width}px;
      height: ${height}px;
      overflow: hidden;
    }
    .stage-bg {
      position: absolute;
      inset: 0;
      background: ${groundHex};
      z-index: 0;
    }
    .scene {
      position: absolute;
      inset: 0;
      overflow: hidden;
    }
    .scene-motion-wrap {
      position: absolute;
      inset: 0;
      transform-origin: 50% 50%;
    }
    .video-cover {
      position: absolute;
      object-fit: cover;
      display: block;
    }
    .video-contain {
      position: absolute;
      object-fit: contain;
      display: block;
      background: ${surfaceHex};
    }
    .video-blur-bg {
      position: absolute;
      object-fit: cover;
      display: block;
      filter: blur(28px) brightness(0.42);
    }
    .split-facecam-slot,
    .split-gameplay-slot,
    .cinema-backdrop-slot {
      position: absolute;
      overflow: hidden;
    }
    .cinema-backdrop-slot {
      inset: 0;
    }
    .split-divider {
      position: absolute;
      left: 0;
      right: 0;
      height: 4px;
      background: var(--accentColor, ${accentHex});
      z-index: 5;
    }
    .cinema-hud-card {
      position: absolute;
      overflow: hidden;
      border: 2px solid rgba(248, 250, 252, 0.22);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.68);
      z-index: 6;
    }
    .atmo-vignette {
      position: absolute;
      inset: 0;
      z-index: 150;
      pointer-events: none;
      background: linear-gradient(
        180deg,
        rgba(0, 0, 0, ${round3(vignetteOpacity * 0.9)}) 0%,
        rgba(0, 0, 0, 0) 24%,
        rgba(0, 0, 0, 0) 76%,
        rgba(0, 0, 0, ${round3(vignetteOpacity)}) 100%
      );
    }
    .timeline-progress-track {
      position: absolute;
      left: 0;
      right: 0;
      top: 0;
      height: 6px;
      background: rgba(255, 255, 255, 0.14);
      z-index: 260;
      pointer-events: none;
    }
    #timeline-progress-fill {
      width: 100%;
      height: 100%;
      transform-origin: 0% 50%;
      background: var(--accentColor, ${accentHex});
    }
    #overlay-layer {
      position: absolute;
      inset: 0;
      z-index: 220;
      pointer-events: none;
    }
    .hero-overlay-slot {
      position: absolute;
      overflow: visible;
    }
    .hero-overlay-anim {
      opacity: 0;
      visibility: hidden;
      min-block-size: 72px;
      padding: 20px 28px;
      border-radius: 16px;
      border-left: 6px solid var(--accentColor, ${accentHex});
      box-shadow: 0 18px 44px rgba(0, 0, 0, 0.55);
      overflow-wrap: break-word;
    }
    .hero-eyebrow {
      font-family: ${bodyFontCss};
      font-weight: 700;
      line-height: 1.25;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      margin-bottom: 8px;
    }
    .hero-headline {
      font-family: ${displayFontCss};
      font-weight: 700;
      line-height: 1.15;
      letter-spacing: 0.01em;
      text-wrap: balance;
      overflow-wrap: break-word;
    }
    .hero-subtext {
      font-family: ${bodyFontCss};
      font-weight: 500;
      line-height: 1.35;
      margin-top: 10px;
      text-wrap: pretty;
      overflow-wrap: break-word;
    }
    .overlay-badge {
      display: block;
      max-width: 120px;
      max-height: 96px;
      margin-bottom: 12px;
      object-fit: contain;
    }
    .overlay-custom-slot {
      margin-top: 12px;
    }
    #caption-layer {
      position: absolute;
      left: ${captionLeftPx}px;
      width: ${captionMaxWidthPx}px;
      bottom: ${captionBottomPx}px;
      z-index: 300;
      pointer-events: none;
      overflow: visible;
      text-align: center;
    }
    .caption-group {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      opacity: 0;
      visibility: hidden;
      overflow: visible;
      text-align: center;
      font-family: ${displayFontCss};
      font-weight: 700;
      line-height: 1.18;
      letter-spacing: 0.02em;
      color: ${inkHex};
    }
    .caption-pill {
      display: inline-block;
      max-width: 100%;
      padding: 14px 24px;
      border-radius: 16px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
      overflow-wrap: break-word;
    }
    .caption-word {
      display: inline-block;
      white-space: pre;
      transform-origin: 50% 60%;
    }
    .caption-word + .caption-word {
      margin-inline-start: 0.14em;
    }
    .scene-outro .outro-backdrop {
      position: absolute;
      inset: 0;
      z-index: 0;
    }
    .outro-safe-wrap {
      position: absolute;
      z-index: 2;
    }
    .outro-card {
      min-block-size: 200px;
      padding: 36px 36px;
      border-radius: 24px;
      border: 3px solid var(--accentColor, ${accentHex});
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
      text-align: center;
    }
    .outro-accent-rule {
      width: 96px;
      height: 6px;
      border-radius: 999px;
      background: var(--accentColor, ${accentHex});
      margin: 0 auto 24px auto;
    }
    .outro-headline {
      font-family: ${displayFontCss};
      font-weight: 700;
      line-height: 1.15;
      text-wrap: balance;
      overflow-wrap: break-word;
    }
    .outro-subtext {
      font-family: ${bodyFontCss};
      font-weight: 700;
      line-height: 1.35;
      margin-top: 18px;
      text-wrap: pretty;
      overflow-wrap: break-word;
    }
${customOverlayCssBlocks.length > 0 ? `    /* Sanitized Director Overlay CSS */\n    ${customOverlayCssBlocks.join("\n    ")}` : ""}
  </style>
</head>
<body>
  <div id="root" data-composition-id="main" data-start="0" data-duration="${totalDuration}" data-fps="${blueprint.fps}" data-width="${width}" data-height="${height}">
    <div id="stage-bg" class="stage-bg" data-layout-ignore></div>
${sceneHtmlBlocks.join("\n")}
${audioBlocks.join("\n")}
    <div class="atmo-vignette" data-layout-ignore></div>
    <div class="timeline-progress-track" data-layout-ignore><div id="timeline-progress-fill" data-layout-ignore></div></div>
    <div id="overlay-layer" data-track-index="2" data-track-kind="graphics">
${overlayHtmlBlocks.join("\n")}
    </div>
    <div id="caption-layer" data-track-index="3" data-track-kind="captions">
${captionGroupsHtml.join("\n")}
    </div>
  </div>
  <script src="assets/vendor/gsap.min.js"></script>
  <script src="assets/vendor/hyperframes-shader-transitions.min.js"></script>
  <script>
(function () {
${motionLines.join("\n")}
${captionScriptBlock}
${hyperShaderScript}
  window.__timelines = window.__timelines || {};
  window.__timelines["main"] = tl;
})();
  </script>
</body>
</html>
`;

  const hyperframesJson = JSON.stringify(
    {
      paths: {
        blocks: "compositions",
        components: "compositions/components",
        assets: "assets",
      },
      media: {
        autoProxy: true,
      },
      authoringSkill: "hyperframes",
    },
    null,
    2,
  );

  return {
    html,
    hyperframesJson: `${hyperframesJson}\n`,
    layoutsByScene,
    sanitizerWarnings,
  };
}
