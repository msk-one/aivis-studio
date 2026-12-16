export {
  applyBlueprintPatch,
  compileDualHyperFramesProjects,
  type CompileDualProjectsInput,
} from "./project-writer.js";

export {
  buildCompositionDocument,
  buildVolumeDuckingAutomation,
  type BuildCompositionHtmlInput,
  type BuiltCompositionDocument,
  type CompiledBgmTrackRef,
  type CompiledBrandFontRef,
  type CompiledMediaAssetRefs,
  type CompiledSfxTrackRef,
  type CompiledVoiceTrackRef,
  type FormatVisualTweaks,
} from "./dom-builder.js";

export {
  sanitizeOverlayHtml,
  sanitizeOverlayCss,
  sanitizeHeroOverlay,
  type SanitizationResult,
  type CssSanitizationResult,
  type SanitizedHeroOverlay,
} from "./overlay-sanitizer.js";

export {
  isValidWebGlShader,
  resolveShaderTransitionConfig,
  buildHyperShaderInitScript,
  type HyperShaderTransitionEntry,
  type BuildHyperShaderScriptOptions,
} from "./shaders.js";
