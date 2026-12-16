# AIVIS Studio

**Direct raw gameplay. Compile to HyperFrames. Ship publish-ready.**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8_ESM-3178C6.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![HyperFrames](https://img.shields.io/badge/HyperFrames-100%25_Local_OSS-111827.svg)](submodules/hyperframes)
[![Audio](https://img.shields.io/badge/Audio--14_LUFS_EBU_R128-FFmpeg-007808.svg)](https://ffmpeg.org/)

AIVIS Studio is an open-source, agentic viral video production orchestrator for **Parts 2 & 3** of the AIVIS pipeline. Given an [AIVIS Stage 1](submodules/aivis) clip manifest (or a raw folder/Drive input), AIVIS Studio autonomously directs a narrative edit, synthesizes narration/music/badges, compiles dual-format **9:16 vertical** (Shorts / TikTok / Reels) and **16:9 landscape** (YouTube) open-source **HyperFrames** compositions, critiques rendered snapshots in a closed visual repair loop with `gemini-decision-1`, masters both cuts to **-14 LUFS**, and outputs a complete `publish/` bundle.

---

## Strict OSS-Only HyperFrames Boundary

> **Zero HeyGen Cloud dependency.** AIVIS Studio runs strictly against the local open-source HyperFrames CLI (`submodules/hyperframes`) on your own machine.
>
> - Every child process strips `HEYGEN_*` and `HYPERFRAMES_API_KEY` from the environment via `stripHeygenEnv()`.
> - Only local open-source subcommands are permitted (`lint`, `check`, `snapshot`, `preview`, `render`); any cloud/auth/upload command is blocked by `OssBoundaryViolationError`.
> - Compiled compositions bundle offline vendor assets (GSAP, `@fontsource` WOFF2 fonts, HyperFrames GLSL shader transitions) and procedural local WAV SFX — zero external CDN fetches at render time.

---

## 3-Brain Studio Director Architecture

Switch the lead editorial Director brain at any time with `--director-model` or `AIVIS_STUDIO_MODEL`:

| Director Model | CLI Flag Value | Provider & API | Role & Strengths | Required Env Var |
| :--- | :--- | :--- | :--- | :--- |
| **Gemini 4 Carbon** *(default)* | `gemini-4-carbon` | Google Gemini Interactions API | Native multimodal video/filmstrip reasoning, structured JSON EDLs, visual critique repair | `GEMINI_API_KEY` |
| **GPT-6.3 Astra** | `astra-6.3` *(alias: `gpt-6.3-astra`)* | OpenAI Responses API | Tight editorial pacing, punchy hook copywriting, structured blueprint patching | `OPENAI_API_KEY` |
| **Claude Fable 5.2** | `fable-5.2` *(alias: `claude-fable-5-2`)* | Anthropic Messages API | Strong narrative arc design, nuanced HTML/SVG hero overlays, crisp critique synthesis | `ANTHROPIC_API_KEY` |

> **Note:** Regardless of which Director brain leads the edit, `GEMINI_API_KEY` is used for the Gemini Media Toolkit (TTS voiceover, transcription, Lyria music, Nano Banana thumbnails/badges) and the calibrated `gemini-decision-1` Visual Critic.

---

## End-to-End Autonomous Pipeline

```mermaid
flowchart LR
    A["Stage 1 Input\n(manifest.json / folder)"] --> B["Media Prep\n(FFprobe + Filmstrips + RMS)"]
    B --> C["Studio Director\n(Carbon / Astra / Fable)"]
    C --> D["Editorial Docs + EDL\n(BRIEF / STORYBOARD / SCRIPT)"]
    D --> E["Media Synthesis\n(Voice, BGM, Badges, SFX)"]
    E --> F["Dual Compiler\n(9:16 + 16:9 HyperFrames)"]
    F --> G["OSS Lint + Check + Snapshot"]
    G --> H["Visual Critic\n(gemini-decision-1 v1beta)"]
    H -- "Score < 82 or Criterion < 75\n(up to 3 repairs)" --> I["Director Patch\n& Recompile"]
    I --> G
    H -- "Pass" --> J["Local OSS Render\n(Chrome + FFmpeg)"]
    J --> K["2-Pass -14 LUFS Mastering\n(NVENC / libx264)"]
    K --> L["Post-Verify + Publish Bundle\n(MP4s, Thumbs, PUBLISH.md, QA Cert)"]
```

---

## Quick Start

### Prerequisites

- **Node.js 22+** (`node --version`)
- **FFmpeg & FFprobe** on system `PATH` (optional NVIDIA GPU for `h264_nvenc`; automatic `libx264` fallback)
- **Google Chrome / Chromium** for local open-source HyperFrames headless rendering (override via `CHROME_PATH` if needed)
- **Bun** (for running the local `submodules/hyperframes` workspace CLI, if required by your HyperFrames checkout)

### Install

```bash
git clone --recurse-submodules https://github.com/msk-one/aivis-studio.git
cd aivis-studio
npm install
npm run generate:sfx
npm run build
```

Copy `.env.example` to `.env` and add your API key(s):

```bash
cp .env.example .env
```

### Verify Your Environment

```bash
npx aivis-studio doctor
```

`doctor` checks Node 22+, Bun, FFmpeg/FFprobe/NVENC, Chrome, `submodules/aivis`, `submodules/hyperframes` (including OSS-only boundary verification), offline vendor assets & SFX, and redacted API key status.

### Run an Autonomous Production

```bash
npx aivis-studio produce \
  --manifest ./path/to/stage1/manifest.json \
  --scenario "High-energy ranked clutch montage with punchy captions" \
  --director-model gemini-4-carbon \
  --max-clips 6 \
  --target-duration 45 \
  --fps 60 \
  --output ./runs/demo-run
```

---

## CLI Reference

| Command | Purpose | Key Options |
| :--- | :--- | :--- |
| `aivis-studio doctor` | Run environment, submodule, OSS boundary, vendor asset, and redacted key diagnostics | `--json` |
| `aivis-studio produce` | Full end-to-end autonomous pipeline (plan → compose → critique/repair → render → master → publish) | `--manifest <path>`, `--input <path-or-id>`, `--scenario <prompt>`, `--director-model <id>`, `--max-clips <n>`, `--target-duration <sec>`, `--fps <30\|60>`, `--output <dir>` |
| `aivis-studio plan` | Stage 1 resolution + Director editorial planning only (`BRIEF.md`, `STORYBOARD.md`, `SCRIPT.md`, `edl.json`) | `--manifest <path>`, `--input <path-or-id>`, `--scenario <prompt>`, `--director-model <id>`, `--max-clips <n>`, `--target-duration <sec>`, `--fps <30\|60>`, `--output <dir>` |
| `aivis-studio compose` | Load an existing run's `edl.json`, synthesize media assets, and compile `projects/9x16/` and `projects/16x9/` | `--run <dir>`, `--director-model <id>` |
| `aivis-studio critique` | Run HyperFrames `lint`, `check`, `snapshot`, `gemini-decision-1` rubric scoring, and autonomous repair loop | `--run <dir>`, `--director-model <id>`, `--max-repairs <n>` |
| `aivis-studio preview` | Launch local open-source `@hyperframes/studio` live preview on a compiled format | `--run <dir>`, `--format <9x16\|16x9>` |
| `aivis-studio render` | Render locally via OSS HyperFrames, apply 2-pass `-14 LUFS` mastering, run post-verify, and emit `publish/` | `--run <dir>`, `--director-model <id>`, `--no-nvenc` |

---

## Visual Critic & Broadcast Mastering QA

1. **Calibrated Visual Rubric (`gemini-decision-1` on `v1beta`)**:
   - Captures 6–8 critical timestamps per format (hook opening, early caption page, transition midpoint, climax `masterPeakSec`, secondary beat, and outro card) plus a full contact sheet.
   - Scores 6 five-level criteria normalized to `0–100`: `hook_visual_impact`, `typography_legibility_and_contrast`, `safe_zone_compliance`, `focal_framing_accuracy`, `visual_aesthetic_cohesion`, and `artifact_and_clipping_free`.
   - Passes only when `compositeScore >= 82` **and** every individual criterion `>= 75`. Failures trigger structured `BlueprintPatch` repairs and automatic dual recompilation (up to 3 iterations).
2. **2-Pass EBU R128 Loudness Mastering**:
   - Measures `input_i`, `input_tp`, `input_lra`, `input_thresh`, and `target_offset` in Pass 1, then applies linear `-14 LUFS` / `-1.0 dBTP` / `LRA=11` normalization in Pass 2 with AAC `256k` 48kHz stereo and H.264 (`h264_nvenc` with automatic `libx264 -crf 18 -preset medium` fallback, `yuv420p`, `+faststart`).
3. **Post-Render Verification**:
   - Validates dimensions, FPS, duration, video+audio streams, FFmpeg `blackdetect` ratio (`< 8%`), `silencedetect`, and measured loudness within `[-16.5, -12.0]` LUFS.

---

## Run & Publish Directory Layout

```text
runs/<run-id>/
├── BRIEF.md
├── STORYBOARD.md
├── SCRIPT.md
├── edl.json
├── media/                     # Synthesized voiceovers, BGM, badges, master audio
├── projects/
│   ├── 9x16/                  # Self-contained vertical HyperFrames project
│   └── 16x9/                  # Self-contained landscape HyperFrames project
├── critic/                    # Per-iteration snapshots & contact sheets
└── publish/
    ├── final_9x16.mp4         # -14 LUFS mastered vertical cut (1080x1920)
    ├── final_16x9.mp4         # -14 LUFS mastered landscape cut (1920x1080)
    ├── thumb_9x16.png
    ├── thumb_16x9.png
    ├── PUBLISH.md             # Ready-to-paste titles, descriptions, chapters, hashtags & QA table
    ├── publish_metadata.json
    └── qa_certificate.json    # Complete signed-off QA metrics & ossOnlyVerified: true
```

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
