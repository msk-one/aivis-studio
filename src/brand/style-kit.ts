import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sanitizeOverlayHtml } from "../compiler/overlay-sanitizer.js";
import { ensureWithinDirectory } from "../security.js";
import type {
  BrandFontAsset,
  BrandStyleKit,
  EditBlueprint,
  ThemeTokens,
} from "../types/core.js";

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX3_RE = /^#[0-9a-fA-F]{3}$/;
const MAX_INLINE_SVG_BYTES = 24 * 1024;
const MAX_STYLE_TEXT_FILE_BYTES = 512 * 1024;
const MAX_EDITORIAL_GUIDELINES_CHARS = 2500;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "runs",
  ".hyperframes",
  "__pycache__",
]);

const VALID_DISPLAY_FONTS = new Set<ThemeTokens["displayFont"]>([
  "Anton",
  "Space Grotesk",
  "Inter",
]);
const VALID_BODY_FONTS = new Set<ThemeTokens["bodyFont"]>(["Inter", "Space Grotesk"]);
const VALID_CAPTION_STYLES = new Set<ThemeTokens["captionStyle"]>([
  "pill_karaoke",
  "kinetic_slam",
  "clean_highlight",
]);
const VALID_CAPTION_VARIANTS = new Set<NonNullable<BrandStyleKit["captions"]>["variant"]>([
  "themed_stroke",
  "glass_pill",
  "brand_card",
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeHex6(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (HEX6_RE.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (HEX3_RE.test(trimmed)) {
    const r = trimmed[1]!;
    const g = trimmed[2]!;
    const b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return undefined;
}

function normalizeDisplayFont(raw: unknown): ThemeTokens["displayFont"] | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").split(",")[0]?.trim().toLowerCase() ?? "";
  if (cleaned === "anton") return "Anton";
  if (cleaned === "space grotesk" || cleaned === "space-grotesk") return "Space Grotesk";
  if (cleaned === "inter") return "Inter";
  return undefined;
}

function normalizeBodyFont(raw: unknown): ThemeTokens["bodyFont"] | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").split(",")[0]?.trim().toLowerCase() ?? "";
  if (cleaned === "inter") return "Inter";
  if (cleaned === "space grotesk" || cleaned === "space-grotesk") return "Space Grotesk";
  return undefined;
}

function normalizeCaptionStyle(raw: unknown): ThemeTokens["captionStyle"] | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (VALID_CAPTION_STYLES.has(cleaned as ThemeTokens["captionStyle"])) {
    return cleaned as ThemeTokens["captionStyle"];
  }
  return undefined;
}

function normalizeCaptionVariant(
  raw: unknown,
): NonNullable<BrandStyleKit["captions"]>["variant"] | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (VALID_CAPTION_VARIANTS.has(cleaned as NonNullable<BrandStyleKit["captions"]>["variant"])) {
    return cleaned as NonNullable<BrandStyleKit["captions"]>["variant"];
  }
  return undefined;
}

function parseBoolValue(raw: unknown): boolean | undefined {
  if (typeof raw === "boolean") return raw;
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "true" || cleaned === "yes" || cleaned === "1") return true;
  if (cleaned === "false" || cleaned === "no" || cleaned === "0") return false;
  return undefined;
}

function parseNumberValue(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().replace(/(?:px|%)$/i, "");
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseSimpleYamlFrontmatter(markdown: string): {
  data: Record<string, unknown>;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown);
  if (!match) {
    return { data: {}, body: markdown };
  }

  const yamlText = match[1] ?? "";
  const body = match[2] ?? "";
  const data: Record<string, unknown> = {};
  let currentSection: string | null = null;

  for (const rawLine of yamlText.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;

    const indent = rawLine.length - rawLine.trimStart().length;
    const trimmed = rawLine.trim();
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;

    const key = trimmed.slice(0, colonIdx).trim();
    const rawVal = trimmed.slice(colonIdx + 1).trim();

    if (indent === 0) {
      if (!rawVal) {
        currentSection = key;
        if (typeof data[key] !== "object" || data[key] === null) {
          data[key] = {};
        }
      } else {
        currentSection = null;
        data[key] = parseYamlScalar(rawVal);
      }
    } else if (currentSection && typeof data[currentSection] === "object" && data[currentSection] !== null) {
      (data[currentSection] as Record<string, unknown>)[key] = parseYamlScalar(rawVal);
    }
  }

  return { data, body };
}

function parseYamlScalar(raw: string): unknown {
  // Strip inline comment only when outside quotes
  let cleaned = raw.trim();
  if (!cleaned.startsWith('"') && !cleaned.startsWith("'")) {
    const hashComment = cleaned.indexOf(" #");
    if (hashComment > 0) {
      cleaned = cleaned.slice(0, hashComment).trim();
    }
  }
  const unquoted = stripQuotes(cleaned);
  if (cleaned === unquoted) {
    const lower = cleaned.toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
    if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
      return Number(cleaned);
    }
  }
  return unquoted;
}

