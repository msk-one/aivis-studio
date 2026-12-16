/**
 * Deterministic typography fitting helpers inspired by `@remotion/layout-utils`
 * and HyperFrames `fitTextFontSize`.
 *
 * Estimates rendered string width without requiring a live browser DOM so the
 * compiler can guarantee text fits inside 9:16 and 16:9 safe zones at build time.
 */

const NARROW_CHARS = new Set([
  "i",
  "l",
  "I",
  "1",
  "!",
  "|",
  ".",
  ",",
  ":",
  ";",
  "'",
  "`",
  "j",
  "t",
  "f",
  "r",
]);

const WIDE_CHARS = new Set(["W", "M", "@", "%", "#", "Q", "G", "O", "D", "H", "N", "U", "w", "m"]);

/**
 * Estimates single-line horizontal width of `text` in pixels at `fontSizePx`.
 * Uses a conservative width multiplier (default 1.06 safety headroom) so text
 * never clips or overflows horizontally in Anton / Space Grotesk / Inter.
 */
export function estimateTextWidthPx(
  text: string,
  fontSizePx: number,
  widthMultiplier = 1.06,
): number {
  const normalized = text.trim();
  if (!normalized || fontSizePx <= 0) return 0;

  let units = 0;
  for (const ch of normalized) {
    if (ch === " ") {
      units += 0.3;
    } else if (NARROW_CHARS.has(ch)) {
      units += 0.34;
    } else if (WIDE_CHARS.has(ch)) {
      units += 0.82;
    } else if (ch >= "A" && ch <= "Z") {
      units += 0.66;
    } else if (ch >= "0" && ch <= "9") {
      units += 0.58;
    } else {
      units += 0.56;
    }
  }

  return units * fontSizePx * widthMultiplier;
}

/**
 * Computes the largest font size (stepping down in 2px increments from `basePx`
 * to `minPx`) at which `text` fits comfortably within `maxWidthPx`.
 *
 * Enforces a hard readability floor of 28px unless `minPx` is explicitly lower,
 * matching HyperFrames' minimum readable text standard.
 */
export function fitHeadlineFontSize(
  text: string,
  maxWidthPx: number,
  basePx: number,
  minPx = 28,
): number {
  const safeBase = Math.max(12, Math.round(basePx));
  const safeMin = Math.min(safeBase, Math.max(12, Math.round(minPx)));
  const safeMaxWidth = Math.max(80, maxWidthPx);
  const cleaned = text.trim().replace(/\s+/g, " ");

  if (!cleaned) return safeBase;

  for (let size = safeBase; size >= safeMin; size -= 2) {
    if (estimateTextWidthPx(cleaned, size) <= safeMaxWidth) {
      return size;
    }
  }

  return safeMin;
}

export interface FitCaptionOptions {
  basePx?: number;
  minPx?: number;
  /** Emphasis scale applied to active karaoke words (e.g., 1.12). */
  emphasisScale?: number;
  /** User/critic scale multiplier (e.g., 0.85..1.25). */
  scaleMultiplier?: number;
}

/**
 * Fits caption page text to `maxWidthPx`, automatically reserving horizontal
 * headroom for active-word emphasis scaling (HyperFrames `caption_fittext_scale_mismatch`).
 */
export function fitCaptionFontSize(
  text: string,
  maxWidthPx: number,
  opts: FitCaptionOptions = {},
): number {
  const emphasisScale = Math.max(1, opts.emphasisScale ?? 1.12);
  const scaleMultiplier = Math.max(0.7, Math.min(1.35, opts.scaleMultiplier ?? 1));
  const basePx = Math.round((opts.basePx ?? 64) * scaleMultiplier);
  const minPx = Math.max(32, Math.round((opts.minPx ?? 36) * Math.min(1, scaleMultiplier)));
  const effectiveMaxWidth = maxWidthPx / emphasisScale;

  return fitHeadlineFontSize(text, effectiveMaxWidth, basePx, minPx);
}
