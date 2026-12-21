/**
 * Shared TypeScript contracts for aivis-studio (Parts 2 & 3).
 * All modules (schemas, directors, media, remotion-bridge, compiler, hyperframes, critic, publish)
 * import their cross-boundary types from this file to guarantee zero interface drift.
 */

export type DirectorModelId = "gemini-4-carbon" | "astra-6.3" | "fable-5.2";

export type DirectorAuthMode = "auto" | "subscription" | "api-key";

export type HyperFramesMode = "local" | "heygen";

export type TtsProviderId = "auto" | "elevenlabs" | "heygen" | "none";

export type RenderTarget = "local" | "cloud";

export type AspectFormat = "9x16" | "16x9";

export type VerticalFramingMode = "focal_crop" | "facecam_split" | "cinema_hud_card";

export const HYPERFRAMES_SHADERS = [
  "domain-warp",
  "ridged-burn",
  "whip-pan",
  "sdf-iris",
  "ripple-waves",
  "gravitational-lens",
  "cinematic-zoom",
  "chromatic-split",
  "glitch",
  "swirl-vortex",
  "thermal-distortion",
  "flash-through-white",
  "cross-warp-morph",
  "light-leak",
  "none",
] as const;

export type ShaderTransitionName = (typeof HYPERFRAMES_SHADERS)[number];

export type SfxKind =
  | "whoosh_fast"
  | "whoosh_heavy"
  | "impact_sub_drop"
  | "riser_tension"
  | "glitch_burst"
  | "ui_pop";

// ---------------------------------------------------------------------------
// Stage 1 AIVIS Manifest Contract (mirrors src/aivis/models/catalog.py)
// ---------------------------------------------------------------------------

export interface FocalRegion9x16 {
  center_x_norm: number;
  center_y_norm: number;
  recommended_crop_width_norm: number;
  has_facecam: boolean;
  facecam_box_norm: [number, number, number, number] | null;
  critical_hud_notes: string;
  reframing_advice: string;
}

export interface TranscriptSegment {
  start_in_clip_sec: number;
  end_in_clip_sec: number;
  speaker_or_source: string;
  text: string;
  tone_or_emotion: string;
}

export interface AudioStemExport {
  track_order: number;
  inferred_role: string;
  codec: string;
  channels: number;
  stem_relpath: string | null;
}

export interface CalibratedClipScores {
  composite_score: number;
  scenario_relevance: number;
  virality_potential: number;
  hook_strength_first_2s: number;
  visual_clarity: number;
  audio_reaction_energy: number;
  mean_confidence: number;
}

export interface CatalogClip {
  clip_id: string;
  rank: number;
  source_file_id: string;
  source_filename: string;
  source_subfolder: string;
  source_relative_path: string;
  detected_game_title: string;
  clip_relpath: string;
  source_cut_start_sec: number;
  source_action_start_sec: number;
  source_peak_sec: number;
  source_action_end_sec: number;
  source_cut_end_sec: number;
  clip_duration_sec: number;
  handle_pre_sec: number;
  handle_post_sec: number;
  in_clip_action_start_sec: number;
  in_clip_peak_sec: number;
  in_clip_action_end_sec: number;
  headline: string;
  visual_description: string;
  scenario_fit_rationale: string;
  editorial_hook_tags: string[];
  pacing_curve: string;
  transcript: TranscriptSegment[];
  notable_sound_cues: string[];
  continuity_tags: Record<string, string>;
  focal_region_9x16: FocalRegion9x16;
  audio_tracks: AudioStemExport[];
  scores: CalibratedClipScores;
  source_verified_complete: boolean;
}

export interface Stage1Manifest {
  schema_version: string;
  run_id: string;
  created_at_utc: string;
  drive_root_folder_id: string;
  scenario_prompt: string;
  deep_scan_used: boolean;
  total_source_videos: number;
  all_videos_verified_100_percent: boolean;
  source_certificates?: unknown[];
  clips: CatalogClip[];
}

