import { z } from "zod";
import {
  HYPERFRAMES_SHADERS,
  type BlueprintPatch,
  type DirectorModelId,
  type EditBlueprint,
  type GraphicBadgeRequest,
  type HeroOverlaySpec,
  type ScenePlan,
  type SfxKind,
  type ShaderTransitionName,
  type ThemeTokens,
  type VerticalFramingMode,
  type VoiceoverSegmentPlan,
} from "../types/core.js";

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const DirectorModelIdSchema: z.ZodType<DirectorModelId> = z.enum([
  "gemini-4-carbon",
  "astra-6.3",
  "fable-5.2",
]);

export const VerticalFramingModeSchema: z.ZodType<VerticalFramingMode> = z.enum([
  "focal_crop",
  "facecam_split",
  "cinema_hud_card",
]);

export const ShaderTransitionNameSchema: z.ZodType<ShaderTransitionName> = z.enum(
  HYPERFRAMES_SHADERS,
);

export const SfxKindSchema: z.ZodType<SfxKind> = z.enum([
  "whoosh_fast",
  "whoosh_heavy",
  "impact_sub_drop",
  "riser_tension",
  "glitch_burst",
  "ui_pop",
]);

export const OptionalSfxSchema = z.union([SfxKindSchema, z.literal("none")]);

export const ThemeTokensSchema: z.ZodType<ThemeTokens> = z.object({
  groundHex: z.string().regex(HEX_COLOR_RE, "Expected #RRGGBB hex color"),
  surfaceHex: z.string().regex(HEX_COLOR_RE, "Expected #RRGGBB hex color"),
  inkHex: z.string().regex(HEX_COLOR_RE, "Expected #RRGGBB hex color"),
  accentHex: z.string().regex(HEX_COLOR_RE, "Expected #RRGGBB hex color"),
  accentBrightHex: z.string().regex(HEX_COLOR_RE, "Expected #RRGGBB hex color"),
  displayFont: z.enum(["Anton", "Space Grotesk", "Inter"]),
  bodyFont: z.enum(["Inter", "Space Grotesk"]),
  captionStyle: z.enum(["pill_karaoke", "kinetic_slam", "clean_highlight"]),
  vignetteOpacity: z.number().min(0).max(0.85),
  grainOpacity: z.number().min(0).max(0.35),
});

export const VoiceoverSegmentPlanSchema: z.ZodType<VoiceoverSegmentPlan> = z.object({
  id: z.string().min(1),
  sceneIndex: z.number().int().min(0),
  offsetInSceneSec: z.number().min(0),
  text: z.string().min(1).max(600),
  stylePrompt: z.string().min(1).max(300),
  voiceName: z.string().min(1).max(80),
});

export const GraphicBadgeRequestSchema: z.ZodType<GraphicBadgeRequest> = z.object({
  id: z.string().min(1),
  sceneIndex: z.number().int().min(0),
  prompt: z.string().min(1).max(500),
  aspectRatio: z.enum(["1:1", "4:3", "16:9"]),
  placement: z.enum(["top_left_safe", "top_right_safe", "above_caption"]),
});

export const HeroOverlayKindSchema = z.enum([
  "feature_box",
  "hook_title",
  "stat_callout",
  "lower_third",
]);

export const HeroOverlayPositionSchema = z.enum([
  "top_right",
  "top_left",
  "top_center",
  "lower_left",
  "top_safe",
  "center_safe",
  "lower_third_safe",
]);

export const HeroOverlaySpecSchema: z.ZodType<HeroOverlaySpec> = z.object({
  id: z.string().min(1),
  sceneIndex: z.number().int().min(0),
  startInSceneSec: z.number().min(0),
  durationSec: z.number().positive().max(30),
  kind: HeroOverlayKindSchema.optional(),
  position: HeroOverlayPositionSchema,
  eyebrow: z.string().max(60).optional(),
  headline: z.string().min(1).max(120),
  subtext: z.string().max(160).optional(),
  badgeAssetId: z.string().min(1).optional(),
  entranceAnimation: z.enum(["slam", "slide_up", "scale_pop", "glitch_in"]),
  customHtmlFragment: z.string().max(8000).optional(),
  customCss: z.string().max(8000).optional(),
});

