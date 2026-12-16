import { mkdir, writeFile } from "node:fs/promises";
import { ensureWithinDirectory, sanitizeFilenameSafe } from "../security.js";
import type { BenchmarkVideoEntry } from "../types/core.js";

const YOUTUBE_SEARCH_BASE = "https://www.youtube.com/results?search_query=";
const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_SEARCH_HTML_CHARS = 12_000_000;
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;
const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

function isValidYouTubeVideoId(videoId: string): boolean {
  return YOUTUBE_VIDEO_ID_RE.test(videoId);
}

/**
 * Parses YouTube view-count strings such as `"634,083 views"`, `"1.4M views"`,
 * `"312K views"`, `"2.1B views"`, or `"980 watching"` into an integer view count.
 */
export function parseViewCountText(raw: string): number {
  if (!raw || typeof raw !== "string") return 0;
  const cleaned = raw.replace(/,/g, "").trim();
  if (!cleaned || /^no\s+views?$/i.test(cleaned)) return 0;

  const match = /(\d+(?:\.\d+)?)\s*([kmb])?\b/i.exec(cleaned);
  if (!match) return 0;

  const base = Number(match[1]);
  if (!Number.isFinite(base) || base < 0) return 0;

  const suffix = (match[2] ?? "").toLowerCase();
  const multiplier =
    suffix === "b"
      ? 1_000_000_000
      : suffix === "m"
        ? 1_000_000
        : suffix === "k"
          ? 1_000
          : 1;

  return Math.round(base * multiplier);
}

function readYouTubeText(node: unknown): string {
  if (!node) return "";
  if (typeof node === "string") return node.trim();
  if (typeof node !== "object") return "";

  const rec = node as Record<string, unknown>;
  if (typeof rec.simpleText === "string" && rec.simpleText.trim()) {
    return rec.simpleText.trim();
  }
  if (typeof rec.content === "string" && rec.content.trim()) {
    return rec.content.trim();
  }
  if (Array.isArray(rec.runs)) {
    const joined = rec.runs
      .map((r) =>
        r && typeof r === "object" && typeof (r as Record<string, unknown>).text === "string"
          ? String((r as Record<string, unknown>).text)
          : "",
      )
      .join("")
      .trim();
    if (joined) return joined;
  }
  const acc = rec.accessibility as Record<string, unknown> | undefined;
  const accData = acc?.accessibilityData as Record<string, unknown> | undefined;
  if (typeof accData?.label === "string" && accData.label.trim()) {
    return accData.label.trim();
  }
  return "";
}

function extractBalancedJsonObject(source: string, startIndex: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let objStart = -1;

  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) objStart = i;
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0 && objStart >= 0) {
        return source.slice(objStart, i + 1);
      }
    }
  }
  return null;
}

/**
 * Extracts `ytInitialData` JSON object embedded inside a YouTube search HTML page.
 */
export function extractYtInitialData(html: string): Record<string, unknown> | null {
  const markers = [
    "var ytInitialData =",
    'window["ytInitialData"] =',
    "ytInitialData =",
  ];

  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx < 0) continue;
    const braceIdx = html.indexOf("{", idx + marker.length);
    if (braceIdx < 0) continue;
    const jsonSlice = extractBalancedJsonObject(html, braceIdx);
    if (!jsonSlice) continue;
    try {
      const parsed = JSON.parse(jsonSlice);
      if (parsed && typeof parsed === "object") {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next marker
    }
  }
  return null;
}

