---
name: aivis-studio
description: Autonomous workflow guide for driving the aivis-studio CLI to plan, compose, visually critique, master (-14 LUFS), and publish dual-format 9:16 and 16:9 open-source HyperFrames videos from AIVIS Stage 1 manifests or raw footage.
---

# AIVIS Studio Agent Skill

Use this skill whenever asked to turn an AIVIS Stage 1 manifest (`manifest.json`) or raw video folder into dual-format (`9x16` + `16x9`) publish-ready viral videos with `aivis-studio`.

## Core Invariants

1. **Strict OSS-Only HyperFrames Boundary**: Never set or forward `HEYGEN_*` or `HYPERFRAMES_API_KEY` environment variables, and never invoke cloud/auth HyperFrames subcommands. All `lint`, `check`, `snapshot`, `preview`, and `render` operations run locally through `submodules/hyperframes`.
2. **Secret Hygiene**: Never print raw `GEMINI_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY` values into logs, prompts, markdown files, or commits. Rely on `.env` and let `aivis-studio` redact output automatically.
3. **Always Pre-Flight with `doctor`**: Before launching a multi-minute render, verify local tools, submodules, vendor assets, and credentials.

## Step-by-Step Workflow

### 1. Environment Check

```bash
npx aivis-studio doctor
```

Confirm:
- Node 22+, FFmpeg, FFprobe, and Chrome are detected.
- `submodules/hyperframes` local OSS CLI is present and OSS-only isolation passes.
- Offline vendor assets (`assets/vendor`) and SFX (`assets/sfx`) exist. If SFX are missing, run `npm run generate:sfx`.
- Required API key for your chosen `--director-model` (and `GEMINI_API_KEY` for media + `gemini-decision-1` critic) is configured.

### 2. Choose the Director Brain

- `gemini-4-carbon` *(default)* — Gemini Interactions API (`GEMINI_API_KEY`)
- `astra-6.3` — OpenAI Responses API (`OPENAI_API_KEY`)
- `fable-5.2` — Anthropic Messages API (`ANTHROPIC_API_KEY`)

### 3. Autonomous Full Production (`produce`)

Use `produce` when the user wants an end-to-end finished `publish/` bundle in one command:

```bash
npx aivis-studio produce \
  --manifest <path/to/manifest.json> \
  --scenario "<editorial brief and hook angle>" \
  --director-model gemini-4-carbon \
  --max-clips 6 \
  --target-duration 45 \
  --fps 60 \
  --output ./runs/<run-name>
```

### 4. Staged Production (When Human Review Is Wanted Between Phases)

1. **Plan** (`BRIEF.md`, `STORYBOARD.md`, `SCRIPT.md`, `edl.json`):
   ```bash
   npx aivis-studio plan --manifest <path/to/manifest.json> --scenario "<prompt>" --output ./runs/<run-name>
   ```
   Review `BRIEF.md` and `edl.json` with the user before spending media synthesis or render time.
2. **Compose** (synthesize TTS/BGM/badges + compile `projects/9x16/` and `projects/16x9/`):
   ```bash
   npx aivis-studio compose --run ./runs/<run-name>
   ```
3. **Critique & Auto-Repair** (`lint` -> `check` -> `snapshot` -> `gemini-decision-1` -> Director patch loop):
   ```bash
   npx aivis-studio critique --run ./runs/<run-name>
   ```
4. **Optional Interactive Preview**:
   ```bash
   npx aivis-studio preview --run ./runs/<run-name> --format 9x16
   ```
5. **Render, Master (-14 LUFS), Verify & Bundle**:
   ```bash
   npx aivis-studio render --run ./runs/<run-name>
   ```

## Inspecting Results & Handling QA Failures

After `render` or `produce`, inspect `<run-dir>/publish/qa_certificate.json` and `<run-dir>/publish/PUBLISH.md`:

- Confirm `overallPassed: true` and `ossOnlyVerified: true`.
- Check `vertical.critic.scores` and `landscape.critic.scores` (pass threshold: composite `>= 82`, every criterion `>= 75`).
- Check `postVerify` loudness is within `[-16.5, -12.0]` LUFS and `blackFrameRatio < 0.08`.
- If a run exits with `overallPassed: false`, inspect the `failingCriteria` and `postVerify.issues` fields in `qa_certificate.json`, refine the scenario or `edl.json`, and re-run `compose` -> `critique` -> `render`.
