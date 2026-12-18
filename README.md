<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/logo/light.svg">
    <img alt="AIVIS Studio" src="docs/logo/light.svg" width="300">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/msk-one/aivis-studio/actions/workflows/ci.yml"><img src="https://github.com/msk-one/aivis-studio/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-blue.svg" alt="License: Apache 2.0"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D22-339933.svg?logo=node.js&logoColor=white" alt="Node.js 22+"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.8_ESM-3178C6.svg?logo=typescript&logoColor=white" alt="TypeScript 5.8"></a>
  <a href="submodules/hyperframes"><img src="https://img.shields.io/badge/HyperFrames-Local_%26_Cloud-111827.svg" alt="HyperFrames Local and Cloud"></a>
  <a href="https://ffmpeg.org/"><img src="https://img.shields.io/badge/Mastering--14_LUFS_EBU_R128-007808.svg" alt="-14 LUFS EBU R128"></a>
</p>

<p align="center"><b>The open-source agentic video composition studio for gameplay and creator footage.</b></p>

<p align="center">Index raw recordings. Direct the edit. Refine visually in HyperFrames. Ship -14 LUFS masters.</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#four-ways-to-use-it">Ways to Use It</a> ·
  <a href="#brand-style-kits">Brand Kits</a> ·
  <a href="#directors-voiceover--modes">Directors &amp; BYO-Subscription</a> ·
  <a href="#cli-reference">CLI Reference</a> ·
  <a href="#how-it-works">Architecture</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

