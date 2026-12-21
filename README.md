<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/dark.svg">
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

<p align="center"><b>Open-source video editing for gameplay and creator footage</b></p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#edit-a-saved-cut">Browser editor</a> ·
  <a href="#take-a-cut-into-kino">Kino</a> ·
  <a href="#brand-style-kits">Brand kits</a> ·
  <a href="#directors-voiceover--modes">Models and audio</a> ·
  <a href="#cli-reference">Commands</a>
</p>

Tell AIVIS Studio what you want to see. For a racing video, try “Open with the closest finish of the night, then show the last lap at normal speed.”

AIVIS Studio will select appropriate clips and lay them out on two timelines, one vertical and one horizontal. You can open either cut in your browser to move titles, trim clips and change the mix.

The director is the model that plans the cut and handles edit requests. [AIVIS Stage 1](https://github.com/msk-one/aivis) indexes raw footage. [HyperFrames](https://github.com/heygen-com/hyperframes) runs the browser editor and renders locally with Chrome and FFmpeg. You can edit by hand without a HeyGen account.

## Quick start

Install **Node.js 22 or later**, **FFmpeg** with **FFprobe**, and **Chrome or Chromium**. Make sure your terminal can find `node`, `ffmpeg` and `ffprobe`. If Studio can't find the browser, set `CHROME_PATH` to its executable.

Install a release for a prebuilt editor. For the latest changes on `main`, [build from source](#build-from-source).

### Install a release

The [release installers](https://github.com/msk-one/aivis-studio/releases/latest) include Stage 1, the built HyperFrames editor, starter brand kits and CC0 sound effects. They verify the archive checksum, install the runtime dependencies, add `aivis-studio` to your path and start setup. You can skip Git and Bun for this installation.

**Windows (PowerShell)**

```powershell
irm https://github.com/msk-one/aivis-studio/releases/latest/download/install.ps1 | iex
```

**macOS or Linux (Bash)**

```bash
curl -fsSL https://github.com/msk-one/aivis-studio/releases/latest/download/install.sh | bash
```

Open a new terminal and run `aivis-studio doctor`.

To change your [director or voice settings](#directors-voiceover--modes), run `aivis-studio setup` again. Your settings live in `~/.config/aivis-studio/.env` on macOS and Linux or `%APPDATA%\aivis-studio\.env` on Windows.

### Build from source

For a source build, install Git and Bun as well. Run these commands from a terminal.

```bash
git clone --recurse-submodules https://github.com/msk-one/aivis-studio.git
cd aivis-studio
npm ci
npm run setup:hyperframes
npm run generate:sfx
npm run build
node dist/cli.js setup --local
node dist/cli.js doctor
```

`setup --local` writes settings to `.env` in the current folder. To use this build, run the examples from the repository root and replace `aivis-studio` with `node dist/cli.js`.

### Use a coding agent

After installing the CLI or building it from source, add the [AIVIS Studio skill](skills/aivis-studio/SKILL.md) to Codex, Claude Code, Cursor or another agent that supports skills.

```bash
npx skills add msk-one/aivis-studio
```

A Stage 1 manifest is the `manifest.json` file that lists the indexed clips. Try this request with the path to yours, or [start with raw recordings](#make-your-first-cut).

> Use AIVIS Studio to make a 30-second cut from `./stage1/manifest.json`. Show the closest finish first. Keep the original sound and open the vertical cut so I can check the scoreboard before you render.

### Review the footage before cutting

Install [uv](https://docs.astral.sh/uv/) for Stage 1. By default, AIVIS sends footage to Gemini with `GEMINI_API_KEY` or `GOOGLE_API_KEY`. To use a subscription, sign in to [Antigravity CLI](https://antigravity.google/docs/cli/acp/), check access with `agy models` and set `AIVIS_GEMINI_BACKEND=antigravity`. The CLI sends video, audio and sample frames to Google. Stage 1 stops if the subscription fails. It never switches to a key.

```bash
aivis-studio review --input ./footage --output ./runs/review --deep-scan \
  --scenario "Show how the player selects a wall, rotates it and places it."
```

In `indexes/`, each recording has a timeline that covers quiet stretches and tool menus too. Check `watch_audit.json` for gaps and frame checks. AIVIS writes `ranked.json` only after every recording passes. It lists proposed start, peak and end times in source seconds, with scores for the hook, relevance, viral potential, picture and sound. Review leaves the recordings intact and exports no clips.

### Make your first cut

If you have a Stage 1 `manifest.json`, keep its clips with it. You can skip indexing and the Python setup. Studio checks that the manifest includes verification for every source. If an older manifest lacks that evidence, reindex the recordings.

For raw recordings, [set up Stage 1](#review-the-footage-before-cutting) and replace `--manifest ./stage1/manifest.json` with `--input ./footage`. Both `plan` and `produce` run Stage 1 when you use `--input`.

For Google Drive, pass the folder URL or ID to `--input`. On macOS, you can set `AIVIS_SYNCED_DRIVE_FOLDER` to the local path of that folder in Drive for desktop. AIVIS checks the Drive ID before reading the synced files. For other folders, sign in with `gdrive auth login` using an account that can read them.

Choose a fresh output folder for each cut. To review before rendering, [skip ahead to the manual steps](#edit-a-saved-cut). For both finished videos, use `produce`. This Bash example uses the director you chose during setup. In PowerShell, put the command on one line and remove the trailing backslashes.

```bash
aivis-studio produce \
  --manifest ./stage1/manifest.json \
  --scenario "Open with the closest finish, then show the last lap at normal speed." \
  --tts-provider none \
  --max-clips 8 \
  --target-duration 30 \
  --fps 30 \
  --output ./runs/race
```

Open `./runs/race/publish/final_9x16.mp4` for the vertical cut and `final_16x9.mp4` in the same folder for landscape. The [quality report](#from-footage-to-finished-videos) records what Studio checked.

## Edit a saved cut

If you ran `produce` above, skip the next two commands. Otherwise, plan the cut and compose the timelines in a fresh folder.

```bash
aivis-studio plan --manifest ./stage1/manifest.json --scenario "Show the last lap with the original sound." --output ./runs/race
aivis-studio compose --run ./runs/race --tts-provider none
```

Open the vertical timeline. Both workflows use the same run folder from here on.

```bash
aivis-studio edit --run ./runs/race --format 9x16 --tts-provider none
```

Open **Ask AIVIS** in the browser or select a layer and choose **Comment with AIVIS**. Move the playhead to the shot you mean by “here.” Choose a mode at the top of the panel, type your request and press **Apply**. Studio saves the changes immediately in the open format. One **Undo** reverses the timeline changes. Use `--format 16x9` to edit the landscape version separately.

The panel opens in **Quick edit** for changes to existing elements. Try “Hold this title for another half second and lower the pop sound by 20%.” The director gets your prompt, recent messages, selection, playhead time and editable properties. You can also drag a clip edge to trim it. Studio saves the trim when you release the edge.

**Composition** edits the open project’s `index.html`. Try “Cut the scene here, move the rest up and keep the music in sync” or “Add a two-second closing shot with a gold box that draws around the title. Play a whoosh as the box appears.” You can change clip order, add subtitles, replace narration and write custom GSAP effects in the same request.

Use Composition with projects you trust. Along with your prompt and editing context, the director receives the HTML, local asset names and available durations. The HTML includes inline code and text. HyperFrames runs generated code in the preview and renderer.

AIVIS can reuse project audio or make a fast whoosh, heavy whoosh, bass impact, riser, glitch or pop locally. New narration goes to the configured voice provider. With ElevenLabs selected, you can also describe a new sound. **Generation can spend credits immediately.** Undo keeps the audio files for Redo and cannot refund credits. The example above disables provider audio for this session. Omit `--tts-provider none` from `edit` to use your configured provider.

If you don’t see **Composition**, [install Studio 0.5.0 or later](#install-a-release) and reopen the editor. Add `--director-model astra-6.3 --auth-mode subscription` to the `edit` command to use your Codex login for this session.

### Review and render

```bash
aivis-studio catch-up --run ./runs/race
aivis-studio critique --run ./runs/race --max-repairs 0
aivis-studio render --run ./runs/race
```

`catch-up` shows the changes Studio read from the timelines. **Keep `--max-repairs 0` after manual edits.** Automatic repairs can rebuild both projects. If you want to try them, back up `projects/` outside the run folder first. The render step reads the saved timelines, including trims, and masters the audio to -14 LUFS.

### Open a copy in HyperFrames Desktop

If you installed HyperFrames Desktop separately, choose **Open in HyperFrames Desktop** in the AIVIS panel or pass `--desktop` to `edit`. The app opens a copy with its own media under `handoffs/`. Desktop changes stay in that copy. Rendering the original run uses the browser timelines.

### Take a cut into Kino

In the browser editor, choose **Ask AIVIS** and then **Export for Kino**. This saves the open format locally under `handoffs/`. Keep the folder together. It contains editable React source in `App.tsx`, layer timing and media references in `kino.json`, and copies of the source files in `media/`.

**Open in Kino** imports that package into a new project in paid Kino Desktop. Enable its [MCP connection](https://kino.ai/docs/mcp) first. During import, Kino can [upload lower-resolution copies of your media](https://kino.ai/docs/storage). Edits stay in the new project. Export and open the cut again to import a newer version.

In Bash, this command saves the local export path in `folder`.

```bash
folder="$(aivis-studio kino export --run ./runs/race --format 9x16)"
```

Run the next command only when you're ready to import the package.

```bash
aivis-studio kino open --package "$folder"
```

In Kino, drag a title along the timeline to change when it appears. Deselect all layers to edit title text, caption words or effect strength in the inspector. Video and audio keep their source trims and gain curves. The exporter turns eased motion into editable keyframes. It approximates shader transitions in React and lists the affected layers for review. Unknown effects and missing media stop the export.

## Brand Style Kits

A brand kit keeps the colors, type and logo consistent across both formats. Inspect one of the [example kits](examples/brands) before you plan a cut.

```bash
aivis-studio brand inspect --style ./examples/brands/studio-dark
```

Run that example in the repository or the installation folder. The installer defaults to `~/.local/share/aivis-studio` on macOS and Linux and `%LOCALAPPDATA%\Programs\aivis-studio` on Windows. From another folder, use the full kit path.

| Kit | Look | Files |
| --- | --- | --- |
| [Studio Dark](examples/brands/studio-dark) | Warm gold on charcoal, Space Grotesk and Inter, outlined captions | `BRAND.md`, `tokens.css`, `logo.svg` |
| [Esports Kinetic](examples/brands/esports-kinetic) | Coral on black, Anton and Inter, pill captions | `brand.json`, `tokens.css`, `logo.svg` |

To customize Studio Dark, copy the kit and change `accentHex` in `BRAND.md` and `--studio-accent` in `tokens.css` together. Point `--style` at your copy when you run `brand inspect`, `plan` or `produce`.

Studio can also read `frame.md`, `tokens.json`, HTML and CSS token sheets, local WOFF2, TTF and OTF fonts, and SVG or PNG logos. You can point it at a design folder from Claude Design or Claude Code.

### Add a feature callout

For a feature callout, add an object to the `heroOverlays` array in `blueprint.json` between `plan` and `compose`. This example shows a two-word label in the top right for the first two seconds of the opening scene. Give each callout a unique ID and keep it within the scene.

```json
{
  "id": "finish",
  "sceneIndex": 0,
  "startInSceneSec": 0,
  "durationSec": 2,
  "kind": "feature_box",
  "position": "top_right",
  "headline": "Photo finish",
  "entranceAnimation": "scale_pop"
}
```

### Captions

When Studio has caption cues from a transcript or narration, it writes SRT and WebVTT files to `publish/`. Pass the override to `compose` or `produce` to change whether the words appear in the video.

If you change subtitles in **Composition**, the next render uses the saved text and timing for that format’s SRT file. Removing the last cue removes that file on the next render. The shared `subtitles.srt` and `subtitles.vtt` files follow landscape edits. Without a landscape edit, they use the original captions or, if none exist, the vertical cues.

| Format | Default | Override |
| --- | --- | --- |
| 9:16 vertical | Centered captions in the lower third | `--no-burn-captions-9x16` |
| 16:9 landscape | Upload the subtitles separately | `--burn-captions-16x9` |

## Directors, voiceover & modes

### Choose a director

The director plans the cut, suggests repairs and drafts publishing copy. Choose one in `setup` or use `--director-model` (`AIVIS_STUDIO_MODEL`).

| Model | CLI value | API key | Subscription login |
| --- | --- | --- | --- |
| Gemini 4 Carbon (default) | `gemini-4-carbon` | `GEMINI_API_KEY` | Unsupported |
| GPT-6.3 Astra | `astra-6.3` or `gpt-6.3-astra` | `OPENAI_API_KEY` | `codex login` |
| Claude Fable 5.2 | `fable-5.2` or `claude-fable-5-2` | `ANTHROPIC_API_KEY` | `claude auth login` |

The default `--auth-mode auto` uses a matching API key first, then tries the signed-in Codex or Claude CLI for Astra or Fable. To use your login even when a key is set, pass `--auth-mode subscription`. Use `--auth-mode api-key` to require a key. You can also set `AIVIS_AUTH_MODE`.

For Fable 5.2 High, set `AIVIS_STUDIO_MODEL=fable-5.2`, `AIVIS_AUTH_MODE=subscription`, `CLAUDE_MODEL=claude-fable-5-2` and `AIVIS_CLAUDE_EFFORT=high`. Stage 1 has its own Gemini login.

### Sound and narration

To keep the original game audio without narration, pass `--tts-provider none`. Add a local music track with `--bgm-file <path>`. Studio lowers the music and game audio during narration.

| `--tts-provider` or `TTS_PROVIDER` | How it works |
| --- | --- |
| `auto` (default) | Tries HeyGen in HeyGen mode with credentials, then ElevenLabs if configured. Otherwise skips narration. |
| `elevenlabs` | Uses `ELEVENLABS_API_KEY` and word timestamps for captions. Set `ELEVENLABS_VOICE_ID` and `ELEVENLABS_MODEL_ID` to choose the voice and model. |
| `heygen` | Uses Starfish in HeyGen mode with `HEYGEN_API_KEY` or a saved `hyperframes auth login` session. Set `HEYGEN_VOICE_ID` to choose a voice. |
| `none` | Uses gameplay sound and available clip transcripts. |

### Local and cloud rendering

The default `--hf-mode local` uses Chrome and FFmpeg. AIVIS removes HeyGen credentials from the HyperFrames process. The director, footage indexing and optional narration services have their own credentials.

Use `--hf-mode heygen` or `HYPERFRAMES_MODE=heygen` for Starfish voices, the media catalog and review links. Rendering stays local by default. For a cloud render, pass `--hf-mode heygen --render-target cloud` to `produce` or `render`. Set a project credit limit with `--hf-credit-limit <n>`.

## Research a topic

If you like the pacing of a reference video, add a local copy to the research command. Studio uses `hyperframes measure` to find the cuts, count events in the opening three seconds and sample the look of the footage. Omit `--reference-video` to use YouTube results alone.

```bash
aivis-studio research \
  --topic "Arcade racing" \
  --min-views 250000 \
  --reference-video ./last-lap.mp4 \
  --output ./research/racing
```

Studio filters videos by view count and saves thumbnails for review. Read `./research/racing/PLAYBOOK.md`, then pass `--playbook ./research/racing/playbook.json` to `plan` or `produce` to guide the opening shot and pacing.

## From footage to finished videos

```mermaid
flowchart LR
    A["Clips and manifest"] --> B["Plan the cut"]
    B --> C["Compose both formats"]
    C --> D["Review and edit"]
    D --> E["Render and master"]
    E --> F["Check the MP4s"]
```

1. **Plan.** Studio favors a mix of creators and source clips. Read `BRIEF.md` and `STORYBOARD.md` for the sequence of shots. Edit `blueprint.json` before composing if you want to change the plan.
2. **Compose.** Each project has its own `index.html`, media and local runtime files. Video, voiceover, sound effects, music, graphics and captions have separate tracks. GSAP handles motion, and WebGL handles shader transitions.
3. **Check the layout.** The visual critic reviews sampled frames and a contact sheet alongside the HyperFrames checks. The default thresholds are 82 out of 100 overall and at least 75 on each of the [six criteria](src/critic/rubric.ts). See `vertical.critic.scores` and `landscape.critic.scores` in the report. Automatic repairs can rebuild both timelines.
4. **Render.** Studio uses NVIDIA NVENC when available, with `libx264` as the fallback. Two-pass FFmpeg mastering targets -14 LUFS and -1 dBTP without re-encoding the video.
5. **Review the files.** Open `publish/qa_certificate.json` and check `overallPassed`. Studio checks dimensions, frame rate and streams, measures silence and black frames, and checks that loudness falls between -16.5 and -12 LUFS. Black frames must account for less than 8% of the video. If a check fails, look at `failingCriteria` and `postVerify.issues` for the affected format.

## CLI reference

For all options, run `aivis-studio <command> --help`.

| Command | Purpose | Common options |
| --- | --- | --- |
| `aivis-studio setup` or `init` | Set up logins, providers and the Stage 1 environment | `--global`, `--local`, `--non-interactive`, `--director-model <id>`, `--auth-mode <mode>`, `--bootstrap-stage1` |
| `aivis-studio review` | Verify each recording and rank moments without exporting clips | `--input`, `--scenario`, `--output`, `--deep-scan`, `--max-clips` |
| `aivis-studio doctor` | Check local tools, media assets and the selected providers | `--json`, `--director-model <id>`, `--auth-mode <auto\|subscription\|api-key>`, `--hf-mode <local\|heygen>`, `--tts-provider <id>` |
| `aivis-studio produce` | Plan, compose, check and render both videos | `--manifest <path>`, `--input <path-or-id>`, `--scenario <prompt>`, `--director-model <id>`, `--max-clips <n>`, `--target-duration <sec>`, `--fps <30\|60>`, `--output <dir>`, `--max-repairs <n>`, `--render-target <local\|cloud>` |
| `aivis-studio plan` | Choose shots and write the brief, storyboard, script and edit decisions | `--manifest <path>`, `--input <path-or-id>`, `--scenario <prompt>`, `--director-model <id>`, `--max-clips <n>`, `--target-duration <sec>`, `--fps <30\|60>`, `--output <dir>` |
| `aivis-studio compose` | Prepare media and build both editable projects | `--run <dir>`, `--director-model <id>`, `--tts-provider <id>`, `--bgm-file <path>`, `--generative-graphics` |
| `aivis-studio edit` | Open one format in the browser or copy it to HyperFrames Desktop | `--run <dir>`, `--format <9x16\|16x9>`, `--desktop`, `--director-model <model>`, `--tts-provider none` |
| `aivis-studio kino export` | Save a local editable Kino package | `--run <dir>`, `--format <9x16\|16x9>` |
| `aivis-studio kino open` | Import the package into a new Kino project | `--package <folder>` |
| `aivis-studio catch-up` | Inspect the saved timelines and their durations | `--run <dir>`, `--json` |
| `aivis-studio critique` | Check both formats and optionally repair them | `--run <dir>`, `--director-model <id>`, `--max-repairs <n>` |
| `aivis-studio render` | Render saved edits, master audio and check the output files | `--run <dir>`, `--director-model <id>`, `--render-target <local\|cloud>`, `--no-nvenc`, `--generative-graphics` |
| `aivis-studio preview` | Open the same browser view as `edit` | `--run <dir>`, `--format <9x16\|16x9>` |
| `aivis-studio share` | Create a review link in HeyGen mode | `--run <dir>`, `--format <9x16\|16x9>`, `--hf-mode heygen` |
| `aivis-studio research` | Build a playbook from YouTube results and optional reference footage | `--topic <topic>`, `--min-views <n>`, `--director-model <id>`, `--reference-video <path>` (repeatable), `--output <dir>` |
| `aivis-studio brand inspect` | Check how Studio reads a brand kit | `--style <path>`, `--json` |

Shared options include `--auth-mode`, `--hf-mode`, `--hf-credit-limit`, `--tts-provider`, `--bgm-file`, `--style`, `--playbook` and the caption flags. Use `--generative-graphics` to request AI-generated badges and thumbnails with a Google API key.

## Output directory layout

The files depend on which steps you run. For example, `critic/` contains images from the visual review, `handoffs/` appears when you export a copy, and subtitles require caption cues.

```text
runs/<run-id>/
├── BRIEF.md                   # Creative direction, framing & audio notes
├── STORYBOARD.md              # Beat-by-beat timeline table
├── SCRIPT.md                  # Voiceover script & caption phrasing
├── blueprint.json             # Plan for both formats
├── edl.json                   # Edit decision list
├── media/                     # Voiceover WAV stems, SFX, optional BGM
├── handoffs/                  # Independent editor copies and Kino packages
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
    └── qa_certificate.json    # Layout, critic, audio and video checks
```

## Security, contributing & license

Read the [security policy](SECURITY.md) to report a vulnerability privately or check which services receive your data. The [contributor guide](CONTRIBUTING.md) covers setup, tests and pull requests.

AIVIS Studio uses the [Apache License, Version 2.0](LICENSE).