function parseDurationSeconds(durationText: string): number | null {
  const match = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(durationText.trim());
  if (!match) return null;
  if (match[3] !== undefined) {
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

function parseVideoRenderer(raw: Record<string, unknown>): BenchmarkVideoEntry | null {
  const videoId = typeof raw.videoId === "string" ? raw.videoId.trim() : "";
  if (!videoId || !isValidYouTubeVideoId(videoId)) return null;

  const title = readYouTubeText(raw.title);
  if (!title) return null;

  const channel =
    readYouTubeText(raw.ownerText) ||
    readYouTubeText(raw.longBylineText) ||
    readYouTubeText(raw.shortBylineText) ||
    "Unknown Channel";

  const viewCountText =
    readYouTubeText(raw.viewCountText) || readYouTubeText(raw.shortViewCountText);
  const viewCount = parseViewCountText(viewCountText);
  const durationText = readYouTubeText(raw.lengthText) || "unknown";
  const publishedText = readYouTubeText(raw.publishedTimeText) || undefined;

  const nav = raw.navigationEndpoint as Record<string, unknown> | undefined;
  const cmdMeta = nav?.commandMetadata as Record<string, unknown> | undefined;
  const webMeta = cmdMeta?.webCommandMetadata as Record<string, unknown> | undefined;
  const webUrl = typeof webMeta?.url === "string" ? webMeta.url : "";

  const durSec = parseDurationSeconds(durationText);
  const isShort =
    webUrl.includes("/shorts/") ||
    Boolean(nav?.reelWatchEndpoint) ||
    (durSec !== null && durSec > 0 && durSec <= 61);

  return {
    videoId,
    url: isShort
      ? `https://www.youtube.com/shorts/${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`,
    title,
    channel,
    viewCount,
    viewCountText: viewCountText || `${viewCount.toLocaleString("en-US")} views`,
    durationText: isShort && durationText === "unknown" ? "SHORTS" : durationText,
    isShort,
    ...(publishedText ? { publishedText } : {}),
  };
}

function parseReelItemRenderer(raw: Record<string, unknown>): BenchmarkVideoEntry | null {
  const videoId = typeof raw.videoId === "string" ? raw.videoId.trim() : "";
  if (!videoId || !isValidYouTubeVideoId(videoId)) return null;

  const title = readYouTubeText(raw.headline) || readYouTubeText(raw.title);
  if (!title) return null;

  const viewCountText = readYouTubeText(raw.viewCountText);
  const viewCount = parseViewCountText(viewCountText);
  const channel =
    readYouTubeText(raw.shortBylineText) ||
    readYouTubeText(raw.ownerText) ||
    "YouTube Shorts";

  return {
    videoId,
    url: `https://www.youtube.com/shorts/${videoId}`,
    title,
    channel,
    viewCount,
    viewCountText: viewCountText || `${viewCount.toLocaleString("en-US")} views`,
    durationText: "SHORTS",
    isShort: true,
  };
}

function parseShortsLockupViewModel(raw: Record<string, unknown>): BenchmarkVideoEntry | null {
  const onTap = raw.onTap as Record<string, unknown> | undefined;
  const innertube = onTap?.innertubeCommand as Record<string, unknown> | undefined;
  const reelEndpoint = innertube?.reelWatchEndpoint as Record<string, unknown> | undefined;

  let videoId =
    typeof reelEndpoint?.videoId === "string" ? reelEndpoint.videoId.trim() : "";
  if (!videoId && typeof raw.entityId === "string") {
    const entityMatch = /shorts-shelf-item-([a-zA-Z0-9_-]{6,})/.exec(raw.entityId);
    if (entityMatch?.[1]) {
      videoId = entityMatch[1];
    }
  }
  if (!videoId || !isValidYouTubeVideoId(videoId)) return null;

  const overlay = raw.overlayMetadata as Record<string, unknown> | undefined;
  const primaryTitle = readYouTubeText(overlay?.primaryText);
  const secondaryViews = readYouTubeText(overlay?.secondaryText);
  const accessibilityText =
    typeof raw.accessibilityText === "string" ? raw.accessibilityText.trim() : "";

  const title = primaryTitle || accessibilityText.split(",")[0]?.trim() || "";
  if (!title) return null;

  const viewCountText = secondaryViews || accessibilityText;
  const viewCount = parseViewCountText(viewCountText);

  return {
    videoId,
    url: `https://www.youtube.com/shorts/${videoId}`,
    title,
    channel: "YouTube Shorts",
    viewCount,
    viewCountText: secondaryViews || `${viewCount.toLocaleString("en-US")} views`,
    durationText: "SHORTS",
    isShort: true,
  };
}

function collectYouTubeEntries(node: unknown, out: BenchmarkVideoEntry[]): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectYouTubeEntries(item, out);
    }
    return;
  }

  const rec = node as Record<string, unknown>;
  if (rec.videoRenderer && typeof rec.videoRenderer === "object") {
    const parsed = parseVideoRenderer(rec.videoRenderer as Record<string, unknown>);
    if (parsed) out.push(parsed);
  }
  if (rec.reelItemRenderer && typeof rec.reelItemRenderer === "object") {
    const parsed = parseReelItemRenderer(rec.reelItemRenderer as Record<string, unknown>);
    if (parsed) out.push(parsed);
  }
  if (rec.shortsLockupViewModel && typeof rec.shortsLockupViewModel === "object") {
    const parsed = parseShortsLockupViewModel(
      rec.shortsLockupViewModel as Record<string, unknown>,
    );
    if (parsed) out.push(parsed);
  }

  for (const val of Object.values(rec)) {
    if (val && typeof val === "object") {
      collectYouTubeEntries(val, out);
    }
  }
}