**AIVIS Studio** turns raw gaming sessions and multi-creator clip libraries into editable, multi-track **9:16 vertical** (Shorts, TikTok, Reels) and **16:9 landscape** (YouTube, Reddit) **[HyperFrames](https://github.com/heygen-com/hyperframes)** projects — then visually critiques, GPU-renders, masters to **-14 LUFS**, and packages a complete `publish/` bundle.

[AIVIS Stage 1](https://github.com/msk-one/aivis) indexes raw footage with a Google API key. You can also start from a Stage 1 manifest. [HyperFrames](https://github.com/heygen-com/hyperframes) handles manual editing and rendering locally. AI requests use the director you configure.

---

## Four ways to use it

| Mode | Best for | Start |
| :--- | :--- | :--- |
| **One-command PC release installer** | Fast turnkey setup on Windows, macOS, or Linux — bundles **AIVIS Stage 1**, pre-built **HyperFrames Visual Studio Editor**, and an interactive **BYO-Subscription / BYOK** setup wizard (no Bun or git clone required). | Windows: `irm https://github.com/msk-one/aivis-studio/releases/latest/download/install.ps1 \| iex`<br>macOS/Linux: `curl -fsSL https://github.com/msk-one/aivis-studio/releases/latest/download/install.sh \| bash` |
| **With your coding agent** | Driving the pipeline from Claude Code, Codex, Antigravity, Cursor, or Gemini CLI using natural language. | `npx skills add msk-one/aivis-studio` |
| **One-command CLI pipeline** | Automated end-to-end production from a Stage 1 manifest (or raw folder/Drive) straight to `publish/` MP4s, `.srt`/`.vtt` sidecars, thumbnails & QA certificate. | `aivis-studio produce --manifest ./manifest.json --scenario "..."` |
| **CLI + browser editor** | Prepare a cut from the command line, then edit it by hand or ask AIVIS to change the open format. | `plan` → `compose` → `edit` → `render` |

---

## What you can make

| Video | How |
| :--- | :--- |
| **Multi-creator showcases & community spotlights** with balanced creator coverage instead of repeating a single clip | The planner varies creators, source videos, pacing and hooks |
| **Competitive highlights & ranked reels** with speed ramps, WebGL shader transitions, and beat-synced punch zooms | `--director-model` (`gemini-4-carbon`, `astra-6.3`, or `fable-5.2`) + bundled CC0 SFX & `-14 LUFS` audio mastering |
| **Studio-branded trailers, devlogs & patch spotlights** matching your web or Claude Design system | `--style <path>` loads `BRAND.md` / `frame.md`, `brand.json`, `tokens.css`, local fonts, and SVG/PNG logos |
| **Clean 16:9 YouTube / Reddit uploads + lower-third 9:16 Shorts** from a single edit | `16:9` stays clean by default with `.srt`/`.vtt` closed-caption sidecars; `9:16` bakes centered lower-third brand captions |
| **Concise feature & mechanic callouts** that stay clear of left-side game HUDs and lower-third subtitles | Sparse, compact `feature_box` HUD chips anchored in the top-right corner + optional top-left brand bug |
| **Benchmark-guided series formats** grounded in real >250k-view hits and measured reference pacing | `aivis-studio research --topic "..." --reference-video <clip.mp4>` (uses local HyperFrames `measure`) → `--playbook` |

---

## Quick Start

### Prerequisites

- **Node.js 22+** (`node --version`)
- **Bun** (`bun --version`) for source builds only
- **FFmpeg & FFprobe** on `PATH` (uses NVIDIA `h264_nvenc` automatically when available, with `libx264` fallback)
- **Google Chrome / Chromium** for local HyperFrames checking and rendering (override via `CHROME_PATH` if needed)

### Option 1: Install a turnkey GitHub Release bundle (Recommended for PC setup)

Downloads the pre-built release archive (bundled with **AIVIS Stage 1**, pre-built **HyperFrames CLI + Visual Browser Studio Editor**, starter brand kits, and CC0 SFX — **no Bun or git required**), verifies SHA-256 checksums, installs runtime dependencies, adds `aivis-studio` to your `PATH`, and launches `aivis-studio setup`:

```powershell
# Windows (PowerShell)
irm https://github.com/msk-one/aivis-studio/releases/latest/download/install.ps1 | iex
```

```bash
# macOS / Linux
curl -fsSL https://github.com/msk-one/aivis-studio/releases/latest/download/install.sh | bash
```

Re-run `aivis-studio setup` (alias `aivis-studio init`) anytime to switch between **Bring Your Own Subscription** (`codex login` / `claude auth login`) and **BYOK API keys**, or configure Stage 1 & voiceover. Baseline user config is saved to `%APPDATA%\aivis-studio\.env` (Windows) or `~/.config/aivis-studio/.env` (macOS/Linux, `0600`).

### Option 2: Give your coding agent the skill

```bash
npx skills add msk-one/aivis-studio
```

Install the CLI first. The command above adds [`skills/aivis-studio/SKILL.md`](skills/aivis-studio/SKILL.md) for Claude Code, Codex, Antigravity, Cursor, Gemini CLI, and other skill-compatible agents.

Example prompts:
- *"Run `aivis-studio doctor`, benchmark >250k-view YouTube videos for `Indie Co-Op Builder`, and save a playbook in `./research/coop-builder`."*
- *"Produce a 30-second dual 9:16 and 16:9 community showcase from `./runs/stage1/manifest.json` using `--style ./examples/brands/studio-dark` and `--director-model astra-6.3 --auth-mode subscription`."*
- *"Plan and compose `./runs/patch-notes`, open the 9:16 cut in HyperFrames Studio so I can adjust the ending, then render and master to -14 LUFS."*

### Option 3: Build from source (Contributors)

```bash
git clone --recurse-submodules https://github.com/msk-one/aivis-studio.git
cd aivis-studio
npm install
npm run setup:hyperframes
npm run generate:sfx
npm run build
npx aivis-studio setup --local
```

### Produce an edit end-to-end

```bash
npx aivis-studio produce \
  --manifest ./path/to/stage1/manifest.json \
  --scenario "Multi-creator showcase highlighting clever mechanics and scenic builds" \
  --director-model gemini-4-carbon \
  --style ./examples/brands/studio-dark \
  --max-clips 8 \
  --target-duration 30 \
  --fps 30 \
  --output ./runs/demo-showcase
```

Or step through and polish visually in HyperFrames Studio before rendering:

```bash
npx aivis-studio plan --manifest ./path/to/stage1/manifest.json --scenario "Ranked clutch montage" --style ./examples/brands/esports-kinetic --output ./runs/demo-edit
npx aivis-studio compose --run ./runs/demo-edit
npx aivis-studio edit --run ./runs/demo-edit --format 9x16
npx aivis-studio render --run ./runs/demo-edit
```

`render` automatically calls `hyperframes catch-up` and `hyperframes timeline` so any manual trims or variable tweaks you make in the HyperFrames UI are preserved in the final render and QA certificate.

---

## Brand Style Kits

**Bring your design system to video with `--style <path>`.**

Point `--style` at any design folder or single file — including **Claude Design / Claude Code exports**, `BRAND.md` / `frame.md`, W3C `brand.json` / `tokens.json`, `tokens.css`, `.html` token sheets, local `.woff2`/`.ttf`/`.otf` fonts, and `.svg`/`.png` logos. AIVIS Studio parses, sanitizes, and locks your palette, typography, corner watermark, caption style, and editorial tone into both the Director blueprint and compiled offline HyperFrames CSS.

Two ready-to-use starter kits are included:

| Starter Kit | Format | Style | Inspect |
| :--- | :--- | :--- | :--- |
| [**`examples/brands/studio-dark`**](examples/brands/studio-dark) | `BRAND.md` + `tokens.css` + `logo.svg` | Dark obsidian & warm gold showcase, `Space Grotesk` + `Inter`, `themed_stroke` lower-third `9:16` captions | `npx aivis-studio brand inspect --style examples/brands/studio-dark` |
| [**`examples/brands/esports-kinetic`**](examples/brands/esports-kinetic) | `brand.json` + `tokens.css` + `logo.svg` | High-contrast carbon & electric coral highlights, `Anton` + `Inter`, `glass_pill` `9:16` captions | `npx aivis-studio brand inspect --style examples/brands/esports-kinetic` |

### Format-aware subtitles

- **`16:9` landscape (YouTube / Reddit)**: Keeps gameplay clean with **no burned-in subtitles by default** (opt in with `--burn-captions-16x9`) and, when the project has captions, writes `publish/subtitles.srt`, `publish/subtitles_16x9.srt`, and `publish/subtitles.vtt` ready to upload as closed captions.
- **`9:16` vertical (Shorts / TikTok / Reels)**: Burns brand-themed captions centered horizontally in the standard short-form lower-third band by default (disable with `--no-burn-captions-9x16`) and also exports `publish/subtitles_9x16.srt`.

---

## Directors, Voiceover & Modes

### Pluggable Director models & Bring Your Own Subscription (BYOS)

Switch the editorial Director with `--director-model` (or `AIVIS_STUDIO_MODEL`) and choose subscription login or API keys with `--auth-mode` (or `AIVIS_AUTH_MODE`):

| Director Model | CLI Flag Value | BYOK API Key | Bring Your Own Subscription (`--auth-mode subscription`) |
| :--- | :--- | :--- | :--- |
| **Gemini 4 Carbon** *(default)* | `gemini-4-carbon` | `GEMINI_API_KEY` | Unsupported |
| **GPT-6.3 Astra** | `astra-6.3` *(alias: `gpt-6.3-astra`)* | `OPENAI_API_KEY` | **ChatGPT Plus / Pro / Team** via official `codex` CLI (`codex login`) |
| **Claude Fable 5.2** | `fable-5.2` *(alias: `claude-fable-5-2`)* | `ANTHROPIC_API_KEY` | **Claude Pro / Max / Team** via official `claude` CLI (`claude auth login`) |

- The default `--auth-mode auto` uses a provider API key when available. Without a key, Astra uses your Codex login and Fable uses your Claude login. Gemini requires a key.
- **`--auth-mode subscription`**: Runs strictly through your signed-in `codex` or `claude` CLI (stripping `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` from child environments, using `--safe-mode` / `--sandbox read-only`, and never persisting temporary chat sessions).
- **`--auth-mode api-key`**: Strictly uses direct REST SDK calls with your `.env` API keys (standard non-fast tiers only).

### Voiceover narration (`--tts-provider` / `TTS_PROVIDER`)

- `auto` uses HeyGen Starfish when HeyGen mode has credentials. Otherwise it uses ElevenLabs if configured, then falls back to gameplay audio and clip transcripts.
- `elevenlabs` — BYOK ElevenLabs `/with-timestamps` synthesis with word-level caption alignment (`ELEVENLABS_API_KEY`, optional `ELEVENLABS_VOICE_ID` and `ELEVENLABS_MODEL_ID`).
- `heygen` — HeyGen Starfish voices via HyperFrames (`HYPERFRAMES_MODE=heygen`, optional `HEYGEN_VOICE_ID`).
- `none` — keeps original gameplay audio and clip transcripts only.

### Free local vs. optional HeyGen mode (`--hf-mode` / `HYPERFRAMES_MODE`)

- **`local`** is the default. You can edit by hand, check the timeline and render with Chrome and FFmpeg without a HeyGen account. AIVIS strips HeyGen credentials from the child process.
- **`heygen`** — Opt-in mode enabling HeyGen Starfish voices, the HyperFrames media catalog, cloud rendering (`--render-target cloud`), shareable review links (`aivis-studio share`), and optional per-project credit caps (`--hf-credit-limit`).

---

## Topic Research & `reverse-any-video` Playbooks

Benchmark what actually performs in any niche before directing a cut:

```bash
npx aivis-studio research \
  --topic "Your Game or Topic" \
  --min-views 250000 \
  --director-model fable-5.2 \
  --reference-video ./path/to/reference_clip.mp4 \
  --output ./research/my-topic
```

1. **YouTube discovery**: Queries multiple topic facets, filters strictly to `>= --min-views`, deduplicates channels, and downloads top thumbnails for visual packaging inspection.
2. **Local `reverse-any-video` grammar**: Runs local `hyperframes measure` (`probe`, `cuts`, `events --map`, `look`) on any `--reference-video` files to extract pacing rhythm, first-3s event density, and visual grade metrics.
3. **Structured playbook**: Writes `playbook.json` and `PLAYBOOK.md` with YouTube `16:9`, Shorts/TikTok/Reels `9:16`, and Reddit guidelines — pass `--playbook ./research/my-topic/playbook.json` into `plan` or `produce`.

---

## How It Works

```mermaid
flowchart LR
    A["Stage 1 Manifest / Folder\n(submodules/aivis)"] --> B["Variety Selection & Media Prep\n(MMR + FFprobe + Filmstrips + RMS)"]
    B --> C["Editorial Director\n(Carbon / Astra / Fable + Brand & Playbook)"]
    C --> D["Media Synthesis\n(Parallel Voiceover, SFX, Optional BGM)"]
    D --> E["Dual Multi-Track Compiler\n(projects/9x16 & projects/16x9)"]
    E --> F["Visual QA & Studio Polish\n(HyperFrames lint/check + Critic / edit)"]
    F --> G["Catch-Up & GPU Render\n(Chrome + NVENC / libx264)"]
    G --> H["2-Pass -14 LUFS Mastering\n(Stream-Copy Video + Post-Verify)"]
    H --> I["Publish Bundle\n(MP4s, .srt/.vtt, Thumbs, PUBLISH.md, QA Cert)"]
```

### Compiled multi-track HyperFrames output

Every compiled composition is self-contained offline HTML + GSAP + WebGL shader transitions with discrete tracks (video A/B roll, voiceover, greedy non-overlapping SFX lanes, ducked BGM, graphics, and captions) and editable `data-composition-variables` that open natively in HyperFrames Studio:

```html
<div id="root" data-composition-id="main" data-start="0" data-duration="24" data-fps="30" data-width="1080" data-height="1920">
  <div id="scene-0" class="scene">
    <video id="vid-scene-0" class="clip video-cover" src="assets/clips/clip_001.mp4"
      data-start="0" data-duration="3.7" data-media-start="1.2" data-playback-rate="1.35"
      data-track-index="1" playsinline data-has-audio="true"></video>
  </div>
  <audio id="vo-0" class="clip" src="assets/audio/vo_01.wav" data-start="0.1" data-duration="3.1" data-track-index="4"></audio>
  <audio id="sfx-0" class="clip" src="assets/sfx/impact_sub_drop.wav" data-start="2.4" data-duration="0.9" data-track-index="5"></audio>
</div>
```

### Visual QA, Speed & Broadcast Mastering

- **Parallelized Local Pipeline**: Bounded parallel media prep (4 workers), parallel ElevenLabs TTS (3 workers), parallel `9x16` + `16x9` Visual Critic evaluation (`--cache` enabled), NVENC GPU rendering (`--gpu`), direct FFmpeg hook-frame thumbnail extraction, and lossless `-c:v copy` 2-pass EBU R128 mastering (`-14 LUFS`, `-1.0 dBTP`, `LRA=11`).
- **Automated Visual Critique & Repair**: Runs `hyperframes lint` + `hyperframes check`, samples key timestamps + a contact sheet, scores 6 criteria (`0–100`), and applies targeted `BlueprintPatch` fixes (protecting intentional WebGL shader transitions and corner HUD placements) if composite score `< 82` or any criterion `< 75`.
- **Post-Render Verification**: Verifies dimensions, FPS, video/audio streams, `blackdetect` ratio (`< 8%`), `silencedetect`, and measured loudness within `[-16.5, -12.0]` LUFS.

---

## Edit a saved cut

After `compose`, run `aivis-studio edit --run ./runs/demo-edit --format 9x16`. Use **Ask AIVIS** for the whole cut, or select a title and choose **Comment with AIVIS**. Try “Hold this title for another half second and lower the pop sound effect by 20%.”

**Apply** saves the changes immediately. One Undo reverses the entire request. Only the open format changes. AIVIS can change existing text, styling, position, title animation and timing, visibility, and audio levels and fades. Use the timeline for cuts and clip order.

The browser works without a HeyGen account. When you send a request, your configured director receives the prompt, recent messages, selection, playhead time and a list of editable properties. Add `--director-model astra-6.3 --auth-mode subscription` to use your Codex login for this session. Manual editing works without a director.

For an independent copy with media, choose **Open in HyperFrames Desktop** in the AIVIS panel or pass `--desktop`. Desktop edits stay in the copy under the run’s `handoffs/` folder. Render the original run to publish the browser edits.

### Take a cut into Kino

Choose **Export for Kino** in the AIVIS panel to save the current format under `handoffs/`. This step runs locally. The folder contains React source in `App.tsx`, layer timing and media references in `kino.json`, and copies of the source files in `media/`. Keep the folder while editing in Kino.

**Open in Kino** imports the package you just exported into a new project. It requires paid Kino Desktop with its [MCP connection](https://kino.ai/docs/mcp) enabled. During import, Kino can [upload lower-resolution copies of your media](https://kino.ai/docs/storage). Changes in Kino stay in that project. To bring a newer AIVIS cut into Kino, export and open it again. Each import creates a new project.

In a Bash shell, the first line saves the local export path in `folder`. Run the second line when you want to import that package into Kino.

```bash
folder="$(aivis-studio kino export --run ./runs/demo-edit --format 9x16)"
aivis-studio kino open --package "$folder"
```

In Kino, drag a title on the timeline to move it. Deselect all layers to edit title text, caption words and custom effect strength in the inspector. Video and audio keep their source trims and gain curves. The exporter samples eased motion into keyframes. For shader transitions it writes an editable React approximation. The AIVIS panel or terminal lists the affected layers. Review those transitions in Kino. If the exporter encounters an unknown effect or missing media, it stops and identifies the problem.

## CLI Reference

| Command | Purpose | Key Options |
| :--- | :--- | :--- |
| `aivis-studio setup` *(alias: `init`)* | Interactive baseline PC setup wizard (BYO-Subscription `codex`/`claude` or BYOK keys, Stage 1 `uv sync`, HyperFrames mode, `doctor`) | `--global`, `--local`, `--non-interactive`, `--director-model <id>`, `--auth-mode <mode>`, `--bootstrap-stage1` |
| `aivis-studio doctor` | Verify Node 22+, Bun, FFmpeg/NVENC, Chrome, submodules, HyperFrames mode, vendor/SFX assets, TTS, subscription CLIs & redacted keys | `--json`, `--director-model <id>`, `--auth-mode <auto\|subscription\|api-key>`, `--hf-mode <local\|heygen>`, `--tts-provider <id>` |
| `aivis-studio produce` | Full pipeline (`plan` → `compose` → `critique` → `render` → `-14 LUFS` master → `publish/`) | `--manifest <path>`, `--input <path-or-id>`, `--scenario <prompt>`, `--director-model <id>`, `--max-clips <n>`, `--target-duration <sec>`, `--fps <30\|60>`, `--output <dir>`, `--max-repairs <n>`, `--render-target <local\|cloud>` |
| `aivis-studio plan` | Stage 1 resolution + Director planning (`BRIEF.md`, `STORYBOARD.md`, `SCRIPT.md`, `edl.json`, `blueprint.json`) | `--manifest <path>`, `--input <path-or-id>`, `--scenario <prompt>`, `--director-model <id>`, `--max-clips <n>`, `--target-duration <sec>`, `--fps <30\|60>`, `--output <dir>` |
| `aivis-studio compose` | Synthesize narration/SFX/BGM and compile dual `projects/9x16/` and `projects/16x9/` | `--run <dir>`, `--director-model <id>`, `--tts-provider <id>`, `--bgm-file <path>`, `--generative-graphics` |
| `aivis-studio edit` | Edit the saved format in the browser or open a copy in HyperFrames Desktop | `--run <dir>`, `--format <9x16\|16x9>`, `--desktop`, `--director-model <model>` |
| `aivis-studio kino export` | Save a local editable Kino package | `--run <dir>`, `--format <9x16\|16x9>` |
| `aivis-studio kino open` | Import the package into a new Kino Desktop project | `--package <folder>` |
| `aivis-studio catch-up` | Inspect human timeline edits and durations saved in HyperFrames Studio | `--run <dir>`, `--json` |
| `aivis-studio critique` | Check both formats. Use `--max-repairs 0` to preserve manual edits because repairs can rebuild both projects | `--run <dir>`, `--director-model <id>`, `--max-repairs <n>` |
| `aivis-studio render` | Sync Studio edits (`catch-up`), render (`local` or `cloud`), master to `-14 LUFS`, emit `.srt`/`.vtt`, verify & bundle `publish/` | `--run <dir>`, `--director-model <id>`, `--render-target <local\|cloud>`, `--no-nvenc`, `--generative-graphics` |
| `aivis-studio preview` | Open the same editable browser view as `edit` | `--run <dir>`, `--format <9x16\|16x9>` |
| `aivis-studio share` | Publish a shareable HyperFrames review link (requires `--hf-mode heygen`) | `--run <dir>`, `--format <9x16\|16x9>`, `--hf-mode heygen` |
| `aivis-studio research` | Benchmark `>= --min-views` YouTube hits + local `hyperframes measure` grammar into `playbook.json` & `PLAYBOOK.md` | `--topic <topic>`, `--min-views <n>`, `--director-model <id>`, `--reference-video <path>` (repeatable), `--output <dir>` |
| `aivis-studio brand inspect` | Parse and validate any Brand Style Kit (`--style`) before planning or composing | `--style <path>`, `--json` |

Shared flags accepted globally or per command: `--auth-mode <auto|subscription|api-key>`, `--hf-mode <local|heygen>`, `--hf-credit-limit <n>`, `--tts-provider <auto|elevenlabs|heygen|none>`, `--bgm-file <path>`, `--style <path>`, `--playbook <path>`, `--burn-captions-16x9`, `--no-burn-captions-9x16`, `--generative-graphics`.

---

## Output Directory Layout

```text
runs/<run-id>/
├── BRIEF.md                   # Creative direction, framing & audio notes
├── STORYBOARD.md              # Beat-by-beat timeline table
├── SCRIPT.md                  # Voiceover script & caption phrasing
├── blueprint.json             # Validated EditBlueprint
├── edl.json                   # Machine-readable edit decision list
├── media/                     # Voiceover WAV stems, SFX, optional BGM
├── handoffs/                   # Optional independent editor copies
├── projects/
│   ├── 9x16/                  # Editable vertical HyperFrames project (1080x1920)
│   └── 16x9/                  # Editable landscape HyperFrames project (1920x1080)
├── critic/                    # Per-iteration keyframe snapshots & contact sheets
└── publish/
    ├── final_9x16.mp4         # -14 LUFS mastered vertical MP4
    ├── final_16x9.mp4         # -14 LUFS mastered landscape MP4
    ├── thumb_9x16.png         # Hook-frame vertical thumbnail
    ├── thumb_16x9.png         # Hook-frame landscape thumbnail
    ├── subtitles.srt          # Standard UTF-8 SRT closed captions
    ├── subtitles_16x9.srt     # Landscape YouTube / Reddit SRT sidecar
    ├── subtitles_9x16.srt     # Vertical SRT sidecar
    ├── subtitles.vtt          # WebVTT closed captions
    ├── PUBLISH.md             # Platform titles, descriptions, chapters & QA table
    ├── publish_metadata.json  # Structured publish metadata
    └── qa_certificate.json    # Complete lint, check, critic, loudness & verify report
```

---

## Security, Contributing & License

- **Security**: Defense-in-depth secret redaction, `local` vs `heygen` credential isolation, path-traversal and symlink containment (`ensureWithinDirectory`), strict HTML/SVG/CSS allowlist sanitization for overlays and Brand Style Kits, and validated research IDs with bounded fetches. See [SECURITY.md](SECURITY.md).
- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, testing (`npm test`), and pull-request guidelines.
- **License**: Licensed under the [Apache License, Version 2.0](LICENSE).
