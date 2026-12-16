# Contributing to AIVIS Studio

Thank you for contributing to **AIVIS Studio**! Contributions that strengthen the editorial pipeline, visual critic accuracy, HyperFrames compiler and Studio integration, or cross-platform reliability are welcome.

## Development Setup

1. **Prerequisites**:
   - Node.js `>= 22.0.0`
   - FFmpeg & FFprobe available on `PATH`
   - Git with submodule support
2. **Clone & Install**:
   ```bash
   git clone --recurse-submodules https://github.com/msk-one/aivis-studio.git
   cd aivis-studio
   npm install
   npm run generate:sfx
   ```
3. **Verify Typechecking, Build & Tests**:
   ```bash
   npm run typecheck
   npm run build
   npm test
   ```

## Architecture Conventions

- **TypeScript ESM (`NodeNext`)**: Always use `.js` extensions on relative imports (`import { foo } from "./bar.js"`).
- **Single Source of Truth for Contracts**: Cross-module TypeScript types live in `src/types/core.ts`, paired with runtime Zod schemas in `src/schemas/`.
- **Respect `HYPERFRAMES_MODE`**: Default behavior (`local`) must work completely offline/free with local Chrome/FFmpeg and without requiring cloud credentials. Any cloud command (`cloud`, `share`, `media-use`) must remain gated behind `HYPERFRAMES_MODE=heygen`.
- **Zero Secrets or Machine-Specific Paths**: Never commit real API keys, private folder IDs, personal emails, or absolute local filesystem paths in source code, tests, docs, or fixtures.
- **Deterministic Offline Tests**: Unit and integration tests must run cleanly without live API keys by injecting mock clients and generating synthetic FFmpeg fixtures inside temporary directories.

## Pull Request Checklist

- [ ] `npm run typecheck` passes with zero errors
- [ ] `npm run build` succeeds cleanly
- [ ] `npm test` passes on all test suites
- [ ] New features or bug fixes include focused Vitest coverage
- [ ] CLI help text and `README.md` are updated if flags or commands changed

## License

By contributing, you agree that your contributions will be licensed under the [Apache License, Version 2.0](LICENSE).
