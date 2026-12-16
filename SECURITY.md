# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **AIVIS Studio**, please report it responsibly via GitHub Security Advisories on the repository rather than opening a public issue. Include:

- Affected module or CLI command
- Reproduction steps or proof of concept
- Potential impact and suggested remediation (if known)

Please allow reasonable time for investigation and a coordinated fix before public disclosure.

---

## Security Architecture & Guarantees

AIVIS Studio enforces defense-in-depth across autonomous AI planning, local file access, HTML/CSS compilation, and subprocess execution:

1. **Secret Redaction (`src/security.ts`)**
   - All CLI error handlers and diagnostics scrub known API key patterns (`AIza...`, `sk-...`, `sk-ant-...`, `Bearer ...`, `x-goog-api-key`, `x-api-key`, query parameters) and configured runtime secrets via `redactSecrets()` before writing to stdout/stderr.
   - `.env` files are gitignored; only `.env.example` placeholder templates are committed.

2. **Strict OSS-Only HyperFrames Boundary (`src/hyperframes/`)**
   - Subprocesses launched for HyperFrames always run with `stripHeygenEnv()` removing all `HEYGEN_*` and `HYPERFRAMES_API_KEY` environment variables.
   - Subcommands are strictly allowlisted to local open-source operations (`lint`, `check`, `snapshot`, `preview`, `render`). Any attempt to invoke cloud, login, upload, or external publishing commands throws `OssBoundaryViolationError`.

3. **Path Traversal & Symlink Containment (`ensureWithinDirectory`)**
   - Manifest clip paths, media outputs, and project asset writes are resolved and verified against their target root directory, blocking `..` traversal, null bytes, cross-drive escapes, and symlinks pointing outside the allowed root.

4. **Director Overlay Sanitization**
   - Optional AI-authored `customHtmlFragment` and `customCss` fields in `EditBlueprint` are strictly sanitized prior to compilation into HyperFrames HTML to prevent script injection, external URL exfiltration, or unsafe event handlers.

5. **Offline Self-Contained Compositions**
   - Compiled `9x16` and `16x9` HyperFrames compositions reference only local bundled vendor assets (`assets/vendor`) and generated media—no runtime external CDN fetches.
