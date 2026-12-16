import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { DirectorModelId, StudioConfig } from "./types/core.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

const MODEL_ALIASES: Readonly<Record<string, DirectorModelId>> = {
  "gemini-4-carbon": "gemini-4-carbon",
  carbon: "gemini-4-carbon",
  "astra-6.3": "astra-6.3",
  "gpt-6.3-astra": "astra-6.3",
  astra: "astra-6.3",
  "fable-5.2": "fable-5.2",
  "claude-fable-5-2": "fable-5.2",
  fable: "fable-5.2",
};

export function normalizeDirectorModelId(raw: string | undefined): DirectorModelId {
  if (!raw || !raw.trim()) {
    return "gemini-4-carbon";
  }
  const normalized = MODEL_ALIASES[raw.trim().toLowerCase()];
  if (!normalized) {
    throw new Error(
      `Unsupported director model "${raw}". Expected one of: gemini-4-carbon, astra-6.3 (gpt-6.3-astra), fable-5.2 (claude-fable-5-2).`,
    );
  }
  return normalized;
}

function parseOptionalNumber(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseFps(raw: string | undefined, fallback: 30 | 60): 30 | 60 {
  if (raw === "30") return 30;
  if (raw === "60") return 60;
  return fallback;
}

function maskKey(key: string | undefined): string {
  if (!key || !key.trim()) {
    return "<unset>";
  }
  const trimmed = key.trim();
  if (trimmed.length <= 8) {
    return "****";
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)} (len=${trimmed.length})`;
}

export function loadStudioConfig(overrides: Partial<StudioConfig> = {}): StudioConfig {
  const repoRoot = path.resolve(overrides.repoRoot ?? DEFAULT_REPO_ROOT);

  // Load .env from repoRoot (without clobbering already-set environment variables)
  const envPath = path.join(repoRoot, ".env");
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  } else {
    dotenv.config({ override: false });
  }

  const aivisSubmoduleDir = path.resolve(
    overrides.aivisSubmoduleDir ?? path.join(repoRoot, "submodules", "aivis"),
  );
  const hyperframesSubmoduleDir = path.resolve(
    overrides.hyperframesSubmoduleDir ?? path.join(repoRoot, "submodules", "hyperframes"),
  );
  const hyperframesCliBin = path.resolve(
    overrides.hyperframesCliBin ??
      path.join(hyperframesSubmoduleDir, "packages", "cli", "bin", "hyperframes.mjs"),
  );
  const vendorAssetsDir = path.resolve(
    overrides.vendorAssetsDir ?? path.join(repoRoot, "assets", "vendor"),
  );
  const sfxAssetsDir = path.resolve(
    overrides.sfxAssetsDir ?? path.join(repoRoot, "assets", "sfx"),
  );

  const directorModel = overrides.directorModel
    ? normalizeDirectorModelId(overrides.directorModel)
    : normalizeDirectorModelId(process.env.AIVIS_STUDIO_MODEL);

  const geminiApiKey = overrides.geminiApiKey ?? process.env.GEMINI_API_KEY?.trim() ?? undefined;
  const openaiApiKey = overrides.openaiApiKey ?? process.env.OPENAI_API_KEY?.trim() ?? undefined;
  const anthropicApiKey =
    overrides.anthropicApiKey ?? process.env.ANTHROPIC_API_KEY?.trim() ?? undefined;
  const chromePath = overrides.chromePath ?? process.env.CHROME_PATH?.trim() ?? undefined;

  const defaultFps: 30 | 60 =
    overrides.defaultFps ?? parseFps(process.env.AIVIS_STUDIO_FPS, 60);

  const criticPassCompositeThreshold =
    overrides.criticPassCompositeThreshold ??
    parseOptionalNumber(process.env.AIVIS_STUDIO_CRITIC_COMPOSITE_THRESHOLD, 82);

  const criticMinCriterionThreshold =
    overrides.criticMinCriterionThreshold ??
    parseOptionalNumber(process.env.AIVIS_STUDIO_CRITIC_MIN_THRESHOLD, 75);

  const maxRepairIterations =
    overrides.maxRepairIterations ??
    Math.max(0, Math.floor(parseOptionalNumber(process.env.AIVIS_STUDIO_MAX_REPAIR_ITERATIONS, 3)));

  return {
    repoRoot,
    aivisSubmoduleDir,
    hyperframesSubmoduleDir,
    hyperframesCliBin,
    vendorAssetsDir,
    sfxAssetsDir,
    directorModel,
    geminiApiKey: geminiApiKey || undefined,
    openaiApiKey: openaiApiKey || undefined,
    anthropicApiKey: anthropicApiKey || undefined,
    chromePath: chromePath || undefined,
    defaultFps,
    criticPassCompositeThreshold,
    criticMinCriterionThreshold,
    maxRepairIterations,
  };
}

export function validateApiKeyForDirector(config: StudioConfig): void {
  switch (config.directorModel) {
    case "gemini-4-carbon": {
      if (!config.geminiApiKey) {
        throw new Error(
          'Missing GEMINI_API_KEY for directorModel "gemini-4-carbon". Set GEMINI_API_KEY in .env or environment variables.',
        );
      }
      return;
    }
    case "astra-6.3": {
      if (!config.openaiApiKey) {
        throw new Error(
          'Missing OPENAI_API_KEY for directorModel "astra-6.3" (gpt-6.3-astra). Set OPENAI_API_KEY in .env or environment variables.',
        );
      }
      return;
    }
    case "fable-5.2": {
      if (!config.anthropicApiKey) {
        throw new Error(
          'Missing ANTHROPIC_API_KEY for directorModel "fable-5.2" (claude-fable-5-2). Set ANTHROPIC_API_KEY in .env or environment variables.',
        );
      }
      return;
    }
    default: {
      const exhaustive: never = config.directorModel;
      throw new Error(`Unsupported director model: ${String(exhaustive)}`);
    }
  }
}

export interface SafeStudioConfigSummary {
  repoRoot: string;
  aivisSubmoduleDir: string;
  hyperframesSubmoduleDir: string;
  hyperframesCliBin: string;
  vendorAssetsDir: string;
  sfxAssetsDir: string;
  directorModel: DirectorModelId;
  geminiApiKey: string;
  openaiApiKey: string;
  anthropicApiKey: string;
  chromePath: string;
  defaultFps: 30 | 60;
  criticPassCompositeThreshold: number;
  criticMinCriterionThreshold: number;
  maxRepairIterations: number;
}

export function safeConfigSummary(config: StudioConfig): SafeStudioConfigSummary {
  return {
    repoRoot: config.repoRoot,
    aivisSubmoduleDir: config.aivisSubmoduleDir,
    hyperframesSubmoduleDir: config.hyperframesSubmoduleDir,
    hyperframesCliBin: config.hyperframesCliBin,
    vendorAssetsDir: config.vendorAssetsDir,
    sfxAssetsDir: config.sfxAssetsDir,
    directorModel: config.directorModel,
    geminiApiKey: maskKey(config.geminiApiKey),
    openaiApiKey: maskKey(config.openaiApiKey),
    anthropicApiKey: maskKey(config.anthropicApiKey),
    chromePath: config.chromePath ?? "<auto>",
    defaultFps: config.defaultFps,
    criticPassCompositeThreshold: config.criticPassCompositeThreshold,
    criticMinCriterionThreshold: config.criticMinCriterionThreshold,
    maxRepairIterations: config.maxRepairIterations,
  };
}
