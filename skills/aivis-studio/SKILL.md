---
name: aivis-studio
description: Plan and edit 9:16 and 16:9 gameplay videos from AIVIS Stage 1 manifests or raw footage. Use the aivis-studio CLI to open HyperFrames Studio, check layouts, master audio at -14 LUFS, and export both MP4s.
---

# AIVIS Studio

AIVIS Stage 1 indexes footage and lists the clips in `manifest.json`. Studio builds a vertical and a landscape project from the same plan. You can deliver the finished videos, open a timeline for review or export an editable Kino project.

## Check the installation

`npx skills add msk-one/aivis-studio` installs this guide. Check that the CLI is also available. For a [release](https://github.com/msk-one/aivis-studio/releases/latest), run `install.sh` in Bash on macOS or Linux, or `install.ps1` in PowerShell on Windows. The installer includes HyperFrames and the media assets.

Use the installed `aivis-studio` command outside the checkout. Running `npx aivis-studio` there can return a registry 404.

If the installed version lacks a requested command, check `aivis-studio --help` and the [source build instructions](https://github.com/msk-one/aivis-studio#build-from-source). From the repository root, replace `aivis-studio` in the examples with `node dist/cli.js` to run the local build.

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

- Pass `--tts-provider none` to skip **narration**, or select `elevenlabs` or `heygen`. The `auto` setting first checks for HeyGen credentials (`HEYGEN_API_KEY` or a saved `hyperframes auth login` session) in HeyGen mode. Otherwise it uses ElevenLabs if `ELEVENLABS_API_KEY` is set, or skips narration.
- Check a **brand kit** with `aivis-studio brand inspect --style ./examples/brands/esports-kinetic` from the repo root or installation folder. The default install folder is `~/.local/share/aivis-studio` on macOS and Linux or `%LOCALAPPDATA%\Programs\aivis-studio` on Windows. Pass the same `--style` path to `plan` or `produce`. For an example with font settings, colors, and a logo, see `examples/brands/studio-dark`.
- The planner selects **up to eight clips** by default (`--max-clips 8`). It favors variety across creators, source videos, pacing, and opening shots. For an optional feature callout, edit `blueprint.json` after `plan`. Use `kind: "feature_box"` and `position: "top_right"` on a `heroOverlays` entry. Keep the headline to two to four words to leave room for the game interface.
- When a transcript or narration provides subtitle cues, 9:16 burns in **captions** by default (`--no-burn-captions-9x16` to disable). For 16:9, opt in with `--burn-captions-16x9`. When the project has subtitle cues, look in `publish/` for `subtitles.srt`, `subtitles_16x9.srt`, `subtitles_9x16.srt`, and `subtitles.vtt`.
- Use `--bgm-file <path>` for **local music**. With a Google API key, `--generative-graphics` can generate badges and thumbnails with Nano Banana 3.

Replace `Arcade racing` with the user's topic to find YouTube videos and Shorts with at least 250,000 views. Add `--reference-video <path>` to measure a local video with HyperFrames. Pass `--playbook ./research/demo/playbook.json` to `plan` or `produce` to guide the director's choice of opening shot and pacing.

```bash
aivis-studio research --topic "Arcade racing" --min-views 250000 --output ./research/demo
```

## Choose a workflow

Use `produce` for finished videos. To review the cut or trim clips first, run `plan` and `compose`, then open the requested timeline in the browser.

Start with a verified Stage 1 manifest and its clips. For raw footage, install `uv` and use `aivis-studio setup --bootstrap-stage1` to prepare Python. Stage 1 sends media to Google. It uses `GEMINI_API_KEY` or `GOOGLE_API_KEY` by default. For the signed-in Antigravity CLI, set `AIVIS_GEMINI_BACKEND=antigravity` and check `agy models`. Keep that setting if the subscription fails and report the error. The director login is separate.

When the user wants to review footage or a scenario before editing, run Stage 1 first. Use a fresh output folder. For Drive, pass the folder URL as `--input`. On macOS, AIVIS can read the folder from `AIVIS_SYNCED_DRIVE_FOLDER` when its Drive ID matches the URL.

```bash
aivis-studio review --input ./footage --scenario "Show the building controls and the result." --deep-scan --output ./runs/review
```

Compare the source list with the recordings in every subfolder. Read the timeline for each recording in `indexes/`. Check `watch_audit.json` for complete coverage and passing frame checks. If any recording is missing or fails, report it and retry before recommending moments. A contact sheet alone cannot establish what happens between frames. Use `ranked.json` to report source times, scores and what viewers can see. Wait for the user's go-ahead before cutting if they asked for review first.

For an approved cut, replace `--manifest ./stage1/manifest.json` with `--input ./footage` to run Stage 1 from `plan` or `produce`.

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

Use the same run folder for each step. These examples use the director selected during setup.

1. After planning, review `BRIEF.md`, `STORYBOARD.md`, `SCRIPT.md`, and `edl.json` in the run folder. To change the plan before compiling, edit `blueprint.json`.
   ```bash
   aivis-studio plan --manifest ./stage1/manifest.json --scenario "Show the last lap with the original sound." --output ./runs/edit
   ```
2. Build `projects/9x16/` and `projects/16x9/` without narration. Pass music, graphics, and caption options to `compose`.
   ```bash
   aivis-studio compose --run ./runs/edit --tts-provider none
   ```
3. Open the cut in the browser. Use **Ask AIVIS** or select a layer and choose **Comment with AIVIS**. The panel opens in **Quick edit**. To edit entire scenes, select **Composition** at the top. Type the request and press **Apply** to save changes immediately in the open format. One **Undo** restores the previous timeline.
   ```bash
   aivis-studio edit --run ./runs/edit --format 9x16 --tts-provider none
   ```
   **Quick edit** sends the director the prompt, recent messages, selection, playhead time and editable properties. Use it for changes like a longer title or quieter music.

   **Composition** sends the prompt and context along with the open format’s `index.html`, project asset names and available durations. Move the playhead to the cut and ask for an edit such as “Insert a two-second card here, animate a border around the text and shift the remaining scenes.” You can also reorder or remove scenes, change video and audio clips, edit subtitles and create custom effects. HyperFrames runs generated code immediately. Use trusted projects.

   The example disables provider audio for this editor session. AIVIS can reuse local assets or make a fast whoosh, heavy whoosh, bass impact, riser, glitch or pop offline. Omit `--tts-provider none` from `edit` to use your configured provider. New narration and custom ElevenLabs sounds can spend credits without another prompt. Undo keeps the files for Redo.

   To review the other format, repeat the command with `--format 16x9`. Inspect saved edits with `aivis-studio catch-up --run ./runs/edit`. Add `--desktop` to `edit` only for a separate copy in HyperFrames Desktop. The copy lives in `handoffs/`. Desktop edits leave the browser timelines unchanged.

4. Check both layouts. The critic runs HyperFrames lint and layout checks, captures frames, and scores the images. With `GEMINI_API_KEY` set, Gemini receives the frames first, even if another director planned the edit. See the [security policy](https://github.com/msk-one/aivis-studio/blob/main/SECURITY.md) for provider details. Use `--max-repairs 0` to preserve manual edits. For automatic repairs, copy `projects/` outside the run folder first, then omit that flag. A repair can rebuild both projects.
   ```bash
   aivis-studio critique --run ./runs/edit --max-repairs 0
   ```
5. Render both videos and master the audio at -14 LUFS. Studio renders the saved timelines and uses their trimmed lengths to verify the files. For cloud rendering, add `--render-target cloud --hf-mode heygen`.
   ```bash
   aivis-studio render --run ./runs/edit
   ```

If the user requests a share link, use `aivis-studio share --run ./runs/edit --format 9x16 --hf-mode heygen`.

## Export to Kino

Run `aivis-studio kino export --run ./runs/edit --format 9x16` or open **Ask AIVIS** in the browser editor and choose **Export for Kino**. Pass the run folder you used for `compose` or `produce`. The command exports the saved vertical project locally. Use `--format 16x9` for landscape. Keep the folder at the printed path with its media and editable `App.tsx`.

For a local export, stop here. When the user asks to open the project in Kino, choose **Open in Kino** or run `aivis-studio kino open --package "<export folder>"` with the printed path. Opening requires paid Kino Desktop with the [MCP connection](https://kino.ai/docs/mcp) enabled. Kino may upload lower-resolution copies of the media. The command checks the imported timeline against the exported layer times. Review any shader transitions named in the export warnings. Kino uses editable React approximations for these effects. Edits stay in the new Kino project.

## Check the AIVIS videos

After `render` or `produce`, open `publish/final_9x16.mp4` and `publish/final_16x9.mp4` in the run folder. Listen for jumps in volume. Check the opening shot and make sure titles leave the game interface visible in both formats. Review `publish/qa_certificate.json` and `publish/PUBLISH.md` alongside the videos. When rerunning any stage below, pass the original output folder with `--run ./runs/demo` or `--run ./runs/edit`.

- Check `overallPassed` and confirm that `hyperframesMode` matches the requested mode (`local` or `heygen`). Read `vertical.critic.scores` and `landscape.critic.scores`. The default minimum is 82 overall and 75 per criterion. If the score is zero and the notes say the critic never ran, run `critique --max-repairs 0`, then `render` to refresh the certificate.
- In each `postVerify` result, check for loudness between -16.5 and -12.0 LUFS and a `blackFrameRatio` below 0.08.
- If `overallPassed` is false, read `failingCriteria` and `postVerify.issues`. Fix the timeline in Studio or edit `blueprint.json` and rerun `compose`. Back up manual edits outside the run folder before rebuilding. Run `critique --max-repairs 0` and `render` again to verify the fix.
