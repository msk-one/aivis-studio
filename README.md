# AIVIS Studio

**Direct gameplay footage from the CLI. Refine visually in HyperFrames. Ship broadcast-ready cuts.**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8_ESM-3178C6.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![HyperFrames](https://img.shields.io/badge/HyperFrames-Local_%26_Cloud-111827.svg)](submodules/hyperframes)
[![Audio](https://img.shields.io/badge/Audio--14_LUFS_EBU_R128-FFmpeg-007808.svg)](https://ffmpeg.org/)

AIVIS Studio is a CLI-first agentic gameplay editing & composition orchestrator built on upstream **[HyperFrames](submodules/hyperframes)** and **[AIVIS Stage 1](submodules/aivis)**. Starting from an AIVIS Stage 1 clip manifest (or a raw folder/Drive input), AIVIS Studio plans a structured edit with your chosen Director model, synthesizes narration and audio, compiles editable multi-track **9:16 vertical** (Shorts / TikTok / Reels) and **16:9 landscape** (YouTube) HyperFrames projects, runs automated visual QA, masters final renders to **-14 LUFS**, and packages a complete `publish/` bundle.

---

## Natural Creator Workflow

AIVIS Studio pairs fast CLI orchestration with the visual HyperFrames Desktop App and Browser Studio:

1. **Research & Brand Setup *(optional)***:
   Run `aivis-studio research --topic "<topic>"` to benchmark >250k-view YouTube long-form & Shorts hits (and optionally measure local reference videos with HyperFrames `reverse-any-video` via `--reference-video`), producing a reusable `--playbook`. Point `--style <path>` at a Brand Style Kit (e.g. a Claude Design export or `OB:MP` tokens/CSS/fonts/logo kit) and inspect it with `aivis-studio brand inspect --style <path>`.
2. **Plan & Compose from the CLI**:
   Run `aivis-studio plan`, `compose`, or `produce` with your preferred Director (`gemini-4-carbon`, `gpt-6.3-astra`, or `claude-fable-5-2`) and voiceover provider (`ELEVENLABS_API_KEY`, HeyGen Starfish, or clip transcripts). Stage 1 candidates are automatically ranked via **variety-balanced MMR selection** across creators, VODs, pacing curves, and hook tags, and feature/build callouts render cleanly as **top-right feature boxes** clear of left-side game UI.
3. **Refine Visually in HyperFrames**:
   Open the generated multi-track `projects/9x16/` or `projects/16x9/` directly in the **HyperFrames Desktop App or Browser Studio** (`aivis-studio edit --run <dir>`) for visual timeline cuts, caption tweaks, variable edits, and final-cut polish.
4. **Render, Master & Package**:
   Run `aivis-studio render --run <dir>` — it automatically runs `catch-up` to honor your Studio edits, renders locally (with NVENC GPU acceleration when available) or on HyperFrames Cloud, masters audio to `-14 LUFS` (lossless video stream-copy), emits **format-aware subtitles** (lower-third themed burn-in for `9:16`, clean frame + `.srt`/`.vtt` sidecars for `16:9`), verifies the output, and emits `publish/`.

```mermaid
flowchart LR
    A["Stage 1 Input\n(manifest.json / folder)"] --> B["Media Prep\n(FFprobe + Filmstrips + RMS)"]
    B --> C["Studio Director\n(Carbon / Astra / Fable)"]
    C --> D["Editorial Docs + EDL\n(BRIEF / STORYBOARD / SCRIPT)"]
    D --> E["Media Synthesis\n(Voice, BGM, SFX, Mix)"]
    E --> F["Dual HyperFrames Projects\n(projects/9x16 & projects/16x9)"]
    F --> G["Visual Polish & QA\n(aivis-studio edit / critique)"]
    G --> H["Catch-Up & Render\n(Local Chrome/FFmpeg or Cloud)"]
    H --> I["2-Pass -14 LUFS Mastering\n(NVENC / libx264)"]
    I --> J["Post-Verify + Publish Bundle\n(MP4s, Thumbs, PUBLISH.md, QA Cert)"]
```

---

## Director Models & Voiceover Providers

Switch the lead editorial Director at any time with `--director-model` or `AIVIS_STUDIO_MODEL`:

| Director Model | CLI Flag Value | Provider & API | Required Env Var |
| :--- | :--- | :--- | :--- |
| **Gemini 4 Carbon** *(default)* | `gemini-4-carbon` | Google Gemini Interactions API | `GEMINI_API_KEY` |
| **GPT-6.3 Astra** | `astra-6.3` *(alias: `gpt-6.3-astra`)* | OpenAI Responses API | `OPENAI_API_KEY` |
| **Claude Fable 5.2** | `fable-5.2` *(alias: `claude-fable-5-2`)* | Anthropic Messages API | `ANTHROPIC_API_KEY` |

Configure voiceover narration with `--tts-provider` or `TTS_PROVIDER`:

- `auto` *(default)* — uses ElevenLabs if `ELEVENLABS_API_KEY` is configured, else HeyGen Starfish when `HYPERFRAMES_MODE=heygen`, else falls back cleanly to gameplay audio and Stage 1 clip transcripts.
- `elevenlabs` — ElevenLabs TTS with word-level alignment (`ELEVENLABS_API_KEY`, optional `ELEVENLABS_VOICE_ID` and `ELEVENLABS_MODEL_ID`).
- `heygen` — HeyGen Starfish voices via HyperFrames (`HYPERFRAMES_MODE=heygen`, optional `HEYGEN_VOICE_ID`).
- `none` — disables AI narration and uses gameplay audio plus clip transcripts.

Pass `--bgm-file <path>` (or `BGM_FILE`) to mix a local background music track, `--style <path>` to lock a Brand Style Kit (e.g. Claude Design / `OB:MP` tokens, fonts, CSS, and logo), `--playbook <path>` to steer pacing/hooks from a viral topic playbook, and `--generative-graphics` (opt-in) if you want generative badges and thumbnails via Nano Banana 3 instead of fast hook-frame captures.

### Brand Style Kits, Viral Playbooks & Format-Aware Subtitles

- **Brand Style Kits (`--style <path>`)**: Load any brand directory or token/CSS/JSON file (including Claude Design exports and `OB:MP` kits) to lock colors, local fonts, corner watermarks, and card styling into both the Director blueprint and compiled HyperFrames CSS. Verify parsed tokens anytime with `aivis-studio brand inspect --style <path>`.
- **Viral Topic Research (`aivis-studio research`)**: Discovers `>= 250,000`-view YouTube long-form & Shorts benchmarks across 4 topic facets, optionally runs HyperFrames `reverse-any-video` local measurements (`measure probe/cuts/events/look`) on `--reference-video` files, and synthesizes `playbook.json` + `PLAYBOOK.md` to feed into `--playbook <path>`.
- **Variety-Balanced Clip Selection & Top-Right Feature Boxes**: Anchors Scene 0 on the highest-scoring hook and picks subsequent candidates via Maximal Marginal Relevance (MMR) across creators, VODs, pacing curves, and tags. Feature/build callouts use `kind: "feature_box"` at `position: "top_right"` so left-side game UI stays unobstructed.
- **Format-Aware Subtitles**: `9:16` vertical renders lower-third themed burned-in captions by default (disable with `--no-burn-captions-9x16`); `16:9` landscape keeps frames clean by default (opt in with `--burn-captions-16x9`) and always exports `publish/subtitles.srt`, `publish/subtitles_16x9.srt`, `publish/subtitles_9x16.srt`, and `publish/subtitles.vtt` for YouTube/Reddit closed captions.

---

## HyperFrames Execution Modes

Choose the mode that fits your setup via `HYPERFRAMES_MODE` or `--hf-mode`:

- **`local` *(default)*** — Free local workflow using local Chrome/Chromium and FFmpeg for `lint`, `check`, `snapshot`, `edit`/`preview`, `catch-up`, `timeline`, and `render`. No cloud credentials required.
- **`heygen`** — Connects to HyperFrames/HeyGen services (via `hyperframes auth login` or `HEYGEN_API_KEY`) to enable HeyGen Starfish voices, the HyperFrames media catalog, cloud rendering (`--render-target cloud`), shareable review links (`aivis-studio share`), and optional per-project credit caps (`HYPERFRAMES_CREDIT_LIMIT` / `--hf-credit-limit`).

---

## Quick Start

### Prerequisites

- **Node.js 22+** (`node --version`)
- **FFmpeg & FFprobe** on system `PATH` (uses `h264_nvenc` when available, with automatic `libx264` fallback)
- **Google Chrome / Chromium** for local HyperFrames rendering and inspection (override via `CHROME_PATH` if needed)
- **Bun** (optional, when building the `submodules/hyperframes` workspace from source)

### Install

```bash
git clone --recurse-submodules https://github.com/msk-one/aivis-studio.git
cd aivis-studio
npm install
npm run generate:sfx
npm run build
```

Copy `.env.example` to `.env` and add the API key(s) for your chosen Director and voiceover provider:

```bash
cp .env.example .env
```

### Verify Your Environment

```bash
npx aivis-studio doctor
```

`doctor` checks Node 22+, Bun, FFmpeg/FFprobe/NVENC, Chrome, `submodules/aivis`, `submodules/hyperframes`, HyperFrames mode (`local` vs `heygen`), offline vendor assets & SFX, TTS provider status, and redacted API keys.

### Run a Production

End-to-end CLI run:

```bash
npx aivis-studio produce \
  --manifest ./path/to/stage1/manifest.json \
  --scenario "Ranked clutch highlights with clean kinetic captions" \
  --director-model gemini-4-carbon \
  --max-clips 6 \
  --target-duration 45 \
  --fps 60 \
  --output ./runs/demo-run
```

Or step through and polish in the HyperFrames UI before rendering:

```bash
npx aivis-studio plan --manifest ./path/to/stage1/manifest.json --scenario "Ranked clutch highlights" --output ./runs/demo-run
npx aivis-studio compose --run ./runs/demo-run
npx aivis-studio edit --run ./runs/demo-run --format 9x16
npx aivis-studio render --run ./runs/demo-run
```

---

## CLI Reference

| Command | Purpose | Key Options |
| :--- | :--- | :--- |
| `aivis-studio doctor` | Check environment, submodules, HyperFrames mode, vendor/SFX assets, TTS provider, and redacted API keys | `--json`, `--hf-mode <local\|heygen>`, `--tts-provider <id>` |
| `aivis-studio produce` | Full pipeline (`plan` → `compose` → `critique` → `render` → `-14 LUFS` master → `publish/`) | `--manifest <path>`, `--input <path-or-id>`, `--scenario <prompt>`, `--director-model <id>`, `--max-clips <n>`, `--target-duration <sec>`, `--fps <30\|60>`, `--output <dir>`, `--render-target <local\|cloud>` |
| `aivis-studio plan` | Stage 1 resolution + Director planning (`BRIEF.md`, `STORYBOARD.md`, `SCRIPT.md`, `edl.json`) | `--manifest <path>`, `--input <path-or-id>`, `--scenario <prompt>`, `--director-model <id>`, `--max-clips <n>`, `--target-duration <sec>`, `--fps <30\|60>`, `--output <dir>` |
| `aivis-studio compose` | Synthesize audio/assets and compile multi-track `projects/9x16/` and `projects/16x9/` | `--run <dir>`, `--director-model <id>`, `--tts-provider <id>`, `--bgm-file <path>`, `--generative-graphics` |
| `aivis-studio edit` | Open `projects/<format>/` in HyperFrames Desktop App (falls back automatically to Browser Studio) | `--run <dir>`, `--format <9x16\|16x9>`, `--browser` |
| `aivis-studio catch-up` | Summarize human edits and updated timelines from HyperFrames Desktop App / Browser Studio | `--run <dir>`, `--json` |
| `aivis-studio critique` | Run HyperFrames `lint`, `check`, `snapshot`, visual rubric scoring, and automated repair loop | `--run <dir>`, `--director-model <id>`, `--max-repairs <n>` |
| `aivis-studio share` | Publish a shareable HyperFrames review link (requires `--hf-mode heygen`) | `--run <dir>`, `--format <9x16\|16x9>`, `--hf-mode heygen` |
| `aivis-studio preview` | Launch HyperFrames Browser Studio live preview directly | `--run <dir>`, `--format <9x16\|16x9>` |
| `aivis-studio render` | Sync Studio edits (`catch-up`), render (`local` or `cloud`), apply `-14 LUFS` mastering, emit `.srt`/`.vtt` subtitles, verify, and emit `publish/` | `--run <dir>`, `--director-model <id>`, `--render-target <local\|cloud>`, `--no-nvenc`, `--generative-graphics` |
| `aivis-studio research` | Discover >250k-view YouTube benchmarks, optionally measure local reference videos (`reverse-any-video`), and synthesize `playbook.json` + `PLAYBOOK.md` | `--topic <topic>`, `--min-views <n>`, `--director-model <id>`, `--reference-video <path>` (repeatable), `--output <dir>` |
| `aivis-studio brand inspect` | Parse and summarize a Brand Style Kit (`--style`) before planning or composing | `--style <path>`, `--json` |

Shared flags accepted globally or per command: `--hf-mode <local|heygen>`, `--hf-credit-limit <n>`, `--tts-provider <auto|elevenlabs|heygen|none>`, `--bgm-file <path>`, `--style <path>`, `--playbook <path>`, `--burn-captions-16x9`, `--no-burn-captions-9x16`, `--generative-graphics`.

---

## Visual QA & Broadcast Mastering

1. **Automated Visual Critique & Repair**:
   - Captures 6–8 key timestamps per format (opening hook, caption page, transition midpoint, climax peak, secondary beat, outro) plus a contact sheet.
   - Evaluates 6 visual criteria (`0–100`) using `gemini-decision-1` when `GEMINI_API_KEY` is available, with seamless fallback to the active Director model (`director.evaluateSnapshots`) when Gemini is unavailable.
   - Applies structured `BlueprintPatch` adjustments and recompiles up to `maxRepairIterations` times if composite score `< 82` or any criterion `< 75`.
2. **2-Pass EBU R128 Loudness Mastering**:
   - Measures loudness in Pass 1 and applies linear `-14 LUFS` / `-1.0 dBTP` / `LRA=11` normalization in Pass 2 with AAC `256k` 48kHz stereo and H.264 (`h264_nvenc` or `libx264`, `yuv420p`, `+faststart`).
3. **Post-Render Verification**:
   - Honors human duration edits detected by `hyperframes timeline` before render, and validates dimensions, FPS, streams, `blackdetect` ratio (`< 8%`), `silencedetect`, and measured loudness within `[-16.5, -12.0]` LUFS.

---

## Run & Publish Directory Layout

```text
runs/<run-id>/
├── BRIEF.md
├── STORYBOARD.md
├── SCRIPT.md
├── edl.json
├── media/                     # Voiceover stems, BGM, SFX, master audio
├── projects/
│   ├── 9x16/                  # Multi-track vertical HyperFrames project
│   └── 16x9/                  # Multi-track landscape HyperFrames project
├── critic/                    # Per-iteration snapshots & contact sheets
└── publish/
    ├── final_9x16.mp4         # -14 LUFS mastered vertical cut (1080x1920)
    ├── final_16x9.mp4         # -14 LUFS mastered landscape cut (1920x1080)
    ├── thumb_9x16.png
    ├── thumb_16x9.png
    ├── subtitles.srt          # Standard closed-caption sidecar
    ├── subtitles_16x9.srt     # Landscape 16:9 YouTube/Reddit caption sidecar
    ├── subtitles_9x16.srt     # Vertical 9:16 caption sidecar
    ├── subtitles.vtt          # WebVTT caption sidecar
    ├── PUBLISH.md             # Titles, descriptions, chapters, hashtags & QA table
    ├── publish_metadata.json
    └── qa_certificate.json    # Complete QA metrics & hyperframesMode
```

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