export interface ResolvedStage1Bundle {
  manifestPath: string;
  bundleRootDir: string;
  manifest: Stage1Manifest;
  resolvedClipPaths: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Part 2 Editorial Blueprint & Director Contracts
// ---------------------------------------------------------------------------

export interface ThemeTokens {
  groundHex: string;
  surfaceHex: string;
  inkHex: string;
  accentHex: string;
  accentBrightHex: string;
  displayFont: "Anton" | "Space Grotesk" | "Inter";
  bodyFont: "Inter" | "Space Grotesk";
  captionStyle: "pill_karaoke" | "kinetic_slam" | "clean_highlight";
  vignetteOpacity: number;
  grainOpacity: number;
}

export interface VoiceoverSegmentPlan {
  id: string;
  sceneIndex: number;
  offsetInSceneSec: number;
  text: string;
  stylePrompt: string;
  voiceName: string;
}

export interface GraphicBadgeRequest {
  id: string;
  sceneIndex: number;
  prompt: string;
  aspectRatio: "1:1" | "4:3" | "16:9";
  placement: "top_left_safe" | "top_right_safe" | "above_caption";
}

export type HeroOverlayKind = "feature_box" | "hook_title" | "stat_callout" | "lower_third";

export type HeroOverlayPosition =
  | "top_right"
  | "top_left"
  | "top_center"
  | "lower_left"
  | "top_safe"
  | "center_safe"
  | "lower_third_safe";

export interface HeroOverlaySpec {
  id: string;
  sceneIndex: number;
  startInSceneSec: number;
  durationSec: number;
  kind?: HeroOverlayKind;
  position: HeroOverlayPosition;
  eyebrow?: string;
  headline: string;
  subtext?: string;
  badgeAssetId?: string;
  entranceAnimation: "slam" | "slide_up" | "scale_pop" | "glitch_in";
  /** Optional Director-authored HTML/SVG snippet (strictly sanitized before compilation). */
  customHtmlFragment?: string;
  /** Optional scoped CSS rules for customHtmlFragment (strictly sanitized). */
  customCss?: string;
}

export interface ScenePlan {
  sceneId: string;
  clipId: string;
  /** Offset into the cut Stage 1 clip (seconds). Defaults around in_clip_action_start_sec. */
  trimStartSec: number;
  /** Active visible duration of this scene (seconds, excluding handles). */
  durationSec: number;
  /** Optional constant playback speed (0.5 to 2.5). */
  playbackRate: number;
  /** Peak moment relative to the trimmed scene start (for punch-in & impact SFX). */
  peakOffsetInSceneSec: number;
  /** Editorial label / beat summary. */
  beatLabel: string;
  /** Vertical 9:16 framing mode selected from Stage 1 focal_region_9x16. */
  verticalMode: VerticalFramingMode;
  /** Optional refined focal center override (normalized 0..1). */
  focalCenterXNorm: number;
  focalCenterYNorm: number;
  /** Scale punch-in at peakOffsetInSceneSec (e.g. 1.08). */
  peakPunchZoom: number;
  /** Original gameplay audio volume 0..1.5 (ducked under voiceover automatically). */
  gameplayVolume: number;
  /** Transition OUT of this scene into the next scene. */
  transitionOut: {
    shader: ShaderTransitionName;
    durationSec: number;
    sfx: SfxKind | "none";
  };
  /** Optional SFX hit synced to peakOffsetInSceneSec. */
  peakSfx: SfxKind | "none";
}

export interface EditBlueprint {
  schemaVersion: "1.0.0";
  title: string;
  hookOneLiner: string;
  narrativeGoal: string;
  directorModel: DirectorModelId;
  fps: 30 | 60;
  targetDurationSec: number;
  theme: ThemeTokens;
  useVoiceover: boolean;
  voiceName: string;
  useBgm: boolean;
  bgmPrompt: string;
  bgmTargetBpm: number;
  bgmBaseVolume: number;
  useGraphicOverlays: boolean;
  scenes: ScenePlan[];
  voiceoverSegments: VoiceoverSegmentPlan[];
  heroOverlays: HeroOverlaySpec[];
  graphicBadges: GraphicBadgeRequest[];
  outroCta: {
    headline: string;
    subtext: string;
    durationSec: number;
  };
  briefMarkdown: string;
  storyboardMarkdown: string;
  scriptMarkdown: string;
}

export interface ClipMediaPrep {
  clipId: string;
  clipPath: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  filmstripPath: string;
  rmsEnvelopeSummary: string;
}

export interface BrandFontAsset {
  family: string;
  weight: string;
  style: "normal" | "italic";
  sourcePath: string;
  format: "woff" | "woff2" | "truetype" | "opentype";
}

export interface BrandStyleKit {
  brandName: string;
  sourcePath: string;
  themeOverrides: Partial<ThemeTokens> & {
    borderHex?: string;
    mutedInkHex?: string;
    cardRadiusPx?: number;
    cardBorderWidthPx?: number;
  };
  cssVariables: Record<string, string>;
  customBrandCss: string;
  fonts: BrandFontAsset[];
  logoAssetPath?: string;
  inlineLogoSvg?: string;
  watermarkTag?: string;
  captions?: {
    burnIn9x16?: boolean;
    burnIn16x9?: boolean;
    verticalBottomPct?: number;
    variant?: "themed_stroke" | "glass_pill" | "brand_card";
  };
  editorialGuidelines: string;
}

export interface BenchmarkVideoEntry {
  videoId: string;
  url: string;
  title: string;
  channel: string;
  viewCount: number;
  viewCountText: string;
  durationText: string;
  isShort: boolean;
  publishedText?: string;
  thumbnailPath?: string;
  whyItClicked?: string;
}

export interface ReferenceVideoGrammar {
  videoPath: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  cutCount: number;
  medianShotDurationSec: number;
  cutsPerMinute: number;
  first3sEventCount: number;
  lookSummary?: {
    brightness?: number;
    contrast?: number;
    saturation?: number;
    warmth?: number;
  };
  notes: string[];
}

export interface TopicViralPlaybook {
  schemaVersion: "1.0.0";
  topic: string;
  minViews: number;
  generatedAtUtc: string;
  directorModel: DirectorModelId;
  benchmarkVideos: BenchmarkVideoEntry[];
  topChannels: Array<{
    channel: string;
    exampleVideoCount: number;
    maxViews: number;
    formatPattern: string;
  }>;
  referenceGrammar?: ReferenceVideoGrammar[];
  platformGuidelines: {
    youtube16x9: string[];
    shorts9x16: string[];
    reddit: string[];
  };
  directorDirectives: {
    recommendedTargetDurationSec: number;
    idealSceneDurationRangeSec: [number, number];
    minDistinctClipsRatio: number;
    shaderTransitionRatio: number;
    openingHookRule: string;
    featureBoxRule: string;
    titleFormulas: string[];
  };
  summaryMarkdown: string;
}

export interface DirectorPlanInput {
  scenarioPrompt: string;
  manifest: Stage1Manifest;
  resolvedClipPaths: Record<string, string>;
  clipPreps: ClipMediaPrep[];
  maxClips: number;
  targetDurationSec: number;
  fps: 30 | 60;
  workDir: string;
  brandKit?: BrandStyleKit;
  viralPlaybook?: TopicViralPlaybook;
}

export interface BlueprintPatch {
  rationale: string;
  captionScaleMultiplier?: number;
  captionBottomOffsetDeltaPx?: number;
  overlayScrimOpacity?: number;
  sceneOverrides?: Array<{
    sceneId: string;
    verticalMode?: VerticalFramingMode;
    focalCenterXNorm?: number;
    focalCenterYNorm?: number;
    peakPunchZoom?: number;
    durationSec?: number;
    transitionShader?: ShaderTransitionName;
  }>;
  overlayOverrides?: Array<{
    id: string;
    kind?: HeroOverlayKind;
    headline?: string;
    subtext?: string;
    startInSceneSec?: number;
    durationSec?: number;
    position?: HeroOverlayPosition;
    customHtmlFragment?: string;
    customCss?: string;
  }>;
}

export interface PublishCopy {
  youtubeTitle: string;
  shortsTitle: string;
  tiktokCaption: string;
  description: string;
  hashtags: string[];
  chapters: Array<{ timestampSec: number; label: string }>;
  thumbnailHeadline: string;
}

export interface StudioDirector {
  suggestEdit?(system: string, prompt: string, schema: Record<string, unknown>): Promise<unknown>;
  readonly modelId: DirectorModelId;
  planEdit(input: DirectorPlanInput): Promise<EditBlueprint>;
  diagnoseAndPatch(input: {
    blueprint: EditBlueprint;
    format: AspectFormat;
    lintResult: HyperFramesLintResult;
    checkResult: HyperFramesCheckResult;
    criticEval: CriticEvaluation;
    snapshotImagePaths: string[];
    iteration: number;
  }): Promise<BlueprintPatch>;
  generatePublishCopy(input: {
    blueprint: EditBlueprint;
    manifest: Stage1Manifest;
  }): Promise<PublishCopy>;
  evaluateSnapshots?(input: {
    format: AspectFormat;
    project: CompiledProjectInfo;
    blueprint: EditBlueprint;
    snapshot: SnapshotCaptureResult;
    config: StudioConfig;
  }): Promise<CriticEvaluation>;
}

// ---------------------------------------------------------------------------
// Media Synthesis & Remotion-Inspired Math Contracts
// ---------------------------------------------------------------------------

export interface WordTimestamp {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  speaker?: string;
}

export interface CaptionPageToken {
  id: string;
  text: string;
  /** Leading space preserved from createTikTokStyleCaptions invariant. */
  displayText: string;
  startSec: number;
  endSec: number;
  emphasis: boolean;
}

export interface CaptionPage {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  tokens: CaptionPageToken[];
}

export interface SynthesizedVoiceClip {
  id: string;
  sceneIndex: number;
  offsetInSceneSec: number;
  audioPath: string;
  durationSec: number;
  text: string;
  words: WordTimestamp[];
}

export interface ScheduledSfxCue {
  id: string;
  kind: SfxKind;
  audioPath: string;
  relAssetName: string;
  startSec: number;
  durationSec: number;
  volume: number;
  reason: "transition" | "peak" | "overlay_entrance";
}

export interface SynthesizedMediaBundle {
  voiceClips: SynthesizedVoiceClip[];
  bgmPath: string | null;
  bgmDurationSec: number;
  badgeAssetPaths: Record<string, string>;
  sfxPaths: Record<SfxKind, string>;
  sfxCues?: ScheduledSfxCue[];
  masterAudioPath: string | null;
  masterAudioDurationSec: number;
  allWordsTimeline: WordTimestamp[];
}

export interface SolvedTimelineScene {
  sceneIndex: number;
  scene: ScenePlan;
  clip: CatalogClip;
  clipPath: string;
  /** Timeline start in master composition (seconds). */
  timelineStartSec: number;
  /** Timeline end in master composition (seconds). */
  timelineEndSec: number;
  /** Media start offset passed to data-media-start (incorporating pre-handle overlap). */
  mediaStartSec: number;
  /** Element duration (seconds). */
  elementDurationSec: number;
  /** Peak moment in master composition coordinates (seconds). */
  masterPeakSec: number;
  /** Transition starting near the end of this scene, if any. */
  transitionOut: SolvedTransition | null;
}

export interface SolvedTransition {
  fromSceneId: string;
  toSceneId: string;
  shader: ShaderTransitionName;
  startSec: number;
  durationSec: number;
  sfx: SfxKind | "none";
}

// ---------------------------------------------------------------------------
// HyperFrames Compiler & OSS Runner Contracts
// ---------------------------------------------------------------------------

export interface CompiledProjectInfo {
  format: AspectFormat;
  projectDir: string;
  indexHtmlPath: string;
  hyperframesJsonPath: string;
  width: number;
  height: number;
  fps: number;
  totalDurationSec: number;
  solvedScenes: SolvedTimelineScene[];
  captionPages: CaptionPage[];
}

export interface DualCompiledProjects {
  runDir: string;
  briefPath: string;
  storyboardPath: string;
  scriptPath: string;
  edlPath: string;
  vertical: CompiledProjectInfo;
  landscape: CompiledProjectInfo;
}

export interface HyperFramesLintFinding {
  rule: string;
  severity: "error" | "warning" | "info";
  message: string;
  file?: string;
  line?: number;
}

export interface HyperFramesLintResult {
  passed: boolean;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  findings: HyperFramesLintFinding[];
  rawOutput: string;
}

export interface HyperFramesCheckFinding {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  timeSec?: number;
}

export interface HyperFramesCheckResult {
  passed: boolean;
  errorCount: number;
  warningCount: number;
  findings: HyperFramesCheckFinding[];
  rawOutput: string;
}

export interface SnapshotCaptureResult {
  timestampsSec: number[];
  framePaths: string[];
  contactSheetPath: string;
}

// ---------------------------------------------------------------------------
// Part 3 Critic, Mastering & Publish Contracts
// ---------------------------------------------------------------------------

export interface CriticRubricScore {
  hookVisualImpact: number;
  typographyLegibilityAndContrast: number;
  safeZoneCompliance: number;
  focalFramingAccuracy: number;
  visualAestheticCohesion: number;
  artifactAndClippingFree: number;
  compositeScore: number;
  meanConfidence: number;
}

export interface CriticEvaluation {
  format: AspectFormat;
  passed: boolean;
  scores: CriticRubricScore;
  failingCriteria: string[];
  notes: string[];
  contactSheetPath: string;
  framePaths: string[];
}

export interface RepairIterationRecord {
  iteration: number;
  format: AspectFormat;
  lintErrorCount: number;
  checkErrorCount: number;
  checkWarningCount: number;
  criticCompositeScore: number;
  passed: boolean;
  patchApplied: BlueprintPatch | null;
}

export interface MasteringMetrics {
  inputIntegratedLufs: number;
  outputIntegratedLufs: number;
  outputTruePeakDbtp: number;
  outputLraLu: number;
  videoCodec: string;
  audioCodec: string;
  encoderUsed: string;
}

export interface PostVerifyReport {
  format: AspectFormat;
  videoPath: string;
  passed: boolean;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  fileSizeBytes: number;
  hasVideoStream: boolean;
  hasAudioStream: boolean;
  measuredIntegratedLufs: number;
  measuredTruePeakDbtp: number;
  blackFrameRatio: number;
  silentDurationRatio: number;
  issues: string[];
}

export interface QaCertificate {
  schemaVersion: "1.0.0";
  runId: string;
  createdAtUtc: string;
  directorModel: DirectorModelId;
  directorAuthMode?: DirectorAuthMode;
  claudeCliBin?: string;
  codexCliBin?: string;
  userConfigPath?: string;
  hyperframesMode: HyperFramesMode;
  overallPassed: boolean;
  vertical: {
    lint: HyperFramesLintResult;
    check: HyperFramesCheckResult;
    critic: CriticEvaluation;
    repairHistory: RepairIterationRecord[];
    mastering: MasteringMetrics;
    postVerify: PostVerifyReport;
  };
  landscape: {
    lint: HyperFramesLintResult;
    check: HyperFramesCheckResult;
    critic: CriticEvaluation;
    repairHistory: RepairIterationRecord[];
    mastering: MasteringMetrics;
    postVerify: PostVerifyReport;
  };
}

export interface PublishArtifacts {
  publishDir: string;
  final9x16Path: string;
  final16x9Path: string;
  thumb9x16Path: string;
  thumb16x9Path: string;
  subtitlesSrtPath?: string;
  subtitles16x9SrtPath?: string;
  subtitles9x16SrtPath?: string;
  subtitlesVttPath?: string;
  publishMarkdownPath: string;
  publishMetadataPath: string;
  qaCertificatePath: string;
  copy: PublishCopy;
  qaCertificate: QaCertificate;
}

export interface StudioConfig {
  repoRoot: string;
  aivisSubmoduleDir: string;
  stage1Backend?: "api" | "antigravity";
  agyBin?: string;
  hyperframesSubmoduleDir: string;
  hyperframesCliBin: string;
  vendorAssetsDir: string;
  sfxAssetsDir: string;
  directorModel: DirectorModelId;
  directorAuthMode?: DirectorAuthMode;
  claudeCliBin?: string;
  codexCliBin?: string;
  userConfigPath?: string;
  hyperframesMode: HyperFramesMode;
  hyperframesCreditLimit?: number;
  ttsProvider: TtsProviderId;
  elevenlabsApiKey?: string;
  elevenlabsVoiceId: string;
  elevenlabsModelId: string;
  heygenApiKey?: string;
  heygenVoiceId?: string;
  bgmFilePath?: string;
  generativeGraphics: boolean;
  brandStylePath?: string;
  viralPlaybookPath?: string;
  burnCaptions9x16?: boolean;
  burnCaptions16x9?: boolean;
  geminiApiKey?: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  chromePath?: string;
  defaultFps: 30 | 60;
  criticPassCompositeThreshold: number;
  criticMinCriterionThreshold: number;
  maxRepairIterations: number;
}
