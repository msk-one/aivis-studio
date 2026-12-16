import type { HeroOverlaySpec } from "../types/core.js";

export interface SanitizationResult {
  html: string;
  strippedReasons: string[];
}

export interface CssSanitizationResult {
  css: string;
  strippedReasons: string[];
}

export interface SanitizedHeroOverlay {
  customHtml: string;
  customCss: string;
  strippedReasons: string[];
}

/**
 * Strict allowlist of safe presentation HTML & SVG tags for Director-authored overlays.
 * Maps lowercase tag name -> canonical output tag name (preserving SVG camelCase).
 */
const ALLOWED_TAGS = new Map<string, string>([
  ["div", "div"],
  ["span", "span"],
  ["p", "p"],
  ["h1", "h1"],
  ["h2", "h2"],
  ["h3", "h3"],
  ["strong", "strong"],
  ["em", "em"],
  ["small", "small"],
  ["br", "br"],
  ["svg", "svg"],
  ["g", "g"],
  ["path", "path"],
  ["rect", "rect"],
  ["circle", "circle"],
  ["ellipse", "ellipse"],
  ["line", "line"],
  ["polyline", "polyline"],
  ["polygon", "polygon"],
  ["text", "text"],
  ["tspan", "tspan"],
  ["defs", "defs"],
  ["lineargradient", "linearGradient"],
  ["radialgradient", "radialGradient"],
  ["stop", "stop"],
  ["clippath", "clipPath"],
]);

/** Container tags whose entire inner body must be removed along with the tag. */
const DROP_WITH_CONTENT_TAGS = [
  "script",
  "style",
  "iframe",
  "object",
  "foreignobject",
  "noscript",
  "template",
  "textarea",
];

const VOID_TAGS = new Set(["br", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "stop"]);

/** Strict allowlist of safe HTML/SVG attributes. */
const ALLOWED_ATTRS = new Map<string, string>([
  ["class", "class"],
  ["id", "id"],
  ["role", "role"],
  ["aria-hidden", "aria-hidden"],
  ["data-role", "data-role"],
  ["style", "style"],
  ["viewbox", "viewBox"],
  ["width", "width"],
  ["height", "height"],
  ["fill", "fill"],
  ["fill-opacity", "fill-opacity"],
  ["stroke", "stroke"],
  ["stroke-width", "stroke-width"],
  ["stroke-linecap", "stroke-linecap"],
  ["stroke-linejoin", "stroke-linejoin"],
  ["stroke-dasharray", "stroke-dasharray"],
  ["stroke-dashoffset", "stroke-dashoffset"],
  ["stroke-opacity", "stroke-opacity"],
  ["opacity", "opacity"],
  ["d", "d"],
  ["x", "x"],
  ["y", "y"],
  ["x1", "x1"],
  ["y1", "y1"],
  ["x2", "x2"],
  ["y2", "y2"],
  ["cx", "cx"],
  ["cy", "cy"],
  ["r", "r"],
  ["rx", "rx"],
  ["ry", "ry"],
  ["points", "points"],
  ["offset", "offset"],
  ["stop-color", "stop-color"],
  ["stop-opacity", "stop-opacity"],
  ["gradientunits", "gradientUnits"],
  ["clip-path", "clip-path"],
  ["text-anchor", "text-anchor"],
  ["dominant-baseline", "dominant-baseline"],
  ["font-size", "font-size"],
  ["font-weight", "font-weight"],
  ["letter-spacing", "letter-spacing"],
  ["preserveaspectratio", "preserveAspectRatio"],
]);