function walkFilesUpToDepth(rootDir: string, maxDepth = 2): string[] {
  const results: string[] = [];

  function visit(dir: string, depth: number): void {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    entries.sort((a, b) => a.localeCompare(b));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry);
      let lstat;
      try {
        lstat = lstatSync(fullPath);
      } catch {
        continue;
      }
      // Never follow symlinks inside untrusted brand kits to prevent host file disclosure.
      if (lstat.isSymbolicLink()) {
        continue;
      }
      let safePath: string;
      try {
        safePath = ensureWithinDirectory(rootDir, fullPath);
      } catch {
        continue;
      }
      if (lstat.isDirectory()) {
        if (depth < maxDepth && !IGNORED_DIRS.has(entry.toLowerCase())) {
          visit(safePath, depth + 1);
        }
      } else if (lstat.isFile()) {
        results.push(safePath);
      }
    }
  }

  visit(rootDir, 0);
  return results;
}

async function readBoundedTextFile(
  filePath: string,
  strictSingleFile: boolean,
): Promise<string | null> {
  const fileStat = statSync(filePath);
  if (fileStat.size > MAX_STYLE_TEXT_FILE_BYTES) {
    if (strictSingleFile) {
      throw new Error(
        `Brand style file "${filePath}" exceeds maximum allowed size (${MAX_STYLE_TEXT_FILE_BYTES} bytes).`,
      );
    }
    return null;
  }
  return readFile(filePath, "utf8");
}

function isSafeCssVarValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/https?:\/\/|javascript\s*:|expression\s*\(|-moz-binding|behavior\s*:|@import/i.test(trimmed)) {
    return false;
  }
  const urls = trimmed.matchAll(/url\s*\(\s*([^)]+)\s*\)/gi);
  for (const m of urls) {
    const target = stripQuotes(m[1] ?? "");
    if (!/^#[A-Za-z_][\w-]*$/.test(target)) return false;
  }
  return true;
}

function extractCssRootVariables(css: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rootRe = /:root\s*\{([\s\S]*?)\}/gi;
  let match: RegExpExecArray | null;
  while ((match = rootRe.exec(noComments)) !== null) {
    const body = match[1] ?? "";
    for (const decl of body.split(";")) {
      const trimmed = decl.trim();
      if (!trimmed.startsWith("--")) continue;
      const colon = trimmed.indexOf(":");
      if (colon <= 2) continue;
      const name = trimmed.slice(0, colon).trim();
      const val = trimmed.slice(colon + 1).trim();
      if (/^--[A-Za-z0-9_-]+$/.test(name) && isSafeCssVarValue(val)) {
        vars[name] = val;
      }
    }
  }
  return vars;
}

/**
 * Sanitizes brand CSS to be strictly offline-safe and non-destructive to HyperFrames root layout.
 * Strips `@import`, external `http(s)://` URLs, `expression()`, `position: fixed`,
 * `@font-face` (local fonts are emitted separately), and global `html`/`body`/`:root`/`#root` rules.
 */