export const ScenePlanSchema: z.ZodType<ScenePlan> = z.object({
  sceneId: z.string().min(1),
  clipId: z.string().min(1),
  trimStartSec: z.number().min(0),
  durationSec: z.number().min(0.8).max(45),
  playbackRate: z.number().min(0.5).max(2.5),
  peakOffsetInSceneSec: z.number().min(0),
  beatLabel: z.string().min(1).max(120),
  verticalMode: VerticalFramingModeSchema,
  focalCenterXNorm: z.number().min(0).max(1),
  focalCenterYNorm: z.number().min(0).max(1),
  peakPunchZoom: z.number().min(1.0).max(1.35),
  gameplayVolume: z.number().min(0).max(1.5),
  transitionOut: z.object({
    shader: ShaderTransitionNameSchema,
    durationSec: z.number().min(0).max(1.5),
    sfx: OptionalSfxSchema,
  }),
  peakSfx: OptionalSfxSchema,
});

export const EditBlueprintSchema: z.ZodType<EditBlueprint> = z.object({
  schemaVersion: z.literal("1.0.0"),
  title: z.string().min(1).max(160),
  hookOneLiner: z.string().min(1).max(200),
  narrativeGoal: z.string().min(1).max(500),
  directorModel: DirectorModelIdSchema,
  fps: z.union([z.literal(30), z.literal(60)]),
  targetDurationSec: z.number().min(5).max(180),
  theme: ThemeTokensSchema,
  useVoiceover: z.boolean(),
  voiceName: z.string().min(1).max(80),
  useBgm: z.boolean(),
  bgmPrompt: z.string().max(400),
  bgmTargetBpm: z.number().min(60).max(200),
  bgmBaseVolume: z.number().min(0).max(1.0),
  useGraphicOverlays: z.boolean(),
  scenes: z.array(ScenePlanSchema).min(1).max(24),
  voiceoverSegments: z.array(VoiceoverSegmentPlanSchema),
  heroOverlays: z.array(HeroOverlaySpecSchema),
  graphicBadges: z.array(GraphicBadgeRequestSchema),
  outroCta: z.object({
    headline: z.string().min(1).max(100),
    subtext: z.string().max(160),
    durationSec: z.number().min(0).max(8),
  }),
  briefMarkdown: z.string().min(1),
  storyboardMarkdown: z.string().min(1),
  scriptMarkdown: z.string().min(1),
});

export const BlueprintPatchSchema: z.ZodType<BlueprintPatch> = z.object({
  rationale: z.string().min(1),
  captionScaleMultiplier: z.number().min(0.6).max(1.6).optional(),
  captionBottomOffsetDeltaPx: z.number().min(-240).max(240).optional(),
  overlayScrimOpacity: z.number().min(0).max(0.95).optional(),
  sceneOverrides: z
    .array(
      z.object({
        sceneId: z.string().min(1),
        verticalMode: VerticalFramingModeSchema.optional(),
        focalCenterXNorm: z.number().min(0).max(1).optional(),
        focalCenterYNorm: z.number().min(0).max(1).optional(),
        peakPunchZoom: z.number().min(1.0).max(1.35).optional(),
        durationSec: z.number().min(0.8).max(45).optional(),
        transitionShader: ShaderTransitionNameSchema.optional(),
      }),
    )
    .optional(),
  overlayOverrides: z
    .array(
      z.object({
        id: z.string().min(1),
        kind: HeroOverlayKindSchema.optional(),
        headline: z.string().min(1).max(120).optional(),
        subtext: z.string().max(160).optional(),
        startInSceneSec: z.number().min(0).optional(),
        durationSec: z.number().positive().max(30).optional(),
        position: HeroOverlayPositionSchema.optional(),
        customHtmlFragment: z.string().max(8000).optional(),
        customCss: z.string().max(8000).optional(),
      }),
    )
    .optional(),
});
