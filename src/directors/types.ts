import { z } from "zod";
import {
  BlueprintPatchSchema,
  EditBlueprintSchema,
} from "../schemas/blueprint.js";
import { PublishCopySchema } from "../schemas/publish.js";
import {
  HYPERFRAMES_SHADERS,
  type AspectFormat,
  type BlueprintPatch,
  type CatalogClip,
  type ClipMediaPrep,
  type CompiledProjectInfo,
  type CriticEvaluation,
  type CriticRubricScore,
  type DirectorModelId,
  type DirectorPlanInput,
  type EditBlueprint,
  type HyperFramesCheckResult,
  type HyperFramesLintResult,
  type PublishCopy,
  type ScenePlan,
  type SnapshotCaptureResult,
  type StudioConfig,
  type StudioDirector,
  type TopicViralPlaybook,
} from "../types/core.js";

export type {
  AspectFormat,
  BlueprintPatch,
  CatalogClip,
  ClipMediaPrep,
  CriticEvaluation,
  DirectorModelId,
  DirectorPlanInput,
  EditBlueprint,
  HyperFramesCheckResult,
  HyperFramesLintResult,
  PublishCopy,
  ScenePlan,
  StudioDirector,
};

export interface DiagnoseAndPatchInput {
  blueprint: EditBlueprint;
  format: AspectFormat;
  lintResult: HyperFramesLintResult;
  checkResult: HyperFramesCheckResult;
  criticEval: CriticEvaluation;
  snapshotImagePaths: string[];
  iteration: number;
}

export interface GeneratePublishCopyInput {
  blueprint: EditBlueprint;
  manifest: DirectorPlanInput["manifest"];
  viralPlaybook?: TopicViralPlaybook;
}

export interface EvaluateSnapshotsDirectorInput {
  format: AspectFormat;
  project: CompiledProjectInfo;
  blueprint: EditBlueprint;
  snapshot: SnapshotCaptureResult;
  config: StudioConfig;
}

// ---------------------------------------------------------------------------
// JSON Schemas for Structured Outputs across Gemini / OpenAI / Anthropic
// ---------------------------------------------------------------------------

const HERO_OVERLAY_KIND_ENUM = [
  "feature_box",
  "hook_title",
  "stat_callout",
  "lower_third",
] as const;

const HERO_OVERLAY_POSITION_ENUM = [
  "top_right",
  "top_left",
  "top_center",
  "lower_left",
  "top_safe",
  "center_safe",
  "lower_third_safe",
] as const;

const SFX_ENUM = [
  "whoosh_fast",
  "whoosh_heavy",
  "impact_sub_drop",
  "riser_tension",
  "glitch_burst",
  "ui_pop",
  "none",
];

