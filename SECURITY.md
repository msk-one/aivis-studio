# Security policy

## Report a vulnerability

Should you discover any security issues with AIVIS Studio, please report them to us privately via GitHub Security Advisories. Do not include information about the issue in a public GitHub issue.

Use the repository's [security page](https://github.com/msk-one/aivis-studio/security). Tell us which command or part of the editor is affected, how to reproduce the issue and what could happen. If you have a fix in mind, include it. Ensure no passwords, other sensitive information, or non-public video clips are included.

Please give us time to investigate and coordinate a fix before you publish the details.

## What leaves your machine

- **Manual edits and local renders.** HyperFrames uses Chrome, FFmpeg and the files in your project. Dragging a clip edge sends no request to the director. The default `HYPERFRAMES_MODE=local` removes HeyGen credentials and `HYPERFRAMES_API_KEY` from the HyperFrames child process. [The runner](src/hyperframes/oss-runner.ts) checks which commands and options the selected mode permits.
- **Ask AIVIS.** When you press **Apply**, the [editor](src/editor/server.ts) sends the selected director your prompt, recent messages from that mode, selection and playhead time. Quick edit includes editable properties. Composition includes the open format’s HTML, inline scripts, asset names and available durations. Keep secrets out of project files. AIVIS can send one more request to correct an invalid edit.
- **Generated code and audio.** Use Composition only with projects and directors you trust. HyperFrames runs generated code immediately in the preview and again during rendering. The editor checks the source for common mistakes. Those checks cannot make arbitrary JavaScript safe. Audio generation can send narration to your configured voice provider or a sound description to ElevenLabs and spend credits without further confirmation. Undo restores the timeline and keeps generated files. It cannot reverse charges. Pass `--tts-provider none` to `edit` to disable provider audio.
- **Planning and review.** The director can receive clip descriptions and filmstrips during planning. With `GEMINI_API_KEY` set, the [visual critic](src/critic/rubric.ts) sends sampled frames and contact sheets to Gemini first. Without that key, or after certain access or quota errors, it can use the selected director. The optional `--generative-graphics` flag also uses Gemini for badges and thumbnails.
- **Footage and narration.** Stage 1 sends recordings to Google for analysis. The API uses video proxies. With `AIVIS_GEMINI_BACKEND=antigravity`, the signed-in CLI sends video segments with audio, sampled frames and the brief. If that login fails, Stage 1 stops. Using a verified manifest skips indexing. Your chosen narration provider, ElevenLabs or HeyGen, receives the script. Topic research sends search terms to YouTube.
- **HeyGen.** Use `HYPERFRAMES_MODE=heygen` or `--hf-mode heygen` to enable cloud rendering, sharing, the media catalog and other HeyGen commands. A cloud render uploads a project archive with its media. The `share` command uploads the rendered video for review and leaves the editable source out by default. You can set a project credit limit with `HYPERFRAMES_CREDIT_LIMIT` or `--hf-credit-limit`.
- **Kino.** Exporting saves a local copy. Opening it connects to Kino Desktop on the same machine and imports the media into a new project. Kino may [upload lower-resolution copies](https://kino.ai/docs/storage). Treat the editable `App.tsx` as source code and open packages you trust.

## Credentials and files

[`redactSecrets()`](src/security.ts) masks configured secrets and common API key, bearer token, header and query parameter patterns in diagnostics. Check logs before sharing them. Keep real values in the environment or an ignored `.env` file. Use [`.env.example`](.env.example) for placeholders.

`ensureWithinDirectory` checks paths against the intended folder, including traversal attempts and links that lead outside it. The [brand kit loader](src/brand/style-kit.ts) skips symbolic links and limits text and token files to 512 KB and inline SVGs to 24 KB.

The [overlay sanitizer](src/compiler/overlay-sanitizer.ts) filters overlay HTML and CSS during compilation. It does not filter the JavaScript that Composition adds to a saved project. The brand loader also checks CSS and inline SVG logos. These checks restrict tags, attributes, CSS properties and URLs.

[YouTube discovery](src/research/youtube-discovery.ts) validates video IDs before using them in URLs or filenames. It limits response sizes and sets a 15-second timeout on requests.

## Dependencies

Compiled projects include local scripts and fonts under `assets/vendor/`. Check the installed dependency tree with `npm audit` when reviewing a dependency change.
