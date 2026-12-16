export {
  createTikTokStyleCaptions,
  type TikTokCaptionsOptions,
} from "./captions.js";

export {
  solveTimeline,
  type SolvedTimelineResult,
} from "./transitions.js";

export {
  computeVerticalFrameLayout,
  getSafeZoneBounds,
  getOverlaySlotBox,
  getOrganicShortCaptionBand,
  getComponentAnchorBox,
  type SafeZoneBounds,
  type PixelBox,
  type FrameLayoutSpec,
  type OrganicCaptionBand,
  type ComponentAnchorBox,
} from "./framing.js";

export {
  fitHeadlineFontSize,
  fitCaptionFontSize,
  estimateTextWidthPx,
  type FitCaptionOptions,
} from "./fit-text.js";
