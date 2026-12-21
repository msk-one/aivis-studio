import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type {
  DirectorAuthMode,
  DirectorModelId,
  HyperFramesMode,
  StudioConfig,
  TtsProviderId,
} from "./types/core.js";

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

export function normalizeDirectorAuthMode(raw: string | undefined): DirectorAuthMode {
  if (!raw || !raw.trim()) return "auto";
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "auto") return "auto";
  if (cleaned === "subscription" || cleaned === "sub" || cleaned === "cli" || cleaned === "byos") {
    return "subscription";
  }
  if (cleaned === "api-key" || cleaned === "apikey" || cleaned === "key" || cleaned === "byok") {
    return "api-key";
  }
  throw new Error(
    `Unsupported director auth mode "${raw}". Expected one of: auto, subscription, api-key.`,
  );
}

export function resolveUserConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.AIVIS_STUDIO_CONFIG_DIR?.trim()) {
    return path.resolve(env.AIVIS_STUDIO_CONFIG_DIR.trim());
  }
  if (process.platform === "win32") {
    const appData = env.APPDATA?.trim() || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "aivis-studio");
  }
  const xdg = env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config");
  return path.join(xdg, "aivis-studio");
}

export function resolveUserConfigEnvPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveUserConfigDir(env), ".env");
}

export function normalizeHyperFramesMode(raw: string | undefined): HyperFramesMode {
  if (!raw || !raw.trim()) return "local";
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "local" || cleaned === "oss" || cleaned === "free") return "local";
  if (cleaned === "heygen" || cleaned === "cloud" || cleaned === "full") return "heygen";
  throw new Error(`Unsupported HyperFrames mode "${raw}". Expected "local" or "heygen".`);
}

export function normalizeTtsProvider(raw: string | undefined): TtsProviderId {
  if (!raw || !raw.trim()) return "auto";
  const cleaned = raw.trim().toLowerCase();
  if (
    cleaned === "auto" ||
    cleaned === "elevenlabs" ||
    cleaned === "heygen" ||
    cleaned === "none"
  ) {
    return cleaned;
  }
  throw new Error(
    `Unsupported TTS provider "${raw}". Expected one of: auto, elevenlabs, heygen, none.`,
  );
}

