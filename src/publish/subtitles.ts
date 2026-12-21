import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CaptionPage, WordTimestamp } from "../types/core.js";

export interface SubtitleCue {
  index: number;
  startSec: number;
  endSec: number;
  text: string;
}

export interface BuildSubtitleCuesOptions {
  maxWordsPerCue?: number;
  maxCharsPerCue?: number;
  maxDurationSec?: number;
}

export interface SubtitleSidecarPaths {
  subtitlesSrtPath?: string;
  subtitles16x9SrtPath?: string;
  subtitles9x16SrtPath?: string;
  subtitlesVttPath?: string;
}

export interface WriteSubtitleSidecarsInput {
  publishDir: string;
  words: WordTimestamp[];
  captionPages9x16?: CaptionPage[];
  captionPages16x9?: CaptionPage[];
  edited9x16?: SubtitleCue[];
  edited16x9?: SubtitleCue[];
  maxDurationSec?: number;
}

const GARBAGE_TOKEN_RE = /^[\s♪♫]+$/;
const SENTENCE_END_RE = /[.!?…]["'”’)\]]*$/;

function formatTimestampParts(sec: number, msSeparator: "," | "."): string {
  const safeSec = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const totalMs = Math.round(safeSec * 1000);
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  const hh = String(hours).padStart(2, "0");
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  const mmm = String(ms).padStart(3, "0");
  return `${hh}:${mm}:${ss}${msSeparator}${mmm}`;
}

/** Formats seconds into standard SubRip timestamp `HH:MM:SS,mmm`. */
export function formatSrtTimestamp(sec: number): string {
  return formatTimestampParts(sec, ",");
}

/** Formats seconds into standard WebVTT timestamp `HH:MM:SS.mmm`. */
export function formatVttTimestamp(sec: number): string {
  return formatTimestampParts(sec, ".");
}

function round3(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

function normalizeMonotonicCues(
  rawCues: Array<{ startSec: number; endSec: number; text: string }>,
  maxDurationSec?: number,
): SubtitleCue[] {
  const cleaned = rawCues
    .map((c) => ({
      startSec: Number.isFinite(c.startSec) ? Math.max(0, c.startSec) : 0,
      endSec: Number.isFinite(c.endSec) ? Math.max(0, c.endSec) : 0,
      text: c.text.replace(/\s+/g, " ").trim(),
    }))
    .filter((c) => c.text.length > 0)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  const hasCeiling =
    typeof maxDurationSec === "number" && Number.isFinite(maxDurationSec) && maxDurationSec > 0;
  const ceiling = hasCeiling ? round3(maxDurationSec) : Number.POSITIVE_INFINITY;

  const result: SubtitleCue[] = [];
  let prevEnd = 0;

  for (const cue of cleaned) {
    let startSec = round3(Math.max(prevEnd, cue.startSec));
    if (startSec >= ceiling - 0.02) continue;

    let endSec = round3(Math.max(startSec + 0.12, cue.endSec));
    if (endSec > ceiling) {
      endSec = ceiling;
    }
    if (endSec <= startSec + 0.02) continue;

    result.push({
      index: result.length + 1,
      startSec,
      endSec,
      text: cue.text,
    });
    prevEnd = endSec;
  }

  return result;
}

/**
 * Groups word-level timestamps into readable, strictly monotonic subtitle cues.
 */
export function buildSubtitleCuesFromWords(
  words: WordTimestamp[],
  opts: BuildSubtitleCuesOptions = {},
): SubtitleCue[] {
  const maxWordsPerCue = Math.max(1, Math.min(20, Math.round(opts.maxWordsPerCue ?? 8)));
  const maxCharsPerCue = Math.max(12, Math.min(120, Math.round(opts.maxCharsPerCue ?? 42)));
  const pauseBreakSec = 0.45;
  const maxCueSpanSec = 4.2;

  const cleaned = words
    .map((w, originalIndex) => ({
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

  const groups: Array<typeof cleaned> = [];
  let current: typeof cleaned = [];

  for (const word of cleaned) {
    if (current.length === 0) {
      current.push(word);
      continue;
    }

    const first = current[0]!;
    const prev = current[current.length - 1]!;
    const pause = word.startSec - prev.endSec;
    const span = word.endSec - first.startSec;
    const currentChars = current.reduce((acc, item) => acc + item.text.length, 0) + (current.length - 1);
    const projectedChars = currentChars + 1 + word.text.length;

    const shouldBreak =
      pause >= pauseBreakSec ||
      span > maxCueSpanSec ||
      SENTENCE_END_RE.test(prev.text) ||
      current.length >= maxWordsPerCue ||
      projectedChars > maxCharsPerCue;

    if (shouldBreak) {
      groups.push(current);
      current = [word];
    } else {
      current.push(word);
    }
  }
  if (current.length > 0) {
    groups.push(current);
  }

  const rawCues = groups.map((group) => ({
    startSec: group[0]!.startSec,
    endSec: group[group.length - 1]!.endSec,
    text: group.map((w) => w.text).join(" "),
  }));

  return normalizeMonotonicCues(rawCues, opts.maxDurationSec);
}

function buildSubtitleCuesFromCaptionPages(
  pages: CaptionPage[] | undefined,
  maxDurationSec?: number,
): SubtitleCue[] {
  if (!pages || pages.length === 0) return [];
  const rawCues = pages.map((p) => ({
    startSec: p.startSec,
    endSec: p.endSec,
    text: p.text,
  }));
  return normalizeMonotonicCues(rawCues, maxDurationSec);
}

/** Serializes subtitle cues into SubRip (`.srt`) format (UTF-8 without BOM). */
export function formatSrtSubtitles(cues: ReadonlyArray<SubtitleCue>): string {
  if (cues.length === 0) return "";
  const blocks = cues.map((cue, idx) => {
    const num = cue.index > 0 ? cue.index : idx + 1;
    const start = formatSrtTimestamp(cue.startSec);
    const end = formatSrtTimestamp(Math.max(cue.startSec + 0.02, cue.endSec));
    return `${num}\n${start} --> ${end}\n${cue.text.trim()}`;
  });
  return `${blocks.join("\n\n")}\n`;
}

/** Serializes subtitle cues into WebVTT (`.vtt`) format (UTF-8 without BOM). */
export function formatVttSubtitles(cues: ReadonlyArray<SubtitleCue>): string {
  if (cues.length === 0) return "";
  const blocks = cues.map((cue, idx) => {
    const num = cue.index > 0 ? cue.index : idx + 1;
    const start = formatVttTimestamp(cue.startSec);
    const end = formatVttTimestamp(Math.max(cue.startSec + 0.02, cue.endSec));
    return `${num}\n${start} --> ${end}\n${cue.text.trim()}`;
  });
  return `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}

/**
 * Writes `subtitles.srt`, `subtitles_16x9.srt`, `subtitles_9x16.srt`, and `subtitles.vtt`
 * into `publishDir` whenever cues are non-empty (UTF-8 without BOM, monotonic timestamps).
 */
export async function writeSubtitleSidecars(
  input: WriteSubtitleSidecarsInput,
): Promise<SubtitleSidecarPaths> {
  const { publishDir, words, captionPages9x16, captionPages16x9, maxDurationSec } = input;

  const cuesFromWords = buildSubtitleCuesFromWords(words, { maxDurationSec });
  const cues16x9Pages = buildSubtitleCuesFromCaptionPages(captionPages16x9, maxDurationSec);
  const cues9x16Pages = buildSubtitleCuesFromCaptionPages(captionPages9x16, maxDurationSec);

  const original =
    cuesFromWords.length > 0
      ? cuesFromWords
      : cues16x9Pages.length > 0
        ? cues16x9Pages
        : cues9x16Pages;

  const cues16x9 = input.edited16x9 ?? (cues16x9Pages.length ? cues16x9Pages : original);
  const cues9x16 = input.edited9x16 ?? (cues9x16Pages.length ? cues9x16Pages : original);
  const primaryCues = input.edited16x9 ?? (original.length ? original : cues9x16);

  await mkdir(publishDir, { recursive: true });

  // Only prune an empty track when the user explicitly removed its cues or
  // the previous publish recorded the file. Other files may be hand-authored.
  const previous: unknown[] = await readFile(path.join(publishDir, "publish_metadata.json"), "utf8")
    .then(text => Object.values(JSON.parse(text).files ?? {}))
    .catch(() => []);
  const paths: SubtitleSidecarPaths = {};
  async function save(key: keyof SubtitleSidecarPaths, name: string, value: string, edited?: SubtitleCue[]) {
    const file = path.join(publishDir, name);
    if (value) {
      await writeFile(file, value, "utf8");
      paths[key] = file;
    } else if (edited?.length === 0 || previous.includes(name)) {
      await unlink(file).catch((err) => {
        if (err.code !== "ENOENT") throw err;
      });
    }
  }
  await Promise.all([
    save("subtitlesSrtPath", "subtitles.srt", formatSrtSubtitles(primaryCues), input.edited16x9),
    save("subtitles16x9SrtPath", "subtitles_16x9.srt", formatSrtSubtitles(cues16x9), input.edited16x9),
    save("subtitles9x16SrtPath", "subtitles_9x16.srt", formatSrtSubtitles(cues9x16), input.edited9x16),
    save("subtitlesVttPath", "subtitles.vtt", formatVttSubtitles(primaryCues), input.edited16x9),
  ]);
  return paths;
}
