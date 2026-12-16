---
name: aivis-studio
description: Workflow guide for driving the aivis-studio CLI to plan, compose, edit in HyperFrames Studio, visually critique, master (-14 LUFS), and publish dual-format 9:16 and 16:9 gameplay videos from AIVIS Stage 1 manifests or raw footage.
---

# AIVIS Studio Agent Skill

Use this skill whenever asked to turn an AIVIS Stage 1 manifest (`manifest.json`) or raw gameplay folder into dual-format (`9x16` + `16x9`) publish-ready edits with `aivis-studio`.

## Key Practices

1. **Choose the Right HyperFrames Mode**: Default to `HYPERFRAMES_MODE=local` (`--hf-mode local`) for free local Chrome/FFmpeg rendering, Studio UI editing, and inspection. Pass `--hf-mode heygen` (or set `HYPERFRAMES_MODE=heygen`) when the user wants HeyGen Starfish voices, cloud rendering (`--render-target cloud`), share links (`aivis-studio share`), or credit caps (`--hf-credit-limit`).
2. **Secret Hygiene**: Never print raw `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `ELEVENLABS_API_KEY`, or `HEYGEN_API_KEY` values into logs, prompts, markdown files, or commits. Rely on `.env` and let `aivis-studio` redact output automatically.
3. **Pre-Flight with `doctor`**: Before running a full render, verify local tools, submodules, vendor assets, TTS provider, and credentials.

## Step-by-Step Workflow

### 1. Environment Check

```bash
npx aivis-studio doctor
```

Confirm:
- Node 22+, FFmpeg, FFprobe, and Chrome are detected.
- `submodules/hyperframes` CLI is present and `HyperFrames mode` matches what the user expects (`local` or `heygen`).
- Offline vendor assets (`assets/vendor`) and SFX (`assets/sfx`) exist. If SFX are missing, run `npm run generate:sfx`.
- The API key for the chosen `--director-model` (plus optional `ELEVENLABS_API_KEY` or `HEYGEN_API_KEY` for voiceover) is configured.

### 2. Choose Director, Auth Mode & Media Options

- **Director (`--director-model`) & Auth (`--auth-mode`)**:
  - `gemini-4-carbon` *(default)* — `GEMINI_API_KEY`
  - `astra-6.3` (`gpt-6.3-astra`) — `OPENAI_API_KEY` **or** ChatGPT subscription via `codex login` (`--auth-mode subscription` / `auto`)
  - `fable-5.2` (`claude-fable-5-2`) — `ANTHROPIC_API_KEY` **or** Claude subscription via `claude auth login` (`--auth-mode subscription` / `auto`)
  - Run `npx aivis-studio setup` (alias `init`) for interactive baseline PC configuration (saved to `~/.config/aivis-studio/.env` or `%APPDATA%\aivis-studio\.env`).
- **Voiceover (`--tts-provider`)**: `auto` | `elevenlabs` | `heygen` | `none`
- **Brand Style Kit (`--style <path>`)**: Lock any Brand Style Kit (Claude Design export, `BRAND.md` / `frame.md`, `brand.json`, CSS tokens, local fonts, SVG/PNG logo — see `examples/brands/studio-dark` and `examples/brands/esports-kinetic`) into blueprint themes & compiled compositions. Validate first with `npx aivis-studio brand inspect --style <path>`.
- **Viral Topic Playbook (`--playbook <path>`)**: Benchmark >250k-view YouTube long-form/Shorts hits and optional `--reference-video` grammar (`reverse-any-video`) via:
  ```bash
  npx aivis-studio research --topic "<topic>" --min-views 250000 --director-model fable-5.2 --output ./research/<slug>
  ```
  Then pass `--playbook ./research/<slug>/playbook.json` into `plan` or `produce`.
- **Variety, Concise HUD Chips & Format-Aware Subtitles**:
  - Clip planning defaults to `--max-clips 8` using variety-balanced MMR selection across creators, VODs, pacing curves, and hook tags.
  - Feature/mechanic callouts emit sparse `kind: "feature_box"` HUD chips at `position: "top_right"` (2–4 word headlines, concise optional stat line) so left-side game HUDs stay clear.
  - `9:16` renders lower-third themed burned-in captions by default (`--no-burn-captions-9x16` to disable); `16:9` stays clean by default (`--burn-captions-16x9` to opt in) while always exporting `publish/subtitles.srt`, `subtitles_16x9.srt`, `subtitles_9x16.srt`, and `subtitles.vtt`.
- **Music & Graphics**: `--bgm-file <path>` for local background music; `--generative-graphics` to opt in to Nano Banana 3 badges/thumbnails.

### 3. One-Command Production (`produce`)

```bash
npx aivis-studio produce \
  --manifest <path/to/manifest.json> \
  --scenario "<editorial direction>" \
  --director-model gemini-4-carbon \
  --max-clips 6 \
  --target-duration 45 \
  --fps 60 \
  --output ./runs/<run-name>
```

### 4. Staged Creator Workflow (CLI + HyperFrames Desktop App / Studio)

1. **Plan** (`BRIEF.md`, `STORYBOARD.md`, `SCRIPT.md`, `edl.json`):
   ```bash
   npx aivis-studio plan --manifest <path/to/manifest.json> --scenario "<prompt>" --output ./runs/<run-name>
   ```
2. **Compose** (synthesize narration/audio + compile multi-track `projects/9x16/` and `projects/16x9/`):
   ```bash
   npx aivis-studio compose --run ./runs/<run-name>
   ```
3. **Visual Polish in HyperFrames Desktop App or Browser Studio**:
   ```bash
   npx aivis-studio edit --run ./runs/<run-name> --format 9x16
   ```
   Pass `--browser` to jump straight to Browser Studio. Run `npx aivis-studio catch-up --run ./runs/<run-name>` to inspect human timeline edits.
4. **Critique & Auto-Repair** (`lint` → `check` → `snapshot` → visual rubric → Director patch loop):
   ```bash
   npx aivis-studio critique --run ./runs/<run-name>
   ```
5. **Optional Share Link** (`heygen` mode):
   ```bash
   npx aivis-studio share --run ./runs/<run-name> --format 9x16 --hf-mode heygen
   ```
6. **Render, Master (-14 LUFS), Verify & Bundle**:
   ```bash
   npx aivis-studio render --run ./runs/<run-name>
   ```
   `render` automatically runs `catch-up` + `timeline` before rendering so any trims made in HyperFrames Studio are honored during post-render verification. Pass `--render-target cloud --hf-mode heygen` for HyperFrames Cloud rendering.

## Inspecting Results

After `render` or `produce`, inspect `<run-dir>/publish/qa_certificate.json` and `<run-dir>/publish/PUBLISH.md`:

- Confirm `overallPassed: true` and review `hyperframesMode` (`local` or `heygen`).
- Check `vertical.critic.scores` and `landscape.critic.scores` (default thresholds: composite `>= 82`, every criterion `>= 75`).
- Check `postVerify` loudness is within `[-16.5, -12.0]` LUFS and `blackFrameRatio < 0.08`.
- If `overallPassed: false`, inspect `failingCriteria` and `postVerify.issues`, refine in HyperFrames Studio (`edit`) or adjust `edl.json`, and re-run `render`.
