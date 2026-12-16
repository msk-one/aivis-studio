import type { CaptionPage, CaptionPageToken, WordTimestamp } from "../types/core.js";

export interface TikTokCaptionsOptions {
  /** Maximum page span in milliseconds before starting a new page (default: 1200). */
  combineTokensWithinMs?: number;
  /** Maximum number of words per caption page (default: 3). */
  maxWordsPerPage?: number;
  /** Maximum characters per caption page (default: 22). */
  maxCharsPerPage?: number;
  /** Pause threshold between consecutive words in ms that forces a page break (default: 150). */
  pauseBreakMs?: number;
  /** Earliest allowed start time for the first caption page (HyperFrames >= 0.15s rule). */
  minStartSec?: number;
  /** Optional composition duration ceiling so captions never extend past the end. */
  maxDurationSec?: number;
}

const GARBAGE_TOKEN_RE = /^[\s♪♫]+$/;
const SENTENCE_END_RE = /[.!?…]["'”’)\]]*$/;
const EMPHASIS_TOKEN_RE = /^(?:[A-Z]{2,}[!?]?|\d+(?:[xX%kKmM+]|v\d+)?|\$\d+.*)$/;

function roundTime(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

function isEmphasisWord(word: string, maxWordLenOnPage: number): boolean {
  const trimmed = word.trim();
  if (!trimmed) return false;
  if (EMPHASIS_TOKEN_RE.test(trimmed)) return true;
  if (trimmed.endsWith("!")) return true;
  const alphaOnly = trimmed.replace(/[^A-Za-z0-9]/g, "");
  return alphaOnly.length >= 5 && alphaOnly.length === maxWordLenOnPage;
}

/**
 * Remotion `@remotion/captions`-inspired TikTok caption paginator.
 *
 * Guarantees:
 * 1. Preserves leading-space tokens on `displayText` (first token unspaced, subsequent tokens prefixed with `" "`).
 * 2. Breaks on pauses >= 150ms, sentence-ending punctuation, `combineTokensWithinMs`, `maxWordsPerPage`, or `maxCharsPerPage`.
 * 3. Never starts a caption at `t = 0.00` (clamps first page to `>= 0.15s`).
 * 4. Strictly non-overlapping pages ("one group visible at a time").
 */
export function createTikTokStyleCaptions(
  words: WordTimestamp[],
  opts: TikTokCaptionsOptions = {},
): CaptionPage[] {
  const combineTokensWithinMs = Math.max(250, opts.combineTokensWithinMs ?? 1200);
  const maxWordsPerPage = Math.max(1, Math.min(6, Math.round(opts.maxWordsPerPage ?? 3)));
  const maxCharsPerPage = Math.max(8, Math.round(opts.maxCharsPerPage ?? 22));
  const pauseBreakSec = Math.max(0.05, (opts.pauseBreakMs ?? 150) / 1000);
  const minStartSec = Math.max(0.15, opts.minStartSec ?? 0.15);
  const maxDurationSec = opts.maxDurationSec;

  const cleaned = words
    .map((w, originalIndex) => ({
      id: w.id || `w-${originalIndex}`,
      text: w.text.trim(),
      startSec: Number.isFinite(w.startSec) ? Math.max(0, w.startSec) : 0,
      endSec: Number.isFinite(w.endSec) ? Math.max(0, w.endSec) : 0,
      originalIndex,
    }))
    .filter((w) => w.text.length > 0 && !GARBAGE_TOKEN_RE.test(w.text))
    .sort((a, b) => a.startSec - b.startSec || a.originalIndex - b.originalIndex)
    .map((w) => ({
      ...w,
      endSec: Math.max(w.startSec + 0.08, w.endSec),
    }));

  if (cleaned.length === 0) return [];

  // Group cleaned words into raw pages.
  const rawGroups: Array<typeof cleaned> = [];
  let current: typeof cleaned = [];

  for (const word of cleaned) {
    if (current.length === 0) {
      current.push(word);
      continue;
    }

    const prev = current[current.length - 1]!;
    const first = current[0]!;
    const pauseSec = word.startSec - prev.endSec;
    const spanMs = (word.startSec - first.startSec) * 1000;
    const currentChars = current.reduce((acc, item) => acc + item.text.length, 0) + (current.length - 1);
    const projectedChars = currentChars + 1 + word.text.length;

    const shouldBreak =
      pauseSec >= pauseBreakSec ||
      spanMs >= combineTokensWithinMs ||
      SENTENCE_END_RE.test(prev.text) ||
      current.length >= maxWordsPerPage ||
      projectedChars > maxCharsPerPage;

    if (shouldBreak) {
      rawGroups.push(current);
      current = [word];
    } else {
      current.push(word);
    }
  }
  if (current.length > 0) {
    rawGroups.push(current);
  }

  // Convert raw groups to CaptionPage objects with leading-space invariant and >= 0.15s clamp.
  const pages: CaptionPage[] = [];

  for (let groupIdx = 0; groupIdx < rawGroups.length; groupIdx++) {
    const group = rawGroups[groupIdx]!;
    const maxWordLen = group.reduce(
      (max, item) => Math.max(max, item.text.replace(/[^A-Za-z0-9]/g, "").length),
      0,
    );

    const rawStart = group[0]!.startSec;
    const pageStart = groupIdx === 0 ? Math.max(minStartSec, rawStart) : Math.max(minStartSec, rawStart);

    const tokens: CaptionPageToken[] = group.map((word, tokenIdx) => {
      const tokenStart = Math.max(pageStart, word.startSec);
      const tokenEnd = Math.max(tokenStart + 0.08, word.endSec);
      return {
        id: word.id,
        text: word.text,
        displayText: tokenIdx === 0 ? word.text : ` ${word.text}`,
        startSec: roundTime(tokenStart),
        endSec: roundTime(tokenEnd),
        emphasis: isEmphasisWord(word.text, maxWordLen),
      };
    });

    const pageEnd = Math.max(
      pageStart + 0.16,
      tokens[tokens.length - 1]!.endSec,
    );

    pages.push({
      id: `cg-${groupIdx}`,
      startSec: roundTime(pageStart),
      endSec: roundTime(pageEnd),
      text: tokens.map((t) => t.displayText).join(""),
      tokens,
    });
  }

  // Enforce strict non-overlap between consecutive pages (minimum 0.02s gap).
  const MIN_PAGE_GAP_SEC = 0.02;
  for (let i = 0; i < pages.length - 1; i++) {
    const curr = pages[i]!;
    const next = pages[i + 1]!;
    if (next.startSec < curr.startSec + 0.14) {
      next.startSec = roundTime(curr.startSec + 0.14);
      if (next.endSec < next.startSec + 0.14) {
        next.endSec = roundTime(next.startSec + 0.14);
      }
      for (const tok of next.tokens) {
        if (tok.startSec < next.startSec) tok.startSec = next.startSec;
        if (tok.endSec < tok.startSec + 0.06) tok.endSec = roundTime(tok.startSec + 0.06);
      }
    }
    const maxAllowedCurrEnd = roundTime(next.startSec - MIN_PAGE_GAP_SEC);
    if (curr.endSec > maxAllowedCurrEnd) {
      curr.endSec = Math.max(roundTime(curr.startSec + 0.12), maxAllowedCurrEnd);
      for (const tok of curr.tokens) {
        if (tok.endSec > curr.endSec) tok.endSec = curr.endSec;
        if (tok.startSec > tok.endSec - 0.04) {
          tok.startSec = Math.max(curr.startSec, roundTime(tok.endSec - 0.04));
        }
      }
    }
  }

  // Optional total composition ceiling.
  if (typeof maxDurationSec === "number" && Number.isFinite(maxDurationSec) && maxDurationSec > 0) {
    const ceiling = roundTime(Math.max(minStartSec + 0.14, maxDurationSec - 0.05));
    return pages
      .filter((p) => p.startSec < ceiling - 0.1)
      .map((p) => {
        const clampedEnd = Math.min(p.endSec, ceiling);
        return {
          ...p,
          endSec: roundTime(clampedEnd),
          tokens: p.tokens.map((t) => ({
            ...t,
            startSec: Math.min(t.startSec, roundTime(clampedEnd - 0.04)),
            endSec: Math.min(t.endSec, roundTime(clampedEnd)),
          })),
        };
      });
  }

  return pages;
}
