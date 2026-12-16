import fs from "node:fs";
import path from "node:path";

const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  // Google / Gemini API keys
  { pattern: /\bAIza[A-Za-z0-9_-]{20,}\b/g, replacement: "[REDACTED_GOOGLE_KEY]" },
  // Anthropic API keys (must precede generic sk- rule)
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_ANTHROPIC_KEY]" },
  // OpenAI & generic sk- keys (including sk-proj-, sk-svcacct-, etc.)
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_SK_KEY]" },
  // ElevenLabs API keys (sk_<hex> or xi-api-key header)
  { pattern: /\bsk_[A-Za-z0-9]{20,}\b/g, replacement: "[REDACTED_ELEVENLABS_KEY]" },
  {
    pattern: /(xi-api-key\s*[:=]\s*)[^\s"',;&]+/gi,
    replacement: "$1[REDACTED_ELEVENLABS_KEY]",
  },
  // Authorization Bearer tokens
  {
    pattern: /(Authorization\s*[:=]\s*Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: "$1[REDACTED_BEARER]",
  },
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}\b/gi,
    replacement: "$1[REDACTED_BEARER]",
  },
  // Google API key headers & query strings
  {
    pattern: /(x-goog-api-key\s*[:=]\s*)[^\s"',;&]+/gi,
    replacement: "$1[REDACTED_GOOGLE_KEY]",
  },
  {
    pattern: /(x-api-key\s*[:=]\s*)[^\s"',;&]+/gi,
    replacement: "$1[REDACTED_API_KEY]",
  },
  {
    pattern: /([?&](?:key|api_key|apikey)=)[^&\s"']+/gi,
    replacement: "$1[REDACTED_API_KEY]",
  },
];

const WINDOWS_RESERVED_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function escapeRegexLiteral(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Scrubs known API key formats, Bearer tokens, key headers, and caller-provided secret strings.
 */
export function redactSecrets(text: string, extraSecrets?: string[]): string {
  let scrubbed = text;

  if (extraSecrets && extraSecrets.length > 0) {
    const sorted = [...extraSecrets]
      .filter((s): s is string => typeof s === "string" && s.length >= 4)
      .sort((a, b) => b.length - a.length);
    for (const secret of sorted) {
      scrubbed = scrubbed.replace(new RegExp(escapeRegexLiteral(secret), "g"), "[REDACTED_SECRET]");
    }
  }

  for (const { pattern, replacement } of SECRET_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, replacement);
  }

  return scrubbed;
}

function isSameOrChildPath(baseResolved: string, targetResolved: string): boolean {
  const rel = path.relative(baseResolved, targetResolved);
  if (rel === "") {
    return true;
  }
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

function resolveRealPathOrNearestExisting(p: string): string {
  const resolved = path.resolve(p);
  if (fs.existsSync(resolved)) {
    return fs.realpathSync(resolved);
  }
  // Walk up to the nearest existing ancestor so symlinks in existing parents are resolved.
  const trailingSegments: string[] = [];
  let cursor = resolved;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
    trailingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realAncestor = fs.realpathSync(cursor);
  return path.join(realAncestor, ...trailingSegments);
}

/**
 * Resolves `targetPath` relative to `baseDir`, rejecting path traversal (`..`),
 * cross-drive escapes, and symlinks resolving outside `baseDir`.
 */
export function ensureWithinDirectory(baseDir: string, targetPath: string): string {
  if (!baseDir || typeof baseDir !== "string") {
    throw new Error("ensureWithinDirectory requires a non-empty baseDir");
  }
  if (!targetPath || typeof targetPath !== "string") {
    throw new Error("ensureWithinDirectory requires a non-empty targetPath");
  }
  if (targetPath.includes("\0") || baseDir.includes("\0")) {
    throw new Error("Null byte detected in path");
  }

  const resolvedBase = path.resolve(baseDir);
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(resolvedBase, targetPath);

  if (!isSameOrChildPath(resolvedBase, candidate)) {
    throw new Error(
      `Path traversal blocked: "${targetPath}" resolves outside base directory "${resolvedBase}"`,
    );
  }

  const realBase = resolveRealPathOrNearestExisting(resolvedBase);
  const realCandidate = resolveRealPathOrNearestExisting(candidate);

  if (!isSameOrChildPath(realBase, realCandidate)) {
    throw new Error(
      `Symlink escape blocked: "${targetPath}" realpath escapes base directory "${realBase}"`,
    );
  }

  return realCandidate;
}

/**
 * Produces a filesystem-safe single path segment, neutralizing control characters,
 * slashes, traversal dots, and Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`).
 */
export function sanitizeFilenameSafe(name: string, maxLen = 80): string {
  const effectiveMax = Math.max(8, Math.min(240, Math.floor(maxLen)));
  // Strip ASCII control characters, path separators, and Windows-illegal characters
  let cleaned = name
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._\s-]+|[._\s-]+$/g, "");

  if (!cleaned) {
    cleaned = "file";
  }

  // Check stem before first dot for Windows reserved device names (e.g., "CON.txt" or "nul")
  const dotIdx = cleaned.indexOf(".");
  const stem = dotIdx >= 0 ? cleaned.slice(0, dotIdx) : cleaned;
  const ext = dotIdx >= 0 ? cleaned.slice(dotIdx) : "";
  if (WINDOWS_RESERVED_DEVICE_RE.test(stem)) {
    cleaned = `_${stem}${ext}`;
  }

  if (cleaned.length > effectiveMax) {
    if (ext && ext.length < effectiveMax - 1) {
      cleaned = `${cleaned.slice(0, effectiveMax - ext.length)}${ext}`;
    } else {
      cleaned = cleaned.slice(0, effectiveMax);
    }
    cleaned = cleaned.replace(/[._\s-]+$/, "") || "file";
  }

  // Re-check after truncation in case truncation created a reserved name
  const postDot = cleaned.indexOf(".");
  const postStem = postDot >= 0 ? cleaned.slice(0, postDot) : cleaned;
  if (WINDOWS_RESERVED_DEVICE_RE.test(postStem)) {
    cleaned = `_${cleaned}`.slice(0, effectiveMax);
  }

  return cleaned;
}

/**
 * Returns a cloned environment object with `HEYGEN_*` and `HYPERFRAMES_API_KEY` removed
 * when running in local-only mode (`HYPERFRAMES_MODE=local`).
 */
export function stripHeygenEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase();
    if (upper.startsWith("HEYGEN_") || upper === "HYPERFRAMES_API_KEY") {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}
