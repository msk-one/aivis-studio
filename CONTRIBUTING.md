# Contributing to AIVIS Studio

Contributions to AIVIS Studio are most welcome. You can help by improving clip selection, spotting layout problems or testing the editor on Windows, macOS or Linux.

## Report a bug

[Open an issue](https://github.com/msk-one/aivis-studio/issues/new) with your operating system, the command you ran, what you expected and what happened. If the bug depends on a recording, try to reproduce it with a short clip you can share. Strip out passwords, keys, and full paths to files on your system.

Use the [private reporting process](SECURITY.md) for security issues.

## Run the project locally

Install Git, Node.js 22 or later, Bun, FFmpeg with FFprobe, and Chrome or Chromium. Use a recursive clone so Git fetches both AIVIS Stage 1 and HyperFrames.

```bash
git clone --recurse-submodules https://github.com/msk-one/aivis-studio.git
cd aivis-studio
npm ci
npm run setup:hyperframes
npm run generate:sfx
npm run build
node dist/cli.js doctor
```

If you already cloned the repository without its submodules, run `git submodule update --init --recursive` before setup.

You can run the tests without provider credentials. To try a real edit, run `node dist/cli.js setup --local` and follow the [first cut instructions](README.md#make-your-first-cut) for your recordings or manifest.

Run `npm run build` after changing TypeScript in `src/`. For changes to the bundled editor under `editor/` or its build hooks in `scripts/build-editor.mjs`, run `npm run build:editor` and rerun `node dist/cli.js edit --run ./runs/race --format 9x16` with the folder of a composed project. The hooks apply to the pinned HyperFrames source during the build.

## Write and test a change

- Use `.js` extensions for relative TypeScript imports, as in `import { foo } from "./bar.js"`. The project uses ESM with `NodeNext`.
- Keep shared types in `src/types/core.ts` and the corresponding Zod schemas in `src/schemas/`.
- Keep local HyperFrames editing and rendering usable without HeyGen credentials. Gate HeyGen operations such as `cloud`, `share` and `media-use` behind `HYPERFRAMES_MODE=heygen`.
- Add a focused Vitest case for each change. For a bug, confirm that the test fails before the fix. Use mock clients and generate synthetic FFmpeg clips in a temporary directory so the suite can run without live keys.
- Keep API keys, private folder IDs, personal email addresses and machine-specific paths out of the repository, including examples and fixtures.

```bash
npm run typecheck
npm run build
npm test
```

The GSAP playback test uses a local Chrome installation and a temporary browser profile. If it skips on your machine, set `CHROME_PATH` to the browser executable and rerun the test.

## Before opening a pull request

- [ ] Type checking, the build and the test suite pass.
- [ ] Tests cover the new behavior.
- [ ] CLI help and the [README](README.md) match any command or flag changes.

## License

By contributing, you agree that your contributions will be licensed under the [Apache License, Version 2.0](LICENSE).