export const EDIT_BLUEPRINT_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: [
    "schemaVersion",
    "title",
    "hookOneLiner",
    "narrativeGoal",
    "directorModel",
    "fps",
    "targetDurationSec",
    "theme",
    "useVoiceover",
    "voiceName",
    "useBgm",
    "bgmPrompt",
    "bgmTargetBpm",
    "bgmBaseVolume",
    "useGraphicOverlays",
    "scenes",
    "voiceoverSegments",
    "heroOverlays",
    "graphicBadges",
    "outroCta",
    "briefMarkdown",
    "storyboardMarkdown",
    "scriptMarkdown",
  ],
  properties: {
    schemaVersion: { type: "string", enum: ["1.0.0"] },
    title: { type: "string" },
    hookOneLiner: { type: "string" },
    narrativeGoal: { type: "string" },
    directorModel: {
      type: "string",
      enum: ["gemini-4-carbon", "astra-6.3", "fable-5.2"],
    },
    fps: { type: "integer", enum: [30, 60] },
    targetDurationSec: { type: "number" },
    theme: {
      type: "object",
      additionalProperties: false,
      required: [
        "groundHex",
        "surfaceHex",
        "inkHex",
        "accentHex",
        "accentBrightHex",
        "displayFont",
        "bodyFont",
        "captionStyle",
        "vignetteOpacity",
        "grainOpacity",
      ],
      properties: {
        groundHex: { type: "string" },
        surfaceHex: { type: "string" },
        inkHex: { type: "string" },
        accentHex: { type: "string" },
        accentBrightHex: { type: "string" },
        displayFont: { type: "string", enum: ["Anton", "Space Grotesk", "Inter"] },
        bodyFont: { type: "string", enum: ["Inter", "Space Grotesk"] },
        captionStyle: {
          type: "string",
          enum: ["pill_karaoke", "kinetic_slam", "clean_highlight"],
        },
        vignetteOpacity: { type: "number" },
        grainOpacity: { type: "number" },
      },
    },
    useVoiceover: { type: "boolean" },
    voiceName: { type: "string" },
    useBgm: { type: "boolean" },
    bgmPrompt: { type: "string" },
    bgmTargetBpm: { type: "number" },
    bgmBaseVolume: { type: "number" },
    useGraphicOverlays: { type: "boolean" },
    scenes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "sceneId",
          "clipId",
          "trimStartSec",
          "durationSec",
          "playbackRate",
          "peakOffsetInSceneSec",
          "beatLabel",
          "verticalMode",
          "focalCenterXNorm",
          "focalCenterYNorm",
          "peakPunchZoom",
          "gameplayVolume",
          "transitionOut",
          "peakSfx",
        ],
        properties: {
          sceneId: { type: "string" },
          clipId: { type: "string" },
          trimStartSec: { type: "number" },
          durationSec: { type: "number" },
          playbackRate: { type: "number" },
          peakOffsetInSceneSec: { type: "number" },
          beatLabel: { type: "string" },
          verticalMode: {
            type: "string",
            enum: ["focal_crop", "facecam_split", "cinema_hud_card"],
          },
          focalCenterXNorm: { type: "number" },
          focalCenterYNorm: { type: "number" },
          peakPunchZoom: { type: "number" },
          gameplayVolume: { type: "number" },
          transitionOut: {
            type: "object",
            additionalProperties: false,
            required: ["shader", "durationSec", "sfx"],
            properties: {
              shader: { type: "string", enum: [...HYPERFRAMES_SHADERS] },
              durationSec: { type: "number" },
              sfx: { type: "string", enum: SFX_ENUM },
            },
          },
          peakSfx: { type: "string", enum: SFX_ENUM },
        },
      },
    },
    voiceoverSegments: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "sceneIndex", "offsetInSceneSec", "text", "stylePrompt", "voiceName"],
        properties: {
          id: { type: "string" },
          sceneIndex: { type: "integer" },
          offsetInSceneSec: { type: "number" },
          text: { type: "string" },
          stylePrompt: { type: "string" },
          voiceName: { type: "string" },
        },
      },
    },
    heroOverlays: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "sceneIndex",
          "startInSceneSec",
          "durationSec",
          "position",
          "headline",
          "entranceAnimation",
        ],
        properties: {
          id: { type: "string" },
          sceneIndex: { type: "integer" },
          startInSceneSec: { type: "number" },
          durationSec: { type: "number" },
          kind: { type: "string", enum: [...HERO_OVERLAY_KIND_ENUM] },
          position: { type: "string", enum: [...HERO_OVERLAY_POSITION_ENUM] },
          eyebrow: { type: "string" },
          headline: { type: "string" },
          subtext: { type: "string" },
          badgeAssetId: { type: "string" },
          entranceAnimation: {
            type: "string",
            enum: ["slam", "slide_up", "scale_pop", "glitch_in"],
          },
          customHtmlFragment: { type: "string" },
          customCss: { type: "string" },
        },
      },
    },
    graphicBadges: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "sceneIndex", "prompt", "aspectRatio", "placement"],
        properties: {
          id: { type: "string" },
          sceneIndex: { type: "integer" },
          prompt: { type: "string" },
          aspectRatio: { type: "string", enum: ["1:1", "4:3", "16:9"] },
          placement: { type: "string", enum: ["top_left_safe", "top_right_safe", "above_caption"] },
        },
      },
    },
    outroCta: {
      type: "object",
      additionalProperties: false,
      required: ["headline", "subtext", "durationSec"],
      properties: {
        headline: { type: "string" },
        subtext: { type: "string" },
        durationSec: { type: "number" },
      },
    },
    briefMarkdown: { type: "string" },
    storyboardMarkdown: { type: "string" },
    scriptMarkdown: { type: "string" },
  },
};

export const BLUEPRINT_PATCH_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["rationale"],
  properties: {
    rationale: { type: "string" },
    captionScaleMultiplier: { type: "number" },
    captionBottomOffsetDeltaPx: { type: "number" },
    overlayScrimOpacity: { type: "number" },
    sceneOverrides: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["sceneId"],
        properties: {
          sceneId: { type: "string" },
          verticalMode: {
            type: "string",
            enum: ["focal_crop", "facecam_split", "cinema_hud_card"],
          },
          focalCenterXNorm: { type: "number" },
          focalCenterYNorm: { type: "number" },
          peakPunchZoom: { type: "number" },
          durationSec: { type: "number" },
          transitionShader: { type: "string", enum: [...HYPERFRAMES_SHADERS] },
        },
      },
    },
    overlayOverrides: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: { type: "string" },
          kind: { type: "string", enum: [...HERO_OVERLAY_KIND_ENUM] },
          headline: { type: "string" },
          subtext: { type: "string" },
          startInSceneSec: { type: "number" },
          durationSec: { type: "number" },
          position: { type: "string", enum: [...HERO_OVERLAY_POSITION_ENUM] },
          customHtmlFragment: { type: "string" },
          customCss: { type: "string" },
        },
      },
    },
  },
};

export const PUBLISH_COPY_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: [
    "youtubeTitle",
    "shortsTitle",
    "tiktokCaption",
    "description",
    "hashtags",
    "chapters",
    "thumbnailHeadline",
  ],
  properties: {
    youtubeTitle: { type: "string" },
    shortsTitle: { type: "string" },
    tiktokCaption: { type: "string" },
    description: { type: "string" },
    hashtags: { type: "array", items: { type: "string" } },
    chapters: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["timestampSec", "label"],
        properties: {
          timestampSec: { type: "number" },
          label: { type: "string" },
        },
      },
    },
    thumbnailHeadline: { type: "string" },
  },
};

export const CRITIC_EVALUATION_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: [
    "hookVisualImpact",
    "typographyLegibilityAndContrast",
    "safeZoneCompliance",
    "focalFramingAccuracy",
    "visualAestheticCohesion",
    "artifactAndClippingFree",
    "meanConfidence",
    "notes",
  ],
  properties: {
    hookVisualImpact: { type: "number" },
    typographyLegibilityAndContrast: { type: "number" },
    safeZoneCompliance: { type: "number" },
    focalFramingAccuracy: { type: "number" },
    visualAestheticCohesion: { type: "number" },
    artifactAndClippingFree: { type: "number" },
    meanConfidence: { type: "number" },
    notes: { type: "array", items: { type: "string" } },
  },
};