function sanitizeBrandCss(rawCss: string): string {
  if (!rawCss || !rawCss.trim()) return "";

  let cleaned = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");
  cleaned = cleaned.replace(/@import\b[^;]*;?/gi, "");
  cleaned = cleaned.replace(/@(?:font-face|charset|namespace)\b[^{;]*(?:\{[\s\S]*?\}|;)/gi, "");

  const safeBlocks: string[] = [];
  const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;

  while ((match = ruleRe.exec(cleaned)) !== null) {
    const rawSelector = (match[1] ?? "").trim();
    const rawBody = (match[2] ?? "").trim();
    if (!rawSelector || !rawBody) continue;

    const keptSelectors = rawSelector
      .split(",")
      .map((s) => s.trim())
      .filter((s) => {
        if (!s || s.startsWith("@")) return false;
        if (/^(?:html|body|:root|#root|\*)\b/i.test(s)) return false;
        return /^[A-Za-z0-9_.\-#\s>+~:*[\]="']+$/.test(s);
      });

    if (keptSelectors.length === 0) continue;

    const safeDecls: string[] = [];
    for (const chunk of rawBody.split(";")) {
      const trimmed = chunk.trim();
      if (!trimmed) continue;
      const colon = trimmed.indexOf(":");
      if (colon <= 0) continue;
      const prop = trimmed.slice(0, colon).trim().toLowerCase();
      const val = trimmed.slice(colon + 1).trim();
      if (!prop || !val) continue;
      if (prop === "position" && /^fixed$/i.test(val)) continue;
      if (prop === "behavior" || prop === "-moz-binding") continue;
      if (/expression\s*\(|javascript\s*:|https?:\/\/|@import/i.test(val)) continue;
      if (/url\s*\(/i.test(val)) {
        let allSafeUrls = true;
        for (const m of val.matchAll(/url\s*\(\s*([^)]+)\s*\)/gi)) {
          const target = stripQuotes(m[1] ?? "");
          if (!/^#[A-Za-z_][\w-]*$/.test(target)) {
            allSafeUrls = false;
            break;
          }
        }
        if (!allSafeUrls) continue;
      }
      safeDecls.push(`${prop}: ${val}`);
    }

    if (safeDecls.length > 0) {
      safeBlocks.push(`${keptSelectors.join(", ")} { ${safeDecls.join("; ")}; }`);
    }
  }

  return safeBlocks.join("\n");
}

function applySemanticToken(
  rawKey: string,
  rawVal: unknown,
  target: BrandStyleKit["themeOverrides"],
  overwrite = false,
): void {
  const key = rawKey.toLowerCase().replace(/^--/, "").trim();
  const hex = normalizeHex6(rawVal);

  const setIfAllowed = <K extends keyof BrandStyleKit["themeOverrides"]>(
    field: K,
    val: BrandStyleKit["themeOverrides"][K] | undefined,
  ): void => {
    if (val === undefined) return;
    if (overwrite || target[field] === undefined) {
      target[field] = val;
    }
  };

  if (hex) {
    if (
      /(?:accent[-_]?bright|gold[-_]?bright|primary[-_]?bright|highlight|ember)/i.test(key)
    ) {
      setIfAllowed("accentBrightHex", hex);
      return;
    }
    if (/(?:muted[-_]?(?:ink|text|fg)|(?:ink|text)[-_]?muted|mutedhex)/i.test(key)) {
      setIfAllowed("mutedInkHex", hex);
      return;
    }
    if (/(?:border|stroke|divider|hairline)/i.test(key)) {
      setIfAllowed("borderHex", hex);
      return;
    }
    if (/(?:surface|card|panel|elevated)/i.test(key)) {
      setIfAllowed("surfaceHex", hex);
      return;
    }
    if (/(?:ground|background|(?:^|[-_])bg(?:$|[-_]))/i.test(key)) {
      setIfAllowed("groundHex", hex);
      return;
    }
    if (/(?:ink|foreground|(?:^|[-_])text(?:$|[-_]))/i.test(key)) {
      setIfAllowed("inkHex", hex);
      return;
    }
    if (/(?:accent|primary|gold|brand)/i.test(key)) {
      setIfAllowed("accentHex", hex);
      return;
    }
  }

  if (/(?:display[-_]?font|font[-_]?display|heading[-_]?font)/i.test(key)) {
    setIfAllowed("displayFont", normalizeDisplayFont(rawVal));
    return;
  }
  if (/(?:body[-_]?font|font[-_]?body|sans[-_]?font)/i.test(key)) {
    setIfAllowed("bodyFont", normalizeBodyFont(rawVal));
    return;
  }
  if (/(?:caption[-_]?style)/i.test(key)) {
    setIfAllowed("captionStyle", normalizeCaptionStyle(rawVal));
    return;
  }
  if (/vignette/i.test(key)) {
    const n = parseNumberValue(rawVal);
    if (n !== undefined) setIfAllowed("vignetteOpacity", clamp(n, 0, 0.85));
    return;
  }
  if (/grain/i.test(key)) {
    const n = parseNumberValue(rawVal);
    if (n !== undefined) setIfAllowed("grainOpacity", clamp(n, 0, 0.35));
    return;
  }
  if (/(?:card[-_]?radius|border[-_]?radius)/i.test(key)) {
    const n = parseNumberValue(rawVal);
    if (n !== undefined && n >= 0) setIfAllowed("cardRadiusPx", Math.round(n));
    return;
  }
  if (/(?:card[-_]?border[-_]?width|border[-_]?width)/i.test(key)) {
    const n = parseNumberValue(rawVal);
    if (n !== undefined && n >= 0) setIfAllowed("cardBorderWidthPx", Math.round(n));
  }
}

function flattenJsonTokens(
  obj: unknown,
  prefix = "",
  out: Array<{ key: string; value: unknown }> = [],
): Array<{ key: string; value: unknown }> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return out;
  }
  const record = obj as Record<string, unknown>;
  if ("$value" in record || "value" in record) {
    const leaf = "$value" in record ? record.$value : record.value;
    if (prefix) {
      out.push({ key: prefix, value: leaf });
    }
    return out;
  }
  for (const [k, v] of Object.entries(record)) {
    const nextKey = prefix ? `${prefix}-${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      flattenJsonTokens(v, nextKey, out);
    } else {
      out.push({ key: nextKey, value: v });
    }
  }
  return out;
}

function extractHexTokensFromMarkdownProse(
  body: string,
  target: BrandStyleKit["themeOverrides"],
): void {
  for (const line of body.split(/\r?\n/)) {
    const hexMatch = line.match(/#[0-9a-fA-F]{6}\b/);
    if (!hexMatch) continue;
    const hex = hexMatch[0]!.toUpperCase();
    const lower = line.toLowerCase();
    if (/(?:accent[-_\s]?bright|gold[-_\s]?bright|highlight|ember)/.test(lower)) {
      if (!target.accentBrightHex) target.accentBrightHex = hex;
    } else if (/(?:muted\s*(?:ink|text)|ink\s*muted)/.test(lower)) {
      if (!target.mutedInkHex) target.mutedInkHex = hex;
    } else if (/(?:border|stroke|divider)/.test(lower)) {
      if (!target.borderHex) target.borderHex = hex;
    } else if (/(?:surface|card|panel)/.test(lower)) {
      if (!target.surfaceHex) target.surfaceHex = hex;
    } else if (/(?:ground|background|\bbg\b)/.test(lower)) {
      if (!target.groundHex) target.groundHex = hex;
    } else if (/(?:ink|foreground|\btext\b)/.test(lower)) {
      if (!target.inkHex) target.inkHex = hex;
    } else if (/(?:accent|primary|gold)/.test(lower)) {
      if (!target.accentHex) target.accentHex = hex;
    }
  }
}

const BRAND_FONT_FORMATS: Readonly<Record<string, BrandFontAsset["format"]>> = {
  ".woff": "woff",
  ".woff2": "woff2",
  ".ttf": "truetype",
  ".otf": "opentype",
};

function inferFontAsset(filePath: string): BrandFontAsset | null {
  const ext = path.extname(filePath).toLowerCase();
  const format = BRAND_FONT_FORMATS[ext];
  if (!format) return null;

  const stem = path.basename(filePath, ext);
  const lower = stem.toLowerCase();
  const style: "normal" | "italic" = /italic|oblique/.test(lower) ? "italic" : "normal";

  let weight = "400";
  const numWeight = lower.match(/(?:^|[-_])(100|200|300|400|500|600|700|800|900)(?:$|[-_])/);
  if (numWeight?.[1]) {
    weight = numWeight[1];
  } else if (/black|heavy/.test(lower)) {
    weight = "900";
  } else if (/extrabold|ultrabold/.test(lower)) {
    weight = "800";
  } else if (/semibold|demibold/.test(lower)) {
    weight = "600";
  } else if (/bold/.test(lower)) {
    weight = "700";
  } else if (/medium/.test(lower)) {
    weight = "500";
  } else if (/extralight|ultralight/.test(lower)) {
    weight = "200";
  } else if (/light/.test(lower)) {
    weight = "300";
  } else if (/(?:^|[-_ ])thin(?:$|[-_ ])/.test(lower)) {
    weight = "100";
  }

  const rawFamily = stem
    .replace(/[-_](?:latin|cyrillic|greek|vietnamese)(?:[-_]ext)?/gi, "")
    .replace(
      /[-_](?:thin|extralight|ultralight|light|regular|normal|medium|semibold|demibold|bold|extrabold|ultrabold|black|heavy|italic|oblique|variable|100|200|300|400|500|600|700|800|900)\b/gi,
      "",
    )
    .replace(/[-_]+/g, " ")
    .trim();

  const family = rawFamily
    ? rawFamily
        .split(/\s+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
    : "BrandFont";

  return {
    family,
    weight,
    style,
    sourcePath: path.resolve(filePath),
    format,
  };
}

function scoreLogoCandidate(filePath: string): number {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(base);
  const isSvg = ext === ".svg";
  const isPng = ext === ".png";
  if (!isSvg && !isPng) return -1;

  let score = 0;
  if (base.includes("logo")) score += 40;
  else if (base.includes("mark") || base.includes("wordmark")) score += 30;
  else if (base.includes("crest") || base.includes("emblem")) score += 25;
  else if (base.includes("icon")) score += 20;
  else return -1;

  if (isSvg) score += 100;
  return score;
}

function sanitizeInlineSvg(rawSvg: string): string | undefined {
  const trimmed = rawSvg.trim();
  if (!/<svg\b/i.test(trimmed)) return undefined;
  if (/<script\b/i.test(trimmed)) return undefined;
  if (/\bon[a-z]+\s*=/i.test(trimmed)) return undefined;

  // Remove XML declaration, DOCTYPE, comments, and standard SVG XML namespace attrs
  // (HTML5 inline <svg> does not require xmlns and stripping keeps emitted HTML free of http:// strings).
  const cleaned = trimmed
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+xmlns(?::[a-z0-9_-]+)?\s*=\s*(?:"http:\/\/www\.w3\.org\/[^"]*"|'http:\/\/www\.w3\.org\/[^']*')/gi, "")
    .trim();

  if (
    /javascript\s*:|vbscript\s*:|data\s*:|https?:\/\/|<iframe\b|<object\b|<foreignObject\b|<embed\b|<use\b/i.test(
      cleaned,
    )
  ) {
    return undefined;
  }

  const sanitized = sanitizeOverlayHtml(cleaned).html.trim();
  return /^<svg\b[\s\S]*<\/svg>$/i.test(sanitized) ? sanitized : undefined;
}

function markdownPriority(filePath: string): number {
  const base = path.basename(filePath).toLowerCase();
  if (base === "brand.md") return 0;
  if (base === "design.md") return 1;
  if (base === "claude.md") return 2;
  if (base === "frame.md") return 3;
  return 10;
}

function cssPriority(filePath: string): number {
  const base = path.basename(filePath).toLowerCase();
  if (base === "tokens.css") return 0;
  if (base === "brand.css") return 1;
  if (base === "theme.css") return 2;
  return 10;
}

function jsonPriority(filePath: string): number {
  const base = path.basename(filePath).toLowerCase();
  if (base === "brand.json") return 0;
  if (base === "tokens.json") return 1;
  if (base === "design-tokens.json") return 2;
  return 10;
}

function extractHtmlStyleAndText(html: string): {
  title?: string;
  styles: string[];
  prose: string;
} {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch?.[1]?.replace(/\s+/g, " ").trim() || undefined;

  const styles: string[] = [];
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    if (m[1]) styles.push(m[1]);
  }

  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const rawBody = (bodyMatch?.[1] ?? html)
    .replace(/<(?:script|style|svg)\b[\s\S]*?<\/(?:script|style|svg)>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return { title, styles, prose: rawBody };
}

function applyStructuredConfigMap(
  record: Record<string, unknown>,
  state: {
    brandName?: string;
    watermarkTag?: string;
    themeOverrides: BrandStyleKit["themeOverrides"];
    captions: NonNullable<BrandStyleKit["captions"]>;
    proseSnippets: string[];
  },
  overwrite: boolean,
): void {
  const setBrand = (val: unknown) => {
    if (typeof val === "string" && val.trim() && (overwrite || !state.brandName)) {
      state.brandName = val.trim();
    }
  };
  const setTag = (val: unknown) => {
    if (typeof val === "string" && val.trim() && (overwrite || !state.watermarkTag)) {
      state.watermarkTag = val.trim();
    }
  };

  setBrand(record.brandName ?? record.brand ?? record.name);
  setTag(record.watermarkTag ?? record.tag ?? record.watermark);

  // Explicit theme keys
  const explicitThemeSources: Array<Record<string, unknown>> = [record];
  if (record.theme && typeof record.theme === "object" && !Array.isArray(record.theme)) {
    explicitThemeSources.push(record.theme as Record<string, unknown>);
  }
  if (
    record.themeOverrides &&
    typeof record.themeOverrides === "object" &&
    !Array.isArray(record.themeOverrides)
  ) {
    explicitThemeSources.push(record.themeOverrides as Record<string, unknown>);
  }
  if (record.colors && typeof record.colors === "object" && !Array.isArray(record.colors)) {
    explicitThemeSources.push(record.colors as Record<string, unknown>);
  }

  for (const src of explicitThemeSources) {
    for (const [k, v] of Object.entries(src)) {
      if (v === null || v === undefined || typeof v === "object") continue;
      applySemanticToken(k, v, state.themeOverrides, overwrite);
    }
  }

  // Captions config (flat or nested)
  const capObj =
    record.captions && typeof record.captions === "object" && !Array.isArray(record.captions)
      ? (record.captions as Record<string, unknown>)
      : undefined;

  const burn9 = parseBoolValue(capObj?.burnIn9x16 ?? record.burnIn9x16 ?? record.burnCaptions9x16);
  const burn16 = parseBoolValue(capObj?.burnIn16x9 ?? record.burnIn16x9 ?? record.burnCaptions16x9);
  const bottomPct = parseNumberValue(capObj?.verticalBottomPct ?? record.verticalBottomPct);
  const variant = normalizeCaptionVariant(
    capObj?.variant ?? record.captionVariant ?? record.captionsVariant,
  );

  if (burn9 !== undefined && (overwrite || state.captions.burnIn9x16 === undefined)) {
    state.captions.burnIn9x16 = burn9;
  }
  if (burn16 !== undefined && (overwrite || state.captions.burnIn16x9 === undefined)) {
    state.captions.burnIn16x9 = burn16;
  }
  if (bottomPct !== undefined && (overwrite || state.captions.verticalBottomPct === undefined)) {
    state.captions.verticalBottomPct = clamp(bottomPct, 10, 40);
  }
  if (variant !== undefined && (overwrite || state.captions.variant === undefined)) {
    state.captions.variant = variant;
  }

  const guidelines = record.editorialGuidelines ?? record.guidelines;
  if (typeof guidelines === "string" && guidelines.trim()) {
    state.proseSnippets.push(guidelines.trim());
  }
}

function buildPaletteSummaryLine(
  brandName: string,
  watermarkTag: string | undefined,
  themeOverrides: BrandStyleKit["themeOverrides"],
): string {
  const paletteParts: string[] = [];
  if (themeOverrides.groundHex) paletteParts.push(`ground=${themeOverrides.groundHex}`);
  if (themeOverrides.surfaceHex) paletteParts.push(`surface=${themeOverrides.surfaceHex}`);
  if (themeOverrides.inkHex) paletteParts.push(`ink=${themeOverrides.inkHex}`);
  if (themeOverrides.accentHex) paletteParts.push(`accent=${themeOverrides.accentHex}`);
  if (themeOverrides.accentBrightHex) {
    paletteParts.push(`accentBright=${themeOverrides.accentBrightHex}`);
  }
  if (themeOverrides.borderHex) paletteParts.push(`border=${themeOverrides.borderHex}`);

  const fontParts: string[] = [];
  if (themeOverrides.displayFont) fontParts.push(`display="${themeOverrides.displayFont}"`);
  if (themeOverrides.bodyFont) fontParts.push(`body="${themeOverrides.bodyFont}"`);

  const segments = [`Brand: ${brandName}`];
  if (watermarkTag) segments.push(`Tag: ${watermarkTag}`);
  if (paletteParts.length > 0) segments.push(`Locked Palette: ${paletteParts.join(", ")}`);
  if (fontParts.length > 0) segments.push(`Typography: ${fontParts.join(", ")}`);
  return segments.join(" | ");
}

/**
 * Loads a Brand Style Kit from either a directory (e.g. exported from Claude Design / Claude Code)
 * or a single `.md`, `.css`, `.html`, or `.json` file.
 */
export async function loadBrandStyleKit(stylePath: string): Promise<BrandStyleKit> {
  const absPath = path.resolve(stylePath);
  if (!existsSync(absPath)) {
    throw new Error(`Brand style kit path does not exist: ${absPath}`);
  }

  const stat = statSync(absPath);
  const allFiles = stat.isDirectory() ? walkFilesUpToDepth(absPath, 2) : [absPath];

  const mdFiles = allFiles
    .filter((f) => path.extname(f).toLowerCase() === ".md")
    .sort((a, b) => markdownPriority(a) - markdownPriority(b) || a.localeCompare(b));
  const cssFiles = allFiles
    .filter((f) => path.extname(f).toLowerCase() === ".css")
    .sort((a, b) => cssPriority(a) - cssPriority(b) || a.localeCompare(b));
  const htmlFiles = allFiles
    .filter((f) => {
      const ext = path.extname(f).toLowerCase();
      return ext === ".html" || ext === ".htm";
    })
    .sort((a, b) => a.localeCompare(b));
  const jsonFiles = allFiles
    .filter((f) => path.extname(f).toLowerCase() === ".json")
    .sort((a, b) => jsonPriority(a) - jsonPriority(b) || a.localeCompare(b));

  const fonts: BrandFontAsset[] = [];
  for (const f of allFiles) {
    const asset = inferFontAsset(f);
    if (asset) fonts.push(asset);
  }

  const logoCandidates = allFiles
    .map((f) => ({ filePath: f, score: scoreLogoCandidate(f) }))
    .filter((c) => c.score >= 0)
    .sort((a, b) => b.score - a.score || a.filePath.localeCompare(b.filePath));

  let logoAssetPath: string | undefined;
  let inlineLogoSvg: string | undefined;
  if (logoCandidates.length > 0) {
    logoAssetPath = path.resolve(logoCandidates[0]!.filePath);
    if (path.extname(logoAssetPath).toLowerCase() === ".svg") {
      const sizeBytes = statSync(logoAssetPath).size;
      if (sizeBytes <= MAX_INLINE_SVG_BYTES) {
        const rawSvg = await readFile(logoAssetPath, "utf8");
        inlineLogoSvg = sanitizeInlineSvg(rawSvg);
      }
    }
  }

  const cssVariables: Record<string, string> = {};
  const sanitizedCssParts: string[] = [];
  const state: {
    brandName?: string;
    watermarkTag?: string;
    themeOverrides: BrandStyleKit["themeOverrides"];
    captions: NonNullable<BrandStyleKit["captions"]>;
    proseSnippets: string[];
  } = {
    themeOverrides: {},
    captions: {},
    proseSnippets: [],
  };

  // 1. Parse Markdown files (frontmatter gets highest priority; prose collected for guidelines).
  const markdownBodies: string[] = [];
  for (const mdFile of mdFiles) {
    const raw = await readBoundedTextFile(mdFile, !stat.isDirectory());
    if (raw === null) continue;
    const { data, body } = parseSimpleYamlFrontmatter(raw);
    if (Object.keys(data).length > 0) {
      applyStructuredConfigMap(data, state, false);
    }
    const trimmedBody = body.trim();
    if (trimmedBody) {
      markdownBodies.push(trimmedBody);
      state.proseSnippets.push(trimmedBody);
    }
  }

  // 2. Parse JSON token / brand files.
  for (const jsonFile of jsonFiles) {
    const raw = await readBoundedTextFile(jsonFile, !stat.isDirectory());
    if (raw === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      if (!stat.isDirectory()) {
        throw new Error(
          `Failed to parse brand JSON file ${jsonFile}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      continue;
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      applyStructuredConfigMap(record, state, false);

      // Also scan nested W3C / design token trees.
      for (const { key, value } of flattenJsonTokens(record)) {
        applySemanticToken(key, value, state.themeOverrides, false);
        if (typeof value === "string" && isSafeCssVarValue(value)) {
          const cssVarName = key.startsWith("--")
            ? key
            : `--${key.toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}`;
          if (!(cssVarName in cssVariables) && /^--[a-z0-9_-]+$/i.test(cssVarName)) {
            cssVariables[cssVarName] = value.trim();
          }
        }
      }
    }
  }

  // 3. Parse CSS files and <style> blocks inside HTML files.
  const rawCssBlocks: string[] = [];
  let htmlFallbackTitle: string | undefined;
  const htmlProseBlocks: string[] = [];

  for (const cssFile of cssFiles) {
    const raw = await readBoundedTextFile(cssFile, !stat.isDirectory());
    if (raw !== null) rawCssBlocks.push(raw);
  }

  for (const htmlFile of htmlFiles) {
    const raw = await readBoundedTextFile(htmlFile, !stat.isDirectory());
    if (raw === null) continue;
    const extracted = extractHtmlStyleAndText(raw);
    if (!htmlFallbackTitle && extracted.title) {
      htmlFallbackTitle = extracted.title;
    }
    rawCssBlocks.push(...extracted.styles);
    if (extracted.prose) {
      htmlProseBlocks.push(extracted.prose);
    }
  }

  for (const rawCss of rawCssBlocks) {
    const vars = extractCssRootVariables(rawCss);
    for (const [k, v] of Object.entries(vars)) {
      cssVariables[k] = v;
      applySemanticToken(k, v, state.themeOverrides, false);
    }
    const safeCss = sanitizeBrandCss(rawCss);
    if (safeCss) {
      sanitizedCssParts.push(safeCss);
    }
  }

  // 4. Lowest-priority fallback: hex tokens inside Markdown prose.
  for (const body of markdownBodies) {
    extractHexTokensFromMarkdownProse(body, state.themeOverrides);
  }

  // Fallback brandName from HTML <title> or folder/file basename.
  const fallbackBase = stat.isDirectory()
    ? path.basename(absPath)
    : path.basename(absPath, path.extname(absPath));
  const brandName = state.brandName || htmlFallbackTitle || fallbackBase || "Brand";
  const watermarkTag = state.watermarkTag || (brandName.length <= 16 ? brandName : undefined);

  // Assemble concise editorial guidelines capped around 2500 chars.
  const paletteHeader = buildPaletteSummaryLine(brandName, watermarkTag, state.themeOverrides);
  const proseCombined =
    state.proseSnippets.length > 0
      ? state.proseSnippets.join("\n\n")
      : htmlProseBlocks.join("\n\n");
  const fullGuidelines = proseCombined
    ? `${paletteHeader}\n\n${proseCombined.trim()}`
    : paletteHeader;
  const editorialGuidelines =
    fullGuidelines.length > MAX_EDITORIAL_GUIDELINES_CHARS
      ? `${fullGuidelines.slice(0, MAX_EDITORIAL_GUIDELINES_CHARS - 3).trimEnd()}...`
      : fullGuidelines;

  const hasCaptionConfig = Object.values(state.captions).some((v) => v !== undefined);

  return {
    brandName,
    sourcePath: absPath,
    themeOverrides: state.themeOverrides,
    cssVariables,
    customBrandCss: sanitizedCssParts.join("\n"),
    fonts,
    logoAssetPath,
    inlineLogoSvg,
    watermarkTag,
    captions: hasCaptionConfig ? state.captions : undefined,
    editorialGuidelines,
  };
}

/**
 * Immutably merges `brandKit.themeOverrides` onto `blueprint.theme`.
 */
export function applyBrandKitToBlueprint(
  blueprint: EditBlueprint,
  brandKit: BrandStyleKit,
): EditBlueprint {
  const ov = brandKit.themeOverrides;
  const nextTheme: ThemeTokens = {
    ...blueprint.theme,
    groundHex: normalizeHex6(ov.groundHex) ?? blueprint.theme.groundHex,
    surfaceHex: normalizeHex6(ov.surfaceHex) ?? blueprint.theme.surfaceHex,
    inkHex: normalizeHex6(ov.inkHex) ?? blueprint.theme.inkHex,
    accentHex: normalizeHex6(ov.accentHex) ?? blueprint.theme.accentHex,
    accentBrightHex: normalizeHex6(ov.accentBrightHex) ?? blueprint.theme.accentBrightHex,
    displayFont:
      ov.displayFont && VALID_DISPLAY_FONTS.has(ov.displayFont)
        ? ov.displayFont
        : blueprint.theme.displayFont,
    bodyFont:
      ov.bodyFont && VALID_BODY_FONTS.has(ov.bodyFont) ? ov.bodyFont : blueprint.theme.bodyFont,
    captionStyle:
      ov.captionStyle && VALID_CAPTION_STYLES.has(ov.captionStyle)
        ? ov.captionStyle
        : blueprint.theme.captionStyle,
    vignetteOpacity:
      typeof ov.vignetteOpacity === "number" && Number.isFinite(ov.vignetteOpacity)
        ? clamp(ov.vignetteOpacity, 0, 0.85)
        : blueprint.theme.vignetteOpacity,
    grainOpacity:
      typeof ov.grainOpacity === "number" && Number.isFinite(ov.grainOpacity)
        ? clamp(ov.grainOpacity, 0, 0.35)
        : blueprint.theme.grainOpacity,
  };

  return {
    ...blueprint,
    theme: nextTheme,
    outroCta: { ...blueprint.outroCta },
    scenes: blueprint.scenes.map((s) => ({
      ...s,
      transitionOut: { ...s.transitionOut },
    })),
    voiceoverSegments: blueprint.voiceoverSegments.map((v) => ({ ...v })),
    heroOverlays: blueprint.heroOverlays.map((o) => ({ ...o })),
    graphicBadges: blueprint.graphicBadges.map((b) => ({ ...b })),
  };
}

/**
 * Formats a concise multi-line summary of a loaded BrandStyleKit for CLI logs and Director prompts.
 */
export function formatBrandKitSummary(brandKit: BrandStyleKit): string {
  const ov = brandKit.themeOverrides;
  const paletteEntries = [
    ov.groundHex ? `ground=${ov.groundHex}` : null,
    ov.surfaceHex ? `surface=${ov.surfaceHex}` : null,
    ov.inkHex ? `ink=${ov.inkHex}` : null,
    ov.accentHex ? `accent=${ov.accentHex}` : null,
    ov.accentBrightHex ? `accentBright=${ov.accentBrightHex}` : null,
    ov.borderHex ? `border=${ov.borderHex}` : null,
  ].filter(Boolean);

  const lines = [
    `Brand Style Kit: ${brandKit.brandName}${brandKit.watermarkTag ? ` (${brandKit.watermarkTag})` : ""}`,
    `Source: ${brandKit.sourcePath}`,
    `Palette: ${paletteEntries.length > 0 ? paletteEntries.join(", ") : "default"}`,
    `Typography: display=${ov.displayFont ?? "inherit"}, body=${ov.bodyFont ?? "inherit"}, customFonts=${brandKit.fonts.length}`,
    `Assets: logo=${brandKit.inlineLogoSvg ? "inline-svg" : brandKit.logoAssetPath ? path.basename(brandKit.logoAssetPath) : "none"}, cssVars=${Object.keys(brandKit.cssVariables).length}`,
  ];

  if (brandKit.captions) {
    lines.push(
      `Captions: 9x16=${brandKit.captions.burnIn9x16 ?? true}, 16x9=${brandKit.captions.burnIn16x9 ?? false}, variant=${brandKit.captions.variant ?? "default"}, bottomPct=${brandKit.captions.verticalBottomPct ?? 20}%`,
    );
  }

  return lines.join("\n");
}