function parseOptionalPositiveNumber(raw: string | undefined): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseOptionalBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (!raw || !raw.trim()) return fallback;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "1" || cleaned === "true" || cleaned === "yes") return true;
  if (cleaned === "0" || cleaned === "false" || cleaned === "no") return false;
  return fallback;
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

  // Load project .env first, then user-scoped baseline ~/.config/aivis-studio/.env
  // (never clobbering already-set environment variables or project-level overrides).
  const envPath = path.join(repoRoot, ".env");
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  } else {
    dotenv.config({ override: false });
  }
  const userConfigPath = path.resolve(overrides.userConfigPath ?? resolveUserConfigEnvPath());
  if (fs.existsSync(userConfigPath) && path.resolve(envPath) !== userConfigPath) {
    dotenv.config({ path: userConfigPath, override: false });
  }

  const aivisSubmoduleDir = path.resolve(
    overrides.aivisSubmoduleDir ?? path.join(repoRoot, "submodules", "aivis"),
  );
  const stage1Backend = overrides.stage1Backend ?? process.env.AIVIS_GEMINI_BACKEND?.trim() ?? "api";
  if (stage1Backend !== "api" && stage1Backend !== "antigravity") {
    throw new Error("AIVIS_GEMINI_BACKEND must be api or antigravity.");
  }
  const hyperframesSubmoduleDir = path.resolve(
    overrides.hyperframesSubmoduleDir ?? path.join(repoRoot, "submodules", "hyperframes"),
  );
  const submoduleCliBin = path.join(
    hyperframesSubmoduleDir,
    "packages",
    "cli",
    "bin",
    "hyperframes.mjs",
  );
  const submoduleCliBuilt = fs.existsSync(
    path.join(hyperframesSubmoduleDir, "packages", "cli", "dist", "cli.js"),
  );
  const npmHyperframesCliBin = path.join(
    repoRoot,
    "node_modules",
    "hyperframes",
    "bin",
    "hyperframes.mjs",
  );
  const defaultHyperframesCliBin = submoduleCliBuilt
    ? submoduleCliBin
    : fs.existsSync(npmHyperframesCliBin)
      ? npmHyperframesCliBin
      : submoduleCliBin;
  const hyperframesCliBin = path.resolve(overrides.hyperframesCliBin ?? defaultHyperframesCliBin);
  const vendorAssetsDir = path.resolve(
    overrides.vendorAssetsDir ?? path.join(repoRoot, "assets", "vendor"),
  );
  const sfxAssetsDir = path.resolve(
    overrides.sfxAssetsDir ?? path.join(repoRoot, "assets", "sfx"),
  );

  const directorModel = overrides.directorModel
    ? normalizeDirectorModelId(overrides.directorModel)
    : normalizeDirectorModelId(process.env.AIVIS_STUDIO_MODEL);

  const directorAuthMode = overrides.directorAuthMode
    ? normalizeDirectorAuthMode(overrides.directorAuthMode)
    : normalizeDirectorAuthMode(process.env.AIVIS_AUTH_MODE);

  const claudeCliBin = overrides.claudeCliBin ?? process.env.CLAUDE_CLI_BIN?.trim() ?? undefined;
  const codexCliBin = overrides.codexCliBin ?? process.env.CODEX_CLI_BIN?.trim() ?? undefined;

  const hyperframesMode = overrides.hyperframesMode
    ? normalizeHyperFramesMode(overrides.hyperframesMode)
    : normalizeHyperFramesMode(process.env.HYPERFRAMES_MODE);

  const hyperframesCreditLimit =
    overrides.hyperframesCreditLimit ??
    parseOptionalPositiveNumber(process.env.HYPERFRAMES_CREDIT_LIMIT);

  const ttsProvider = overrides.ttsProvider
    ? normalizeTtsProvider(overrides.ttsProvider)
    : normalizeTtsProvider(process.env.TTS_PROVIDER);

  const elevenlabsApiKey =
    overrides.elevenlabsApiKey ?? process.env.ELEVENLABS_API_KEY?.trim() ?? undefined;
  const elevenlabsVoiceId =
    (overrides.elevenlabsVoiceId ?? process.env.ELEVENLABS_VOICE_ID?.trim()) ||
    "SAz9YHcvj6GT2YYXdXww";
  const elevenlabsModelId =
    (overrides.elevenlabsModelId ?? process.env.ELEVENLABS_MODEL_ID?.trim()) ||
    "eleven_multilingual_v2";

  const heygenApiKey =
    overrides.heygenApiKey ??
    process.env.HEYGEN_API_KEY?.trim() ??
    process.env.HYPERFRAMES_API_KEY?.trim() ??
    undefined;
  const heygenVoiceId =
    overrides.heygenVoiceId ?? process.env.HEYGEN_VOICE_ID?.trim() ?? undefined;

  const bgmFilePath = overrides.bgmFilePath ?? process.env.BGM_FILE?.trim() ?? undefined;
  const generativeGraphics =
    overrides.generativeGraphics ?? parseOptionalBoolean(process.env.GENERATIVE_GRAPHICS, false);
  const brandStylePath =
    overrides.brandStylePath ?? process.env.AIVIS_BRAND_STYLE_PATH?.trim() ?? undefined;
  const viralPlaybookPath =
    overrides.viralPlaybookPath ?? process.env.AIVIS_VIRAL_PLAYBOOK_PATH?.trim() ?? undefined;
  const burnCaptions9x16 =
    overrides.burnCaptions9x16 ?? parseOptionalBoolean(process.env.AIVIS_BURN_CAPTIONS_9X16, true);
  const burnCaptions16x9 =
    overrides.burnCaptions16x9 ?? parseOptionalBoolean(process.env.AIVIS_BURN_CAPTIONS_16X9, false);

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
    Math.max(0, Math.floor(parseOptionalNumber(process.env.AIVIS_STUDIO_MAX_REPAIR_ITERATIONS, 1)));

  return {
    repoRoot,
    aivisSubmoduleDir,
    stage1Backend,
    agyBin: overrides.agyBin ?? (process.env.AIVIS_AGY_BIN?.trim() || "agy"),
    hyperframesSubmoduleDir,
    hyperframesCliBin,
    vendorAssetsDir,
    sfxAssetsDir,
    directorModel,
    directorAuthMode,
    claudeCliBin: claudeCliBin || undefined,
    codexCliBin: codexCliBin || undefined,
    userConfigPath,
    hyperframesMode,
    hyperframesCreditLimit,
    ttsProvider,
    elevenlabsApiKey: elevenlabsApiKey || undefined,
    elevenlabsVoiceId,
    elevenlabsModelId,
    heygenApiKey: heygenApiKey || undefined,
    heygenVoiceId: heygenVoiceId || undefined,
    bgmFilePath: bgmFilePath || undefined,
    generativeGraphics,
    brandStylePath: brandStylePath || undefined,
    viralPlaybookPath: viralPlaybookPath || undefined,
    burnCaptions9x16,
    burnCaptions16x9,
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
  stage1Backend: NonNullable<StudioConfig["stage1Backend"]>;
  hyperframesSubmoduleDir: string;
  hyperframesCliBin: string;
  vendorAssetsDir: string;
  sfxAssetsDir: string;
  directorModel: DirectorModelId;
  directorAuthMode: DirectorAuthMode;
  hyperframesMode: HyperFramesMode;
  hyperframesCreditLimit?: number;
  ttsProvider: TtsProviderId;
  elevenlabsApiKey: string;
  heygenApiKey: string;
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
    stage1Backend: config.stage1Backend ?? "api",
    hyperframesSubmoduleDir: config.hyperframesSubmoduleDir,
    hyperframesCliBin: config.hyperframesCliBin,
    vendorAssetsDir: config.vendorAssetsDir,
    sfxAssetsDir: config.sfxAssetsDir,
    directorModel: config.directorModel,
    directorAuthMode: config.directorAuthMode ?? "auto",
    hyperframesMode: config.hyperframesMode,
    hyperframesCreditLimit: config.hyperframesCreditLimit,
    ttsProvider: config.ttsProvider,
    elevenlabsApiKey: maskKey(config.elevenlabsApiKey),
    heygenApiKey: maskKey(config.heygenApiKey),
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