// ---------------------------------------------------------------------------
// JSON Parsing & Blueprint Timing / Bounds Sanitization
// ---------------------------------------------------------------------------

/**
 * Extracts and parses the first balanced JSON object from raw model text,
 * gracefully stripping optional Markdown code fences.
 */
export function extractJsonObject(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("Director returned empty response text; expected JSON object.");
  }

  // Strip ```json ... ``` fences if present
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenceMatch?.[1] ? fenceMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    // Fall back to balanced brace extraction
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const sliced = candidate.slice(start, end + 1);
      return JSON.parse(sliced);
    }
    throw new Error(
      `Failed to parse JSON from director response (length=${trimmed.length}): ${trimmed.slice(0, 240)}`,
    );
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

const VALID_SHADERS = new Set<string>(HYPERFRAMES_SHADERS);
const VALID_SFX = new Set<string>(SFX_ENUM);
const VALID_VERTICAL_MODES = new Set<string>(["focal_crop", "facecam_split", "cinema_hud_card"]);
const VALID_DISPLAY_FONTS = new Set<string>(["Anton", "Space Grotesk", "Inter"]);
const VALID_BODY_FONTS = new Set<string>(["Inter", "Space Grotesk"]);
const VALID_CAPTION_STYLES = new Set<string>(["pill_karaoke", "kinetic_slam", "clean_highlight"]);
const VALID_OVERLAY_KINDS = new Set<string>(HERO_OVERLAY_KIND_ENUM);
const VALID_OVERLAY_POSITIONS = new Set<string>(HERO_OVERLAY_POSITION_ENUM);
const VALID_OVERLAY_ENTRANCES = new Set<string>(["slam", "slide_up", "scale_pop", "glitch_in"]);
const VALID_BADGE_ASPECTS = new Set<string>(["1:1", "4:3", "16:9"]);
const VALID_BADGE_PLACEMENTS = new Set<string>(["top_left_safe", "top_right_safe", "above_caption"]);