/** Patterns banned anywhere in attribute values, CSS values, or leaked script text. */
const FORBIDDEN_URL_RE = /(?:javascript|vbscript|data|https?)\s*:|(?<![a-z0-9_])\/\//i;
const FORBIDDEN_RUNTIME_RE =
  /\b(?:fetch\s*\(|XMLHttpRequest|WebSocket|Math\.random\s*\(|eval\s*\(|Function\s*\(|document\.cookie|window\.location)|\.(?:play\s*\(|currentTime\b)/i;

const ALLOWED_CSS_PROPERTIES = new Set([
  "display",
  "flex-direction",
  "flex-wrap",
  "align-items",
  "justify-content",
  "gap",
  "row-gap",
  "column-gap",
  "grid-template-columns",
  "grid-template-rows",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "z-index",
  "width",
  "max-width",
  "min-width",
  "min-inline-size",
  "max-inline-size",
  "min-block-size",
  "max-block-size",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "padding-inline",
  "padding-block",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-radius",
  "border-color",
  "border-width",
  "border-style",
  "background",
  "background-color",
  "color",
  "opacity",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-transform",
  "text-shadow",
  "text-wrap",
  "overflow-wrap",
  "word-break",
  "box-shadow",
  "box-sizing",
  "overflow",
  "fill",
  "stroke",
  "stroke-width",
]);

function escapeAttrValue(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function isSafeCssValue(prop: string, value: string, reasons: string[]): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/expression\s*\(|-moz-binding|behavior\s*:|@import|javascript\s*:/i.test(trimmed)) {
    reasons.push(`Stripped unsafe CSS value on "${prop}"`);
    return false;
  }
  if (FORBIDDEN_RUNTIME_RE.test(trimmed)) {
    reasons.push(`Stripped forbidden runtime token in CSS "${prop}"`);
    return false;
  }
  // Allow url(#localId) only; reject any external/data/javascript url(...).
  const urlMatches = trimmed.matchAll(/url\s*\(\s*([^)]+)\s*\)/gi);
  for (const m of urlMatches) {
    const rawTarget = (m[1] ?? "").trim().replace(/^["']|["']$/g, "");
    if (!/^#[A-Za-z_][\w-]*$/.test(rawTarget)) {
      reasons.push(`Stripped unsafe CSS url() on "${prop}"`);
      return false;
    }
  }
  if (FORBIDDEN_URL_RE.test(trimmed)) {
    reasons.push(`Stripped forbidden URL scheme in CSS "${prop}"`);
    return false;
  }
  // Disallow position: fixed inside overlays (must stay positioned inside composition stage).
  if (prop === "position" && /^fixed$/i.test(trimmed)) {
    reasons.push('Stripped disallowed "position: fixed" in overlay CSS');
    return false;
  }
  return true;
}

function sanitizeCssDeclarations(rawDecls: string, reasons: string[]): string {
  const safeDecls: string[] = [];
  for (const chunk of rawDecls.split(";")) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const val = trimmed.slice(colon + 1).trim();
    if (!ALLOWED_CSS_PROPERTIES.has(prop)) {
      reasons.push(`Stripped non-allowlisted CSS property "${prop}"`);
      continue;
    }
    if (!isSafeCssValue(prop, val, reasons)) continue;
    safeDecls.push(`${prop}: ${val}`);
  }
  return safeDecls.join("; ");
}

function sanitizeAttribute(
  rawName: string,
  rawValue: string,
  reasons: string[],
): string | null {
  const lowerName = rawName.toLowerCase();
  if (lowerName.startsWith("on")) {
    reasons.push(`Stripped event handler attribute "${rawName}"`);
    return null;
  }
  if (lowerName === "src" || lowerName === "href" || lowerName === "xlink:href" || lowerName === "srcdoc") {
    reasons.push(`Stripped forbidden URL attribute "${rawName}"`);
    return null;
  }
  const canonicalName = ALLOWED_ATTRS.get(lowerName);
  if (!canonicalName) {
    reasons.push(`Stripped non-allowlisted attribute "${rawName}"`);
    return null;
  }

  const decoded = rawValue.replace(/&#x([0-9a-f]+);?/gi, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16)),
  ).replace(/&#(\d+);?/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));

  if (FORBIDDEN_RUNTIME_RE.test(decoded)) {
    reasons.push(`Stripped forbidden runtime token in attribute "${rawName}"`);
    return null;
  }

  if (lowerName === "style") {
    const safeStyle = sanitizeCssDeclarations(decoded, reasons);
    return safeStyle ? `style="${escapeAttrValue(safeStyle)}"` : null;
  }

  if (lowerName === "id") {
    const safeId = decoded.trim().replace(/[^A-Za-z0-9_-]/g, "");
    if (!safeId) return null;
    return `id="ov-${escapeAttrValue(safeId)}"`;
  }

  // Allow url(#id) for fill/stroke/clip-path, block any other URL scheme.
  if (FORBIDDEN_URL_RE.test(decoded)) {
    reasons.push(`Stripped unsafe URL in attribute "${rawName}"`);
    return null;
  }
  const urlMatches = decoded.matchAll(/url\s*\(\s*([^)]+)\s*\)/gi);
  for (const m of urlMatches) {
    const target = (m[1] ?? "").trim().replace(/^["']|["']$/g, "");
    if (!/^#[A-Za-z_][\w-]*$/.test(target)) {
      reasons.push(`Stripped non-fragment url() in attribute "${rawName}"`);
      return null;
    }
  }

  return `${canonicalName}="${escapeAttrValue(decoded.trim())}"`;
}

/**
 * Sanitizes a Director-authored HTML/SVG fragment using a strict tag & attribute allowlist.
 * Guarantees zero script execution, zero network URLs, zero non-deterministic JS, and balanced tags.
 */
export function sanitizeOverlayHtml(rawHtml: string): SanitizationResult {
  const strippedReasons: string[] = [];
  if (!rawHtml || !rawHtml.trim()) {
    return { html: "", strippedReasons };
  }

  // 1. Strip HTML comments.
  let working = rawHtml.replace(/<!--[\s\S]*?-->/g, "");

  // 2. Strip dangerous container elements along with their inner content.
  for (const tag of DROP_WITH_CONTENT_TAGS) {
    const pairedRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
    working = working.replace(pairedRe, () => {
      strippedReasons.push(`Stripped forbidden <${tag}> block`);
      return "";
    });
    const unclosedRe = new RegExp(`<${tag}\\b(?![^>]*\\/\\s*>)[^>]*>[\\s\\S]*$`, "gi");
    working = working.replace(unclosedRe, () => {
      strippedReasons.push(`Stripped unclosed forbidden <${tag}> block`);
      return "";
    });
  }

  // 3. Tokenize tags and text nodes strictly.
  const tokenRe = /<(\/?)([A-Za-z][A-Za-z0-9:-]*)([^>]*)>|([^<]+)/g;
  const output: string[] = [];
  const openStack: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(working)) !== null) {
    const [, isClose, rawTagName, rawAttrs = "", textNode] = match;
    if (textNode !== undefined) {
      let safeText = textNode;
      if (FORBIDDEN_RUNTIME_RE.test(safeText) || FORBIDDEN_URL_RE.test(safeText)) {
        strippedReasons.push("Stripped unsafe runtime/URL pattern from overlay text");
        safeText = safeText
          .replace(new RegExp(FORBIDDEN_RUNTIME_RE.source, "gi"), "")
          .replace(new RegExp(FORBIDDEN_URL_RE.source, "gi"), "");
      }
      output.push(safeText.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
      continue;
    }

    if (!rawTagName) continue;
    const lowerTag = rawTagName.toLowerCase();
    const canonicalTag = ALLOWED_TAGS.get(lowerTag);
    if (!canonicalTag) {
      strippedReasons.push(`Stripped disallowed tag <${rawTagName}>`);
      continue;
    }

    if (isClose) {
      const stackIdx = openStack.lastIndexOf(canonicalTag);
      if (stackIdx >= 0) {
        while (openStack.length > stackIdx) {
          const popped = openStack.pop()!;
          output.push(`</${popped}>`);
        }
      }
      continue;
    }

    const selfClosing = /\/\s*$/.test(rawAttrs) || VOID_TAGS.has(lowerTag);
    const cleanedAttrSource = rawAttrs.replace(/\/\s*$/, "");
    const safeAttrs: string[] = [];
    const attrRe = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(cleanedAttrSource)) !== null) {
      const attrName = attrMatch[1];
      if (!attrName) continue;
      const attrVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
      const sanitized = sanitizeAttribute(attrName, attrVal, strippedReasons);
      if (sanitized) safeAttrs.push(sanitized);
    }

    const attrStr = safeAttrs.length > 0 ? ` ${safeAttrs.join(" ")}` : "";
    if (selfClosing) {
      if (lowerTag === "br") {
        output.push("<br>");
      } else {
        output.push(`<${canonicalTag}${attrStr} />`);
      }
    } else {
      output.push(`<${canonicalTag}${attrStr}>`);
      openStack.push(canonicalTag);
    }
  }

  // Close any remaining open allowlisted tags so emitted HTML is always well-formed.
  while (openStack.length > 0) {
    output.push(`</${openStack.pop()!}>`);
  }

  return {
    html: output.join("").trim(),
    strippedReasons,
  };
}

/**
 * Sanitizes and scopes Director-authored CSS strictly under `scopeSelector`.
 * Strips `@import`, `@font-face`, external `url(...)`, `expression()`, and non-allowlisted properties.
 */
export function sanitizeOverlayCss(rawCss: string, scopeSelector: string): CssSanitizationResult {
  const strippedReasons: string[] = [];
  if (!rawCss || !rawCss.trim()) {
    return { css: "", strippedReasons };
  }

  // Strip comments and at-rules (@import, @charset, @font-face, @media, @keyframes, etc.).
  let cleaned = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");
  cleaned = cleaned.replace(/@import\b[^;]*;?/gi, () => {
    strippedReasons.push("Stripped forbidden @import rule");
    return "";
  });
  cleaned = cleaned.replace(/@(?:font-face|charset|namespace|keyframes|media|supports)\b[^{;]*(?:\{[\s\S]*?\}|;)/gi, (m) => {
    strippedReasons.push(`Stripped disallowed at-rule ${m.slice(0, 20).trim()}`);
    return "";
  });

  const safeRules: string[] = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;

  while ((match = ruleRe.exec(cleaned)) !== null) {
    const rawSelectorList = (match[1] ?? "").trim();
    const rawBody = (match[2] ?? "").trim();
    if (!rawSelectorList || !rawBody) continue;

    const scopedSelectors = rawSelectorList
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.startsWith("@"))
      .map((sel) => {
        // Reject global html/body/#root overrides.
        if (/^(?:html|body|:root|#root)\b/i.test(sel)) {
          strippedReasons.push(`Stripped global selector "${sel}"`);
          return null;
        }
        // Only allow simple safe selector characters.
        if (!/^[A-Za-z0-9_.\-#\s>+~:*[\]="']+$/.test(sel)) {
          strippedReasons.push(`Stripped unsafe selector "${sel}"`);
          return null;
        }
        return `${scopeSelector} ${sel}`;
      })
      .filter((s): s is string => s !== null);

    if (scopedSelectors.length === 0) continue;

    const safeDecls = sanitizeCssDeclarations(rawBody, strippedReasons);
    if (!safeDecls) continue;

    safeRules.push(`${scopedSelectors.join(", ")} { ${safeDecls}; }`);
  }

  return {
    css: safeRules.join("\n"),
    strippedReasons,
  };
}

export function sanitizeHeroOverlay(
  overlay: HeroOverlaySpec,
  scopeSelector: string,
): SanitizedHeroOverlay {
  const htmlRes = sanitizeOverlayHtml(overlay.customHtmlFragment ?? "");
  const cssRes = sanitizeOverlayCss(overlay.customCss ?? "", scopeSelector);
  return {
    customHtml: htmlRes.html,
    customCss: cssRes.css,
    strippedReasons: [...htmlRes.strippedReasons, ...cssRes.strippedReasons],
  };
}
