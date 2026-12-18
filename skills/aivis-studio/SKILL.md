---
name: aivis-studio
description: Plan and edit 9:16 and 16:9 gameplay videos from AIVIS Stage 1 manifests or raw footage. Use the aivis-studio CLI to open HyperFrames Studio, check layouts, master audio at -14 LUFS, and export both MP4s.
---

# AIVIS Studio

AIVIS Stage 1 indexes footage and lists the clips in `manifest.json`. Studio turns those clips into two editable HyperFrames projects and exports videos, publishing copy, and subtitles when speech is available.

## Check the installation

`npx skills add msk-one/aivis-studio` installs this guide. For the CLI, download the installer from [Releases](https://github.com/msk-one/aivis-studio/releases/latest). Run `install.sh` with Bash on macOS or Linux, or `install.ps1` with PowerShell on Windows. The installer includes HyperFrames and the assets, so you can skip cloning the repo.

Use the installed `aivis-studio` command outside the checkout. Running `npx aivis-studio` there can return a registry 404.

For development, follow the [build instructions](https://github.com/msk-one/aivis-studio#option-3-build-from-source-contributors). From the repo root, replace `aivis-studio` in the examples with `node dist/cli.js` or `npx aivis-studio` to test your build.

```bash
aivis-studio doctor
```

- Check the `doctor` results for Node 22+, FFmpeg, FFprobe, Chrome, the bundled HyperFrames CLI, vendor assets, and sound effects. If the source checkout lacks sound effects, run `npm run generate:sfx`.
- Check the selected director and voice provider. If credentials are missing, run `aivis-studio setup` (alias `init`). It saves settings to `~/.config/aivis-studio/.env` or `%APPDATA%\aivis-studio\.env` on Windows. Keep keys in the environment or the local configuration file. Never paste their values into prompts, logs, Markdown, or commits.
- Use `--hf-mode local` (the default, or `HYPERFRAMES_MODE=local`) for Chrome and FFmpeg rendering and Studio editing. Choose `--hf-mode heygen` for Starfish voices, cloud renders, share links, or credit limits (`--hf-credit-limit`).

## Choose the director and media settings

The director plans the cut, suggests repairs, and drafts the publishing copy. The default `--auth-mode auto` uses the selected provider's API key first. Without a key, Astra and Fable can use a CLI login. Select `--auth-mode subscription` to use that login even when a key is set, or `--auth-mode api-key` to require a key.

| Director (`--director-model`) | API key | Login for `--auth-mode subscription` |
| --- | --- | --- |
| `gemini-4-carbon` (default) | `GEMINI_API_KEY` | Unsupported |
| `astra-6.3` (`gpt-6.3-astra`) | `OPENAI_API_KEY` | `codex login` |
| `fable-5.2` (`claude-fable-5-2`) | `ANTHROPIC_API_KEY` | `claude auth login` |

- Pass `--tts-provider none` to skip **narration**, or select `elevenlabs` or `heygen`. The `auto` setting first checks for HeyGen credentials (`HEYGEN_API_KEY` or a saved login) in HeyGen mode. Otherwise it uses ElevenLabs if `ELEVENLABS_API_KEY` is set, or skips narration.
- Check a **brand kit** with `aivis-studio brand inspect --style ./examples/brands/esports-kinetic` from the repo root or installation folder. The default install folder is `~/.local/share/aivis-studio` on macOS and Linux or `%LOCALAPPDATA%\Programs\aivis-studio` on Windows. Pass the same `--style` path to `plan` or `produce`. For an example with font settings, colors, and a logo, see `examples/brands/studio-dark`.
- The planner selects **up to eight clips** by default (`--max-clips 8`). It favors variety across creators, source videos, pacing, and opening shots. For a feature callout, use `kind: "feature_box"` and `position: "top_right"` on a `heroOverlays` entry in `blueprint.json`. Keep the headline to two to four words to leave room for the game interface.
- When speech is available, 9:16 burns in **captions** by default (`--no-burn-captions-9x16` to disable). For 16:9, opt in with `--burn-captions-16x9`. When the project has subtitle cues, look in `publish/` for `subtitles.srt`, `subtitles_16x9.srt`, `subtitles_9x16.srt`, and `subtitles.vtt`.
- Use `--bgm-file <path>` for **local music**. Pass `--generative-graphics` to generate badges and thumbnails with Nano Banana 3.

For a topic playbook, run the following command with your own topic. It looks for YouTube videos and Shorts with at least 250,000 views. Add `--reference-video <path>` to measure a local video with HyperFrames. Pass `--playbook ./research/demo/playbook.json` to `plan` or `produce` to guide the director's choice of opening shot and pacing.

```bash
aivis-studio research --topic "Arcade racing" --min-views 250000 --director-model fable-5.2 --output ./research/demo
```

## Choose one workflow

Start with a Stage 1 manifest and its clips. For raw footage, replace `--manifest ./stage1/manifest.json` with `--input ./footage`. With `--input`, both `plan` and `produce` run Stage 1 automatically. Indexing needs `GEMINI_API_KEY` or `GOOGLE_API_KEY` even if the director uses a subscription. Use a fresh output folder for each run.

### Produce both videos in one command

This Bash example targets 45 seconds at 60 fps. In PowerShell, join the lines and remove the trailing backslashes. For a subscription, replace `--director-model gemini-4-carbon` with `--director-model astra-6.3 --auth-mode subscription` or `--director-model fable-5.2 --auth-mode subscription`.

```bash
aivis-studio produce \
  --manifest ./stage1/manifest.json \
  --scenario "Open on the closest finish, then show the last lap with the original sound." \
  --director-model gemini-4-carbon \
  --tts-provider none \
  --max-clips 6 \
  --target-duration 45 \
  --fps 60 \
  --output ./runs/demo
```

### Edit the timelines before rendering

Use these steps instead of `produce` to review the cut in Studio. They use your configured director and the same run folder throughout.

1. After planning, review `BRIEF.md`, `STORYBOARD.md`, `SCRIPT.md`, and `edl.json` in the run folder. To change the plan before compiling, edit `blueprint.json`.
   ```bash
   aivis-studio plan --manifest ./stage1/manifest.json --scenario "Show the last lap with the original sound." --output ./runs/edit
   ```
2. Build `projects/9x16/` and `projects/16x9/` without narration. Pass music, graphics, and caption options to `compose`.
   ```bash
   aivis-studio compose --run ./runs/edit --tts-provider none
   ```
3. Open the browser editor. Use **Ask AIVIS** or select a title and choose **Comment with AIVIS**. Choose **Apply** to save the changes in the open format. One Undo reverses the entire request. Use the timeline for cuts and clip order. Repeat with `--format 16x9` for landscape. Inspect the saved timelines with `aivis-studio catch-up --run ./runs/edit`. The optional `--desktop` flag opens a separate copy in HyperFrames Desktop. Changes to that copy stay outside the run’s timelines.
   ```bash
   aivis-studio edit --run ./runs/edit --format 9x16
   ```
4. Check both layouts. The critic runs HyperFrames lint and layout checks, captures frames, and scores the images. Use `--max-repairs 0` to preserve manual edits. For automatic repairs, copy `projects/` outside the run folder first, then omit that flag. A repair can rebuild both projects.
   ```bash
   aivis-studio critique --run ./runs/edit --max-repairs 0
   ```
5. Render both videos and master the audio at -14 LUFS. Studio renders the saved timelines and uses their trimmed lengths to verify the files. For cloud rendering, add `--render-target cloud --hf-mode heygen`.
   ```bash
   aivis-studio render --run ./runs/edit
   ```

If the user requests a share link, use `aivis-studio share --run ./runs/edit --format 9x16 --hf-mode heygen`.

## Export to Kino

Run `aivis-studio kino export --run ./runs/edit --format 9x16` or choose **Export for Kino** in the AIVIS panel. Pass the run folder you used for `compose` or `produce`. The command exports the saved vertical project locally. Use `--format 16x9` for landscape. Keep the folder at the printed path with its media and editable `App.tsx`.

For a local export, stop here. When the user asks to open the project in Kino, choose **Open in Kino** or run `aivis-studio kino open --package "<export folder>"` with the printed path. Opening requires paid Kino Desktop with the [MCP connection](https://kino.ai/docs/mcp) enabled. Kino may upload lower-resolution copies of the media. The command checks the imported timeline against the exported layer times. Inspect any transitions listed in the export warnings. Edits stay in the new Kino project.

## Check the AIVIS videos

After `render` or `produce`, open `publish/final_9x16.mp4` and `publish/final_16x9.mp4` in the run folder. Review `publish/qa_certificate.json` and `publish/PUBLISH.md` alongside the videos. When rerunning any stage below, pass the original output folder with `--run ./runs/demo` or `--run ./runs/edit`.

- Check `overallPassed` and `hyperframesMode`. Read `vertical.critic.scores` and `landscape.critic.scores`. The default minimum is 82 overall and 75 per criterion. If the score is zero and the notes say the critic never ran, run `critique --max-repairs 0`, then `render` to refresh the certificate.
- In each `postVerify` result, check for loudness between -16.5 and -12.0 LUFS and a `blackFrameRatio` below 0.08.
- If `overallPassed` is false, read `failingCriteria` and `postVerify.issues`. Fix the timeline in Studio or edit `blueprint.json` and rerun `compose`. Back up manual edits outside the run folder before rebuilding. Run `critique --max-repairs 0` and `render` again to verify the fix.