function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  let cleaned = value.trim();
  if (!cleaned.startsWith("#")) cleaned = `#${cleaned}`;
  if (/^#[0-9a-fA-F]{6}$/.test(cleaned)) return cleaned;
  if (/^#[0-9a-fA-F]{3}$/.test(cleaned)) {
    const [, r, g, b] = cleaned;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

function asNonEmptyString(value: unknown, fallback: string, maxLen?: number): string {
  const s = typeof value === "string" ? value.trim() : "";
  const chosen = s.length > 0 ? s : fallback;
  return maxLen !== undefined ? chosen.slice(0, maxLen) : chosen;
}

function asOptionalNonEmptyString(value: unknown, maxLen?: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  if (!s) return undefined;
  return maxLen !== undefined ? s.slice(0, maxLen) : s;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function normalizeRawBlueprintPreParse(
  raw: Record<string, unknown>,
  input: DirectorPlanInput,
  modelId: DirectorModelId,
): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...raw };
  obj.schemaVersion = "1.0.0";
  obj.directorModel = modelId;
  obj.fps = input.fps;

  const title = asNonEmptyString(obj.title, "Gameplay Highlights", 160);
  const hookOneLiner = asNonEmptyString(obj.hookOneLiner, title, 200);
  const narrativeGoal = asNonEmptyString(
    obj.narrativeGoal,
    input.scenarioPrompt.trim() || "Editorial gameplay highlight montage",
    500,
  );
  obj.title = title;
  obj.hookOneLiner = hookOneLiner;
  obj.narrativeGoal = narrativeGoal;
  obj.targetDurationSec = round3(
    clamp(asFiniteNumber(obj.targetDurationSec, input.targetDurationSec), 5, 180),
  );

  const rawTheme =
    obj.theme && typeof obj.theme === "object"
      ? (obj.theme as Record<string, unknown>)
      : {};
  obj.theme = {
    groundHex: normalizeHexColor(rawTheme.groundHex, "#0B0E14"),
    surfaceHex: normalizeHexColor(rawTheme.surfaceHex, "#151A26"),
    inkHex: normalizeHexColor(rawTheme.inkHex, "#F8FAFC"),
    accentHex: normalizeHexColor(rawTheme.accentHex, "#FF4D2D"),
    accentBrightHex: normalizeHexColor(rawTheme.accentBrightHex, "#FFD166"),
    displayFont:
      typeof rawTheme.displayFont === "string" && VALID_DISPLAY_FONTS.has(rawTheme.displayFont)
        ? rawTheme.displayFont
        : "Anton",
    bodyFont:
      typeof rawTheme.bodyFont === "string" && VALID_BODY_FONTS.has(rawTheme.bodyFont)
        ? rawTheme.bodyFont
        : "Inter",
    captionStyle:
      typeof rawTheme.captionStyle === "string" && VALID_CAPTION_STYLES.has(rawTheme.captionStyle)
        ? rawTheme.captionStyle
        : "pill_karaoke",
    vignetteOpacity: round3(clamp(asFiniteNumber(rawTheme.vignetteOpacity, 0.24), 0, 0.85)),
    grainOpacity: round3(clamp(asFiniteNumber(rawTheme.grainOpacity, 0.05), 0, 0.35)),
  };

  obj.useVoiceover = Boolean(obj.useVoiceover);
  obj.voiceName = asNonEmptyString(obj.voiceName, "River", 80);
  obj.useBgm = Boolean(obj.useBgm);
  obj.bgmPrompt =
    typeof obj.bgmPrompt === "string" ? obj.bgmPrompt.trim().slice(0, 400) : "";
  obj.bgmTargetBpm = Math.round(clamp(asFiniteNumber(obj.bgmTargetBpm, 120), 60, 200));
  obj.bgmBaseVolume = round3(clamp(asFiniteNumber(obj.bgmBaseVolume, 0.22), 0, 1));
  obj.useGraphicOverlays = Boolean(obj.useGraphicOverlays);

  const rawScenes = Array.isArray(obj.scenes) ? obj.scenes : [];
  obj.scenes = rawScenes
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
    .slice(0, 24)
    .map((s, idx) => {
      const rawTrans =
        s.transitionOut && typeof s.transitionOut === "object"
          ? (s.transitionOut as Record<string, unknown>)
          : {};
      const rawShader = typeof rawTrans.shader === "string" ? rawTrans.shader.trim() : "none";
      const shader = VALID_SHADERS.has(rawShader) ? rawShader : "whip-pan";
      const transSfx =
        typeof rawTrans.sfx === "string" && VALID_SFX.has(rawTrans.sfx.trim())
          ? rawTrans.sfx.trim()
          : "none";
      const peakSfx =
        typeof s.peakSfx === "string" && VALID_SFX.has(s.peakSfx.trim())
          ? s.peakSfx.trim()
          : "none";
      const verticalMode =
        typeof s.verticalMode === "string" && VALID_VERTICAL_MODES.has(s.verticalMode.trim())
          ? s.verticalMode.trim()
          : "focal_crop";

      return {
        sceneId: asNonEmptyString(s.sceneId, `scene_${String(idx + 1).padStart(2, "0")}`),
        clipId: asNonEmptyString(s.clipId, input.manifest.clips[0]?.clip_id ?? "clip_001"),
        trimStartSec: round3(Math.max(0, asFiniteNumber(s.trimStartSec, 0))),
        durationSec: round3(clamp(asFiniteNumber(s.durationSec, 4.5), 0.8, 45)),
        playbackRate: round3(clamp(asFiniteNumber(s.playbackRate, 1.0), 0.5, 2.5)),
        peakOffsetInSceneSec: round3(Math.max(0, asFiniteNumber(s.peakOffsetInSceneSec, 1.5))),
        beatLabel: asNonEmptyString(s.beatLabel, `Beat ${idx + 1}`, 120),
        verticalMode,
        focalCenterXNorm: round3(clamp(asFiniteNumber(s.focalCenterXNorm, 0.5), 0, 1)),
        focalCenterYNorm: round3(clamp(asFiniteNumber(s.focalCenterYNorm, 0.5), 0, 1)),
        peakPunchZoom: round3(clamp(asFiniteNumber(s.peakPunchZoom, 1.08), 1.0, 1.35)),
        gameplayVolume: round3(clamp(asFiniteNumber(s.gameplayVolume, 0.85), 0, 1.5)),
        transitionOut: {
          shader,
          durationSec: round3(clamp(asFiniteNumber(rawTrans.durationSec, shader === "none" ? 0 : 0.45), 0, 1.5)),
          sfx: transSfx,
        },
        peakSfx,
      };
    });

  const rawVo = Array.isArray(obj.voiceoverSegments) ? obj.voiceoverSegments : [];
  obj.voiceoverSegments = rawVo
    .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
    .map((v, idx) => {
      const text = typeof v.text === "string" ? v.text.trim().slice(0, 600) : "";
      if (!text) return null;
      return {
        id: asNonEmptyString(v.id, `vo_${String(idx + 1).padStart(2, "0")}`),
        sceneIndex: Math.max(0, Math.round(asFiniteNumber(v.sceneIndex, idx))),
        offsetInSceneSec: round3(Math.max(0, asFiniteNumber(v.offsetInSceneSec, 0.1))),
        text,
        stylePrompt: asNonEmptyString(v.stylePrompt, "Clear editorial narration", 300),
        voiceName: asNonEmptyString(v.voiceName, String(obj.voiceName), 80),
      };
    })
    .filter((v): v is NonNullable<typeof v> => v !== null);

  const rawOverlays = Array.isArray(obj.heroOverlays) ? obj.heroOverlays : [];
  obj.heroOverlays = rawOverlays
    .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
    .map((o, idx) => {
      const headline = typeof o.headline === "string" ? o.headline.trim().slice(0, 120) : "";
      if (!headline) return null;
      const kind =
        typeof o.kind === "string" && VALID_OVERLAY_KINDS.has(o.kind.trim())
          ? o.kind.trim()
          : undefined;
      const defaultPosition = kind === "feature_box" ? "top_right" : "top_safe";
      const position =
        typeof o.position === "string" && VALID_OVERLAY_POSITIONS.has(o.position.trim())
          ? o.position.trim()
          : defaultPosition;
      const entranceAnimation =
        typeof o.entranceAnimation === "string" &&
        VALID_OVERLAY_ENTRANCES.has(o.entranceAnimation.trim())
          ? o.entranceAnimation.trim()
          : "slam";

      const normalized: Record<string, unknown> = {
        id: asNonEmptyString(o.id, `ov_${String(idx + 1).padStart(2, "0")}`),
        sceneIndex: Math.max(0, Math.round(asFiniteNumber(o.sceneIndex, 0))),
        startInSceneSec: round3(Math.max(0, asFiniteNumber(o.startInSceneSec, 0))),
        durationSec: round3(clamp(asFiniteNumber(o.durationSec, 2.5), 0.35, 30)),
        position,
        headline,
        entranceAnimation,
      };
      if (kind !== undefined) normalized.kind = kind;
      const eyebrow = asOptionalNonEmptyString(o.eyebrow, 60);
      if (eyebrow !== undefined) normalized.eyebrow = eyebrow;
      const subtext = asOptionalNonEmptyString(o.subtext, 160);
      if (subtext !== undefined) normalized.subtext = subtext;
      const badgeAssetId = asOptionalNonEmptyString(o.badgeAssetId);
      if (badgeAssetId !== undefined) normalized.badgeAssetId = badgeAssetId;
      const customHtmlFragment = asOptionalNonEmptyString(o.customHtmlFragment, 8000);
      if (customHtmlFragment !== undefined) normalized.customHtmlFragment = customHtmlFragment;
      const customCss = asOptionalNonEmptyString(o.customCss, 8000);
      if (customCss !== undefined) normalized.customCss = customCss;
      return normalized;
    })
    .filter((o): o is NonNullable<typeof o> => o !== null);

  const rawBadges = Array.isArray(obj.graphicBadges) ? obj.graphicBadges : [];
  obj.graphicBadges = rawBadges
    .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
    .map((b, idx) => {
      const prompt = typeof b.prompt === "string" ? b.prompt.trim().slice(0, 500) : "";
      if (!prompt) return null;
      return {
        id: asNonEmptyString(b.id, `badge_${String(idx + 1).padStart(2, "0")}`),
        sceneIndex: Math.max(0, Math.round(asFiniteNumber(b.sceneIndex, 0))),
        prompt,
        aspectRatio:
          typeof b.aspectRatio === "string" && VALID_BADGE_ASPECTS.has(b.aspectRatio.trim())
            ? b.aspectRatio.trim()
            : "1:1",
        placement:
          typeof b.placement === "string" && VALID_BADGE_PLACEMENTS.has(b.placement.trim())
            ? b.placement.trim()
            : "top_right_safe",
      };
    })
    .filter((b): b is NonNullable<typeof b> => b !== null);

  const rawOutro =
    obj.outroCta && typeof obj.outroCta === "object"
      ? (obj.outroCta as Record<string, unknown>)
      : {};
  obj.outroCta = {
    headline: asNonEmptyString(rawOutro.headline, "WATCH MORE BUILDS", 100),
    subtext: typeof rawOutro.subtext === "string" ? rawOutro.subtext.trim().slice(0, 160) : "",
    durationSec: round3(clamp(asFiniteNumber(rawOutro.durationSec, 3.0), 0, 8)),
  };

  obj.briefMarkdown = asNonEmptyString(obj.briefMarkdown, `# ${title}\n\n${narrativeGoal}`);
  obj.storyboardMarkdown = asNonEmptyString(obj.storyboardMarkdown, `# Storyboard — ${title}`);
  obj.scriptMarkdown = asNonEmptyString(obj.scriptMarkdown, `# Script — ${title}`);

  return obj;
}

/**
 * Validates raw director JSON against `EditBlueprintSchema` and strictly clamps all
 * clip trims, scene durations, transition overlaps, peak offsets, and overlay timings
 * so no scene can ever exceed its actual Stage 1 clip bounds.
 */
export function sanitizeAndValidateBlueprint(
  raw: unknown,
  input: DirectorPlanInput,
  modelId: DirectorModelId,
): EditBlueprint {
  const rawRecord =
    typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const obj = normalizeRawBlueprintPreParse(rawRecord, input, modelId);

  const parsed = EditBlueprintSchema.parse(obj);

  const clipMap = new Map<string, CatalogClip>();
  for (const clip of input.manifest.clips) {
    clipMap.set(clip.clip_id, clip);
  }
  const prepMap = new Map<string, ClipMediaPrep>();
  for (const prep of input.clipPreps) {
    prepMap.set(prep.clipId, prep);
  }

  const fallbackClips = [...input.manifest.clips].sort((a, b) => a.rank - b.rank);
  const validScenes: ScenePlan[] = [];

  for (let i = 0; i < parsed.scenes.length; i++) {
    const scene = parsed.scenes[i]!;
    const clip = clipMap.get(scene.clipId) ?? fallbackClips[i % fallbackClips.length];
    if (!clip) {
      continue;
    }

    const prep = prepMap.get(clip.clip_id);
    const actualClipDuration =
      prep && prep.durationSec > 0
        ? Math.min(clip.clip_duration_sec, prep.durationSec)
        : clip.clip_duration_sec;

    const playbackRate = round3(clamp(scene.playbackRate, 0.5, 2.5));
    const maxSafeTrim = Math.max(0, actualClipDuration - 0.8 * playbackRate);
    const trimStartSec = round3(clamp(scene.trimStartSec, 0, maxSafeTrim));

    const availableSourceSec = Math.max(0.8, actualClipDuration - trimStartSec);
    const maxSceneDuration = availableSourceSec / playbackRate;
    const minSceneDuration = Math.min(0.8, maxSceneDuration);
    const durationSec = round3(clamp(scene.durationSec, minSceneDuration, maxSceneDuration));

    const peakOffsetInSceneSec = round3(
      clamp(scene.peakOffsetInSceneSec, 0, Math.max(0, durationSec - 0.1)),
    );

    const verticalMode =
      scene.verticalMode === "facecam_split" && !clip.focal_region_9x16.has_facecam
        ? "focal_crop"
        : scene.verticalMode;

    validScenes.push({
      ...scene,
      sceneId: scene.sceneId || `scene_${String(validScenes.length + 1).padStart(2, "0")}`,
      clipId: clip.clip_id,
      trimStartSec,
      durationSec,
      playbackRate,
      peakOffsetInSceneSec,
      verticalMode,
      focalCenterXNorm: round3(clamp(scene.focalCenterXNorm, 0.05, 0.95)),
      focalCenterYNorm: round3(clamp(scene.focalCenterYNorm, 0.05, 0.95)),
      peakPunchZoom: round3(clamp(scene.peakPunchZoom, 1.0, 1.3)),
      gameplayVolume: round3(clamp(scene.gameplayVolume, 0, 1.5)),
      transitionOut: {
        ...scene.transitionOut,
        durationSec: round3(clamp(scene.transitionOut.durationSec, 0, 1.2)),
      },
    });
  }

  if (validScenes.length === 0) {
    throw new Error("Director produced zero valid scenes matching manifest clips.");
  }

  // Clamp transition durations relative to adjacent scenes and force final scene transitionOut to none
  for (let i = 0; i < validScenes.length; i++) {
    const current = validScenes[i]!;
    const next = validScenes[i + 1];
    if (!next) {
      current.transitionOut = { shader: "none", durationSec: 0, sfx: "none" };
    } else if (current.transitionOut.shader === "none") {
      current.transitionOut.durationSec = 0;
    } else {
      const maxOverlap = Math.min(1.0, current.durationSec * 0.35, next.durationSec * 0.35);
      current.transitionOut.durationSec = round3(
        clamp(current.transitionOut.durationSec, 0.15, Math.max(0.15, maxOverlap)),
      );
    }
  }

  const maxSceneIdx = validScenes.length - 1;

  const voiceoverSegments = parsed.useVoiceover
    ? parsed.voiceoverSegments.map((seg) => {
        const sceneIndex = Math.round(clamp(seg.sceneIndex, 0, maxSceneIdx));
        const scene = validScenes[sceneIndex]!;
        return {
          ...seg,
          sceneIndex,
          offsetInSceneSec: round3(
            clamp(seg.offsetInSceneSec, 0, Math.max(0, scene.durationSec - 0.25)),
          ),
        };
      })
    : [];

  const heroOverlays = parsed.heroOverlays.map((ov, idx) => {
    const sceneIndex = Math.round(clamp(ov.sceneIndex, 0, maxSceneIdx));
    const scene = validScenes[sceneIndex]!;
    // Guarantee Frame 0 hook is immediately visible when scene 0 has an opening overlay
    const startInSceneSec =
      idx === 0 && sceneIndex === 0
        ? round3(clamp(ov.startInSceneSec, 0, 0.25))
        : round3(clamp(ov.startInSceneSec, 0, Math.max(0, scene.durationSec - 0.4)));
    const remaining = Math.max(0.35, scene.durationSec - startInSceneSec);
    return {
      ...ov,
      sceneIndex,
      startInSceneSec,
      durationSec: round3(clamp(ov.durationSec, 0.35, remaining)),
    };
  });

  const graphicBadges = parsed.useGraphicOverlays
    ? parsed.graphicBadges.map((badge) => ({
        ...badge,
        sceneIndex: Math.round(clamp(badge.sceneIndex, 0, maxSceneIdx)),
      }))
    : [];

  const outroCta = {
    ...parsed.outroCta,
    durationSec: round3(clamp(parsed.outroCta.durationSec, 2.5, 6.0)),
  };

  return {
    ...parsed,
    directorModel: modelId,
    fps: input.fps,
    scenes: validScenes,
    voiceoverSegments,
    heroOverlays,
    graphicBadges,
    outroCta,
  };
}

/**
 * Validates a `BlueprintPatch` and filters scene/overlay overrides to IDs that exist in `blueprint`.
 */
export function validateBlueprintPatch(raw: unknown, blueprint: EditBlueprint): BlueprintPatch {
  const rec = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const normalized: Record<string, unknown> = {
    rationale: asNonEmptyString(rec.rationale, "Visual critic repair patch"),
  };

  if (typeof rec.captionScaleMultiplier === "number" && Number.isFinite(rec.captionScaleMultiplier)) {
    normalized.captionScaleMultiplier = round3(clamp(rec.captionScaleMultiplier, 0.6, 1.6));
  }
  if (
    typeof rec.captionBottomOffsetDeltaPx === "number" &&
    Number.isFinite(rec.captionBottomOffsetDeltaPx)
  ) {
    normalized.captionBottomOffsetDeltaPx = Math.round(
      clamp(rec.captionBottomOffsetDeltaPx, -240, 240),
    );
  }
  if (typeof rec.overlayScrimOpacity === "number" && Number.isFinite(rec.overlayScrimOpacity)) {
    normalized.overlayScrimOpacity = round3(clamp(rec.overlayScrimOpacity, 0, 0.95));
  }

  if (Array.isArray(rec.sceneOverrides)) {
    const cleanedScenes = rec.sceneOverrides
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
      .map((s) => {
        const sceneId = asOptionalNonEmptyString(s.sceneId);
        if (!sceneId) return null;
        const entry: Record<string, unknown> = { sceneId };
        if (typeof s.verticalMode === "string" && VALID_VERTICAL_MODES.has(s.verticalMode.trim())) {
          entry.verticalMode = s.verticalMode.trim();
        }
        if (typeof s.focalCenterXNorm === "number" && Number.isFinite(s.focalCenterXNorm)) {
          entry.focalCenterXNorm = round3(clamp(s.focalCenterXNorm, 0, 1));
        }
        if (typeof s.focalCenterYNorm === "number" && Number.isFinite(s.focalCenterYNorm)) {
          entry.focalCenterYNorm = round3(clamp(s.focalCenterYNorm, 0, 1));
        }
        if (typeof s.peakPunchZoom === "number" && Number.isFinite(s.peakPunchZoom)) {
          entry.peakPunchZoom = round3(clamp(s.peakPunchZoom, 1.0, 1.35));
        }
        if (typeof s.durationSec === "number" && Number.isFinite(s.durationSec)) {
          entry.durationSec = round3(clamp(s.durationSec, 0.8, 45));
        }
        if (typeof s.transitionShader === "string" && VALID_SHADERS.has(s.transitionShader.trim())) {
          entry.transitionShader = s.transitionShader.trim();
        }
        return entry;
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);
    if (cleanedScenes.length > 0) {
      normalized.sceneOverrides = cleanedScenes;
    }
  }

  if (Array.isArray(rec.overlayOverrides)) {
    const cleanedOverlays = rec.overlayOverrides
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
      .map((o) => {
        const id = asOptionalNonEmptyString(o.id);
        if (!id) return null;
        const entry: Record<string, unknown> = { id };
        if (typeof o.kind === "string" && VALID_OVERLAY_KINDS.has(o.kind.trim())) {
          entry.kind = o.kind.trim();
        }
        const headline = asOptionalNonEmptyString(o.headline, 120);
        if (headline !== undefined) entry.headline = headline;
        if (typeof o.subtext === "string") entry.subtext = o.subtext.trim().slice(0, 160);
        if (typeof o.startInSceneSec === "number" && Number.isFinite(o.startInSceneSec)) {
          entry.startInSceneSec = round3(Math.max(0, o.startInSceneSec));
        }
        if (typeof o.durationSec === "number" && Number.isFinite(o.durationSec)) {
          entry.durationSec = round3(clamp(o.durationSec, 0.35, 30));
        }
        if (typeof o.position === "string" && VALID_OVERLAY_POSITIONS.has(o.position.trim())) {
          entry.position = o.position.trim();
        }
        const customHtmlFragment = asOptionalNonEmptyString(o.customHtmlFragment, 8000);
        if (customHtmlFragment !== undefined) entry.customHtmlFragment = customHtmlFragment;
        const customCss = asOptionalNonEmptyString(o.customCss, 8000);
        if (customCss !== undefined) entry.customCss = customCss;
        return entry;
      })
      .filter((o): o is NonNullable<typeof o> => o !== null);
    if (cleanedOverlays.length > 0) {
      normalized.overlayOverrides = cleanedOverlays;
    }
  }

  const parsed = BlueprintPatchSchema.parse(normalized);
  const validSceneIds = new Set(blueprint.scenes.map((s) => s.sceneId));
  const validOverlayIds = new Set(blueprint.heroOverlays.map((o) => o.id));

  return {
    ...parsed,
    sceneOverrides: parsed.sceneOverrides?.filter((o) => validSceneIds.has(o.sceneId)),
    overlayOverrides: parsed.overlayOverrides?.filter((o) => validOverlayIds.has(o.id)),
  };
}

/**
 * Validates `PublishCopy` and normalizes hashtags so every tag begins with `#`.
 */
export function validatePublishCopy(raw: unknown): PublishCopy {
  const rec = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const rawTags = Array.isArray(rec.hashtags)
    ? rec.hashtags
        .filter((t): t is string => typeof t === "string")
        .map((t) => t.trim().replace(/\s+/g, "").slice(0, 60))
        .filter((t) => t.length > 0)
        .slice(0, 20)
    : [];
  const rawChapters = Array.isArray(rec.chapters)
    ? rec.chapters
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
        .map((c, idx) => ({
          timestampSec: round3(Math.max(0, asFiniteNumber(c.timestampSec, idx * 5))),
          label: asNonEmptyString(c.label, `Scene ${idx + 1}`, 100),
        }))
    : [];

  const normalized = {
    youtubeTitle: asNonEmptyString(rec.youtubeTitle, "Gameplay Showcase", 100),
    shortsTitle: asNonEmptyString(rec.shortsTitle, "Gameplay Highlights #Shorts", 100),
    tiktokCaption: asNonEmptyString(rec.tiktokCaption, "Gameplay highlights.", 300),
    description: asNonEmptyString(rec.description, "Gameplay highlight showcase.", 5000),
    hashtags: rawTags.length > 0 ? rawTags : ["#gaming"],
    chapters: rawChapters,
    thumbnailHeadline: asNonEmptyString(rec.thumbnailHeadline, "HIGHLIGHTS", 60),
  };

  const parsed = PublishCopySchema.parse(normalized);
  return {
    ...parsed,
    hashtags: parsed.hashtags.map((tag) => {
      const cleaned = tag.trim().replace(/\s+/g, "");
      return cleaned.startsWith("#") ? cleaned : `#${cleaned}`;
    }),
  };
}

const RawDirectorCriticSchema = z.object({
  hookVisualImpact: z.number(),
  typographyLegibilityAndContrast: z.number(),
  safeZoneCompliance: z.number(),
  focalFramingAccuracy: z.number(),
  visualAestheticCohesion: z.number(),
  artifactAndClippingFree: z.number(),
  meanConfidence: z.number(),
  notes: z.array(z.string()).default([]),
});

const DIRECTOR_CRITIC_WEIGHTS: ReadonlyArray<{
  key: string;
  field: keyof Omit<CriticRubricScore, "compositeScore" | "meanConfidence">;
  weight: number;
}> = [
  { key: "hook_visual_impact", field: "hookVisualImpact", weight: 0.2 },
  {
    key: "typography_legibility_and_contrast",
    field: "typographyLegibilityAndContrast",
    weight: 0.2,
  },
  { key: "safe_zone_compliance", field: "safeZoneCompliance", weight: 0.18 },
  { key: "focal_framing_accuracy", field: "focalFramingAccuracy", weight: 0.16 },
  { key: "visual_aesthetic_cohesion", field: "visualAestheticCohesion", weight: 0.13 },
  { key: "artifact_and_clipping_free", field: "artifactAndClippingFree", weight: 0.13 },
];

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Selects the contact sheet (when present) plus up to `maxFrames` evenly-sampled frame paths
 * for multimodal Director visual critic inspection.
 */
export function selectCriticSnapshotImagePaths(
  snapshot: SnapshotCaptureResult,
  maxFrames = 6,
): string[] {
  const paths: string[] = [];
  if (snapshot.contactSheetPath) {
    paths.push(snapshot.contactSheetPath);
  }
  const framePaths = snapshot.framePaths;
  if (framePaths.length <= maxFrames) {
    for (const fp of framePaths) {
      if (fp && !paths.includes(fp)) paths.push(fp);
    }
  } else {
    for (let i = 0; i < maxFrames; i++) {
      const idx = Math.round((i * (framePaths.length - 1)) / (maxFrames - 1));
      const fp = framePaths[idx];
      if (fp && !paths.includes(fp)) paths.push(fp);
    }
  }
  return paths;
}

/**
 * Validates raw Director critic JSON and computes weighted `compositeScore`, `failingCriteria`,
 * and `passed` identically to `src/critic/rubric.ts`.
 */
export function validateDirectorCriticEvaluation(
  raw: unknown,
  input: EvaluateSnapshotsDirectorInput,
): CriticEvaluation {
  const parsed = RawDirectorCriticSchema.parse(raw);

  const clampedScores: Omit<CriticRubricScore, "compositeScore" | "meanConfidence"> = {
    hookVisualImpact: round1(clamp(parsed.hookVisualImpact, 0, 100)),
    typographyLegibilityAndContrast: round1(clamp(parsed.typographyLegibilityAndContrast, 0, 100)),
    safeZoneCompliance: round1(clamp(parsed.safeZoneCompliance, 0, 100)),
    focalFramingAccuracy: round1(clamp(parsed.focalFramingAccuracy, 0, 100)),
    visualAestheticCohesion: round1(clamp(parsed.visualAestheticCohesion, 0, 100)),
    artifactAndClippingFree: round1(clamp(parsed.artifactAndClippingFree, 0, 100)),
  };

  let weightedComposite = 0;
  const failingCriteria: string[] = [];
  for (const { key, field, weight } of DIRECTOR_CRITIC_WEIGHTS) {
    const val = clampedScores[field];
    weightedComposite += val * weight;
    if (val < input.config.criticMinCriterionThreshold) {
      failingCriteria.push(key);
    }
  }

  const compositeScore = round1(weightedComposite);
  const meanConfidence = round3(clamp(parsed.meanConfidence, 0, 1));
  const passed =
    compositeScore >= input.config.criticPassCompositeThreshold && failingCriteria.length === 0;

  const notes = [...parsed.notes.map((n) => n.trim()).filter(Boolean)];
  if (!passed) {
    if (compositeScore < input.config.criticPassCompositeThreshold) {
      notes.push(
        `Composite score ${compositeScore.toFixed(1)} is below threshold ${input.config.criticPassCompositeThreshold}.`,
      );
    }
    if (failingCriteria.length > 0) {
      notes.push(
        `Criteria below floor (${input.config.criticMinCriterionThreshold}): ${failingCriteria.join(", ")}.`,
      );
    }
  } else {
    notes.push(
      `PASSED visual critic (${input.format}): composite ${compositeScore.toFixed(1)} >= ${input.config.criticPassCompositeThreshold}, all 6 criteria >= ${input.config.criticMinCriterionThreshold}.`,
    );
  }

  return {
    format: input.format,
    passed,
    scores: {
      ...clampedScores,
      compositeScore,
      meanConfidence,
    },
    failingCriteria,
    notes,
    contactSheetPath: input.snapshot.contactSheetPath,
    framePaths: input.snapshot.framePaths,
  };
}
