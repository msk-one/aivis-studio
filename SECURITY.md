# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **AIVIS Studio**, please report it responsibly via GitHub Security Advisories on the repository rather than opening a public issue. Include:

- Affected module or CLI command
- Reproduction steps or proof of concept
- Potential impact and suggested remediation (if known)

Please allow reasonable time for investigation and a coordinated fix before public disclosure.

---

## Security Architecture & Guarantees

AIVIS Studio applies defense-in-depth across AI planning, local file access, HTML/CSS compilation, and subprocess execution:

1. **Secret Redaction (`src/security.ts`)**
   - All CLI error handlers and diagnostics scrub known API key patterns (`AIza...`, `sk-...`, `sk-ant-...`, `sk_...`, `Bearer ...`, `x-goog-api-key`, `x-api-key`, `xi-api-key`, query parameters) and configured runtime secrets (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `ELEVENLABS_API_KEY`, `HEYGEN_API_KEY`) via `redactSecrets()` before writing to stdout/stderr.
   - `.env` files are gitignored; only `.env.example` placeholder templates are committed.

2. **Explicit Local vs. Cloud Mode Scoping (`src/hyperframes/`)**
   - In the default `HYPERFRAMES_MODE=local` mode, HyperFrames child processes omit cloud credentials (`HEYGEN_*`, `HYPERFRAMES_API_KEY`) and restrict commands to local operations (`lint`, `check`, `snapshot`, `preview`, `open`, `catch-up`, `render`, `timeline`, `audio`, `beats`, `normalize-audio`, `doctor`).
   - Cloud features (`cloud`, `share`, `auth`, `media-use`, `templates`) require explicitly opting in with `HYPERFRAMES_MODE=heygen` or `--hf-mode heygen`, and support per-project credit caps via `HYPERFRAMES_CREDIT_LIMIT` / `--hf-credit-limit`.

3. **Path Traversal & Symlink Containment (`ensureWithinDirectory`)**
   - Manifest clip paths, media outputs, and project asset writes are resolved and verified against their target root directory, blocking `..` traversal, null bytes, cross-drive escapes, and symlinks pointing outside the allowed root.

4. **Director Overlay Sanitization**
   - Optional AI-authored `customHtmlFragment` and `customCss` fields in `EditBlueprint` are sanitized prior to compilation into HyperFrames HTML to prevent script injection, external URL exfiltration, or unsafe event handlers.

5. **Self-Contained Local Vendor Assets**
   - Compiled `9x16` and `16x9` HyperFrames projects bundle local vendor assets (`assets/vendor`) and generated media rather than relying on external runtime CDN scripts.