export interface DiscoverYouTubeVideosInput {
  topic: string;
  minViews?: number;
  maxResults?: number;
  thumbnailsDir?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Discovers high-performing YouTube long-form & Shorts videos across 4 topic facets,
 * filtering strictly to `viewCount >= (minViews ?? 250_000)`, deduplicating by `videoId`,
 * sorting descending by `viewCount`, and downloading up to 6 top thumbnails when `thumbnailsDir` is set.
 * Never throws on individual query or thumbnail download failures.
 */
export async function discoverHighPerformingYouTubeVideos(
  input: DiscoverYouTubeVideosInput,
): Promise<BenchmarkVideoEntry[]> {
  const topic = input.topic.trim();
  if (!topic) return [];

  const minViews = Math.max(0, Math.floor(input.minViews ?? 250_000));
  const maxResults = Math.max(1, Math.floor(input.maxResults ?? 20));
  const fetchFn = input.fetchImpl ?? globalThis.fetch;

  if (typeof fetchFn !== "function") {
    return [];
  }

  const queries = [
    topic,
    `${topic} highlights`,
    `${topic} showcase`,
    `${topic} shorts`,
  ];

  const collected: BenchmarkVideoEntry[] = [];

  await Promise.all(
    queries.map(async (query) => {
      try {
        const url = `${YOUTUBE_SEARCH_BASE}${encodeURIComponent(query)}`;
        const response = await fetchFn(url, {
          headers: {
            "user-agent": DEFAULT_USER_AGENT,
            "accept-language": "en-US,en;q=0.9",
            cookie: "CONSENT=YES+cb.20210328-17-p0.en+FX+917",
          },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!response.ok) return;
        const html = await response.text();
        if (html.length > MAX_SEARCH_HTML_CHARS) return;
        const initialData = extractYtInitialData(html);
        if (!initialData) return;
        collectYouTubeEntries(initialData, collected);
      } catch {
        // Never throw on a single search facet failure
      }
    }),
  );

  // Deduplicate by videoId, preferring richer metadata / higher view count
  const byId = new Map<string, BenchmarkVideoEntry>();
  for (const entry of collected) {
    if (entry.viewCount < minViews) continue;
    const existing = byId.get(entry.videoId);
    if (!existing) {
      byId.set(entry.videoId, entry);
      continue;
    }
    const existingGenericChannel =
      existing.channel === "Unknown Channel" || existing.channel === "YouTube Shorts";
    const candidateGenericChannel =
      entry.channel === "Unknown Channel" || entry.channel === "YouTube Shorts";

    if (
      entry.viewCount > existing.viewCount ||
      (entry.viewCount === existing.viewCount &&
        existingGenericChannel &&
        !candidateGenericChannel)
    ) {
      byId.set(entry.videoId, {
        ...existing,
        ...entry,
        channel:
          candidateGenericChannel && !existingGenericChannel
            ? existing.channel
            : entry.channel,
        publishedText: entry.publishedText ?? existing.publishedText,
      });
    }
  }

  const ranked = Array.from(byId.values())
    .sort((a, b) => {
      if (b.viewCount !== a.viewCount) return b.viewCount - a.viewCount;
      return a.videoId.localeCompare(b.videoId);
    })
    .slice(0, maxResults);

  if (input.thumbnailsDir && ranked.length > 0) {
    try {
      await mkdir(input.thumbnailsDir, { recursive: true });
    } catch {
      return ranked;
    }

    const topForThumbs = ranked.slice(0, 6);
    await Promise.all(
      topForThumbs.map(async (entry) => {
        try {
          if (!isValidYouTubeVideoId(entry.videoId)) return;
          const thumbUrl = `https://i.ytimg.com/vi/${encodeURIComponent(entry.videoId)}/hqdefault.jpg`;
          const res = await fetchFn(thumbUrl, {
            headers: { "user-agent": DEFAULT_USER_AGENT },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (!res.ok) return;
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length === 0 || buf.length > MAX_THUMBNAIL_BYTES) return;
          const safeFile = `${sanitizeFilenameSafe(entry.videoId, 32)}.jpg`;
          const dest = ensureWithinDirectory(input.thumbnailsDir!, safeFile);
          await writeFile(dest, buf);
          entry.thumbnailPath = dest;
        } catch {
          // Never throw on a single thumbnail download failure
        }
      }),
    );
  }

  return ranked;
}
