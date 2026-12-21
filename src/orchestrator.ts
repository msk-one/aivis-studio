import { openDesktop } from "./editor/desktop.js";
import { savedCaptions } from "./editor/captions.js";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { resolveStage1Bundle } from "./aivis/bridge.js";
import { selectVarietyBalancedClips } from "./aivis/variety.js";
import {
  applyBrandKitToBlueprint,
  loadBrandStyleKit,
} from "./brand/index.js";
import {
  compileDualHyperFramesProjects,
  type FormatVisualTweaks,
} from "./compiler/index.js";
import {
  loadStudioConfig,
  safeConfigSummary,
  type SafeStudioConfigSummary,
} from "./config.js";
import {
  runCriticRepairLoop,
  type CriticOssRunnerLike,
  type CriticRepairLoopResult,
  type DecisionClientLike,
} from "./critic/index.js";
import { createStudioDirector } from "./directors/factory.js";
import { prepareClipMediaPreps } from "./directors/media-prep.js";
import {
  probeClaudeSubscription,
  probeCodexSubscription,
  resolveEffectiveDirectorAuth,
} from "./directors/subscription-cli.js";
import {
  assertHyperFramesCommandAllowed,
  buildHyperFramesChildEnv,
  createHyperFramesRunner,
  extractJsonPayload,
  HyperFramesModeError,
  resolveDefaultChromePath,
  type CatchUpResult,
  type HyperFramesRunner,
  type OpenEditorResult,
} from "./hyperframes/index.js";
import {
  ensureBundledSfxAssets,
  generateThumbnails,
  synthesizeMediaBundle,
  type MediaSynthesisClients,
} from "./media/index.js";
import {
  assemblePublishBundle,
  detectPreferredVideoEncoder,
  masterVideoWithLoudnorm,
  verifyRenderedVideo,
  writeSubtitleSidecars,
} from "./publish/index.js";
import { loadViralPlaybook } from "./research/index.js";
import {
  createTikTokStyleCaptions,
  solveTimeline,
} from "./remotion-bridge/index.js";
import {
  ensureWithinDirectory,
  redactSecrets,
  stripHeygenEnv,
} from "./security.js";
import type { GeneratePublishCopyInput } from "./directors/types.js";
import type {
  AspectFormat,
  BrandStyleKit,
  CriticEvaluation,
  DirectorAuthMode,
  DirectorModelId,
  DualCompiledProjects,
  EditBlueprint,
  HyperFramesCheckResult,
  HyperFramesLintResult,
  HyperFramesMode,
  PublishArtifacts,
  PublishCopy,
  RenderTarget,
  RepairIterationRecord,
  ResolvedStage1Bundle,
  StudioConfig,
  StudioDirector,
  SynthesizedMediaBundle,
  TopicViralPlaybook,
  TtsProviderId,
} from "./types/core.js";

const execFileAsync = promisify(execFile);

export interface DoctorCheckItem {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  hyperframesMode: HyperFramesMode;
  ossBoundaryVerified: boolean;
  checks: DoctorCheckItem[];
  configSummary: SafeStudioConfigSummary;
}

export interface StudioRuntimeOverrides {
  directorAuthMode?: DirectorAuthMode;
  hyperframesMode?: HyperFramesMode;
  hyperframesCreditLimit?: number;
  ttsProvider?: TtsProviderId;
  bgmFilePath?: string;
  generativeGraphics?: boolean;
  brandStylePath?: string;
  viralPlaybookPath?: string;
  burnCaptions9x16?: boolean;
  burnCaptions16x9?: boolean;
}

export interface PersistedRunState {
  schemaVersion: "1.0.0";
  runId: string;
  createdAtUtc: string;
  scenarioPrompt: string;
  manifestPath: string;
  directorModel: DirectorModelId;
  fps: 30 | 60;
  blueprintPath: string;
  edlPath: string;
  brandStylePath?: string;
  viralPlaybookPath?: string;
  burnCaptions9x16?: boolean;
  burnCaptions16x9?: boolean;
  media?: SynthesizedMediaBundle;
  projects?: DualCompiledProjects;
  visualTweaks?: Partial<Record<AspectFormat, FormatVisualTweaks>>;
  critic?: {
    passed: boolean;
    iterationsRun: number;
    vertical: {
      lint: HyperFramesLintResult;
      check: HyperFramesCheckResult;
      critic: CriticEvaluation;
      repairHistory: RepairIterationRecord[];
    };
    landscape: {
      lint: HyperFramesLintResult;
      check: HyperFramesCheckResult;
      critic: CriticEvaluation;
      repairHistory: RepairIterationRecord[];
    };
  };
}

export interface PlanOptions extends StudioRuntimeOverrides {
  manifestPath?: string;
  inputSource?: string;
  scenarioPrompt: string;
  directorModel?: DirectorModelId;
  maxClips?: number;
  targetDurationSec?: number;
  fps?: 30 | 60;
  outputDir?: string;
  config?: StudioConfig;
  director?: StudioDirector;
  onProgress?: (message: string) => void;
}

export interface PlanResult {
  runId: string;
  runDir: string;
  bundle: ResolvedStage1Bundle;
  blueprint: EditBlueprint;
  briefPath: string;
  storyboardPath: string;
  scriptPath: string;
  edlPath: string;
  blueprintPath: string;
}

export interface ComposeOptions extends StudioRuntimeOverrides {
  runDir: string;
  directorModel?: DirectorModelId;
  config?: StudioConfig;
  mediaClients?: MediaSynthesisClients;
  onProgress?: (message: string) => void;
}

export interface ComposeResult {
  runId: string;
  runDir: string;
  blueprint: EditBlueprint;
  bundle: ResolvedStage1Bundle;
  media: SynthesizedMediaBundle;
  projects: DualCompiledProjects;
}

export interface CritiqueOptions extends StudioRuntimeOverrides {
  runDir: string;
  directorModel?: DirectorModelId;
  maxRepairIterations?: number;
  config?: StudioConfig;
  director?: StudioDirector;
  runner?: CriticOssRunnerLike;
  ossRunner?: CriticOssRunnerLike;
  decisionClient?: DecisionClientLike;
  onProgress?: (message: string) => void;
}

export interface PreviewOptions extends StudioRuntimeOverrides {
  directorModel?: DirectorModelId;
  runDir: string;
  format: AspectFormat;
  config?: StudioConfig;
  runner?: HyperFramesRunner;
  ossRunner?: HyperFramesRunner;
  onProgress?: (message: string) => void;
}

export interface EditOptions extends StudioRuntimeOverrides {
  directorModel?: DirectorModelId;
  runDir: string;
  format?: AspectFormat;
  preferBrowser?: boolean;
  config?: StudioConfig;
  runner?: HyperFramesRunner;
  ossRunner?: HyperFramesRunner;
  onProgress?: (message: string) => void;
}

export interface CatchUpOptions extends StudioRuntimeOverrides {
  runDir: string;
  config?: StudioConfig;
  runner?: HyperFramesRunner;
  ossRunner?: HyperFramesRunner;
  onProgress?: (message: string) => void;
}

export interface FormatCatchUpSummary {
  format: AspectFormat;
  projectDir: string;
  exists: boolean;
  catchUp: CatchUpResult | null;
  timelineOk: boolean;
  timelineDurationSec: number | null;
  timelineData: unknown;
}

export interface RunCatchUpResult {
  runDir: string;
  vertical: FormatCatchUpSummary;
  landscape: FormatCatchUpSummary;
}

export interface ShareOptions extends StudioRuntimeOverrides {
  runDir: string;
  format?: AspectFormat;
  config?: StudioConfig;
  runner?: HyperFramesRunner;
  ossRunner?: HyperFramesRunner;
  onProgress?: (message: string) => void;
}

export interface ShareResult {
  format: AspectFormat;
  projectDir: string;
  ok: boolean;
  rawOutput: string;
}

export interface RenderOptions extends StudioRuntimeOverrides {
  runDir: string;
  directorModel?: DirectorModelId;
  renderTarget?: RenderTarget;
  noNvenc?: boolean;
  config?: StudioConfig;
  director?: StudioDirector;
  runner?: HyperFramesRunner;
  ossRunner?: HyperFramesRunner;
  mediaClients?: MediaSynthesisClients;
  onProgress?: (message: string) => void;
}

export interface ProduceOptions extends PlanOptions {
  renderTarget?: RenderTarget;
  noNvenc?: boolean;
  maxRepairIterations?: number;
  runner?: HyperFramesRunner;
  ossRunner?: HyperFramesRunner;
  decisionClient?: DecisionClientLike;
  mediaClients?: MediaSynthesisClients;
}

export interface ProduceResult {
  runId: string;
  runDir: string;
  plan: PlanResult;
  compose: ComposeResult;
  critique: CriticRepairLoopResult;
  publish: PublishArtifacts;
}

function createRunId(): string {
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  const stamp = [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    "-",
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
  ].join("");
  const rand = Math.random().toString(36).slice(2, 6);
  return `studio-${stamp}-${rand}`;
}

export function collectConfigSecrets(config?: StudioConfig): string[] {
  if (!config) return [];
  return [
    config.geminiApiKey,
    config.openaiApiKey,
    config.anthropicApiKey,
    config.elevenlabsApiKey,
    config.heygenApiKey,
  ].filter((v): v is string => typeof v === "string" && v.length > 0);
}

function resolveEffectiveConfig(
  baseConfig: StudioConfig | undefined,
  overrides: Partial<StudioConfig>,
): StudioConfig {
  const definedOverrides: Partial<StudioConfig> = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) {
      (definedOverrides as Record<string, unknown>)[key] = value;
    }
  }
  if (!baseConfig) {
    return loadStudioConfig(definedOverrides);
  }
  return {
    ...baseConfig,
    ...definedOverrides,
  };
}

function runtimeOverridesFrom(
  opts: StudioRuntimeOverrides,
  state?: PersistedRunState,
): Partial<StudioConfig> {
  return {
    directorAuthMode: opts.directorAuthMode,
    hyperframesMode: opts.hyperframesMode,
    hyperframesCreditLimit: opts.hyperframesCreditLimit,
    ttsProvider: opts.ttsProvider,
    bgmFilePath: opts.bgmFilePath,
    generativeGraphics: opts.generativeGraphics,
    brandStylePath: opts.brandStylePath ?? state?.brandStylePath,
    viralPlaybookPath: opts.viralPlaybookPath ?? state?.viralPlaybookPath,
    burnCaptions9x16: opts.burnCaptions9x16 ?? state?.burnCaptions9x16,
    burnCaptions16x9: opts.burnCaptions16x9 ?? state?.burnCaptions16x9,
  };
}

export function extractTimelineDurationSec(data: unknown): number | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const nested =
    record.timeline && typeof record.timeline === "object"
      ? (record.timeline as Record<string, unknown>)
      : null;

  const candidates = [
    nested?.duration,
    nested?.totalDurationSec,
    record.duration,
    record.totalDurationSec,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
      return candidate;
    }
  }
  return null;
}

export function scrubErrorMessage(err: unknown, config?: StudioConfig): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactSecrets(raw, collectConfigSecrets(config));
}

async function probeBinaryVersion(
  bin: string,
  args: string[],
): Promise<{ ok: boolean; versionLine: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: 15_000,
      windowsHide: true,
    });
    const combined = `${String(stdout ?? "")}\n${String(stderr ?? "")}`.trim();
    const firstLine = combined.split(/\r?\n/)[0]?.trim() || "available";
    return { ok: true, versionLine: firstLine };
  } catch (err) {
    return {
      ok: false,
      versionLine: err instanceof Error ? err.message : String(err),
    };
  }
}

async function loadRunState(runDir: string): Promise<PersistedRunState> {
  const resolvedRunDir = path.resolve(runDir);
  const statePath = ensureWithinDirectory(resolvedRunDir, "studio_state.json");
  if (!existsSync(statePath)) {
    throw new Error(
      `Run state not found at "${statePath}". Run "aivis-studio plan" first.`,
    );
  }
  const raw = await readFile(statePath, "utf8");
  return JSON.parse(raw) as PersistedRunState;
}

async function saveRunState(
  runDir: string,
  state: PersistedRunState,
): Promise<void> {
  const resolvedRunDir = path.resolve(runDir);
  await mkdir(resolvedRunDir, { recursive: true });
  const statePath = ensureWithinDirectory(resolvedRunDir, "studio_state.json");
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

async function loadBlueprintFromRun(
  runDir: string,
  state: PersistedRunState,
): Promise<EditBlueprint> {
  if (state.blueprintPath && existsSync(state.blueprintPath)) {
    const raw = await readFile(state.blueprintPath, "utf8");
    return JSON.parse(raw) as EditBlueprint;
  }
  const fallbackBlueprint = path.join(runDir, "blueprint.json");
  if (existsSync(fallbackBlueprint)) {
    const raw = await readFile(fallbackBlueprint, "utf8");
    return JSON.parse(raw) as EditBlueprint;
  }
  const edlPath = state.edlPath || path.join(runDir, "edl.json");
  if (existsSync(edlPath)) {
    const parsed = JSON.parse(await readFile(edlPath, "utf8")) as {
      blueprint?: EditBlueprint;
    };
    if (parsed.blueprint) {
      return parsed.blueprint;
    }
  }
  throw new Error(
    `Could not locate EditBlueprint in run directory "${runDir}" (expected blueprint.json or edl.json with embedded blueprint).`,
  );
}

function buildFallbackPublishCopy(
  blueprint: EditBlueprint,
  projects: DualCompiledProjects,
): PublishCopy {
  const chapters = projects.landscape.solvedScenes.map((s) => ({
    timestampSec: Math.round(s.timelineStartSec),
    label: s.scene.beatLabel || `Scene ${s.sceneIndex + 1}`,
  }));
  return {
    youtubeTitle: blueprint.title.slice(0, 95),
    shortsTitle: `${blueprint.title.slice(0, 80)} #Shorts`,
    tiktokCaption: blueprint.hookOneLiner || blueprint.title,
    description: `${blueprint.hookOneLiner}\n\n${blueprint.narrativeGoal}`.trim(),
    hashtags: ["gaming", "highlights", "shorts", "aivis"],
    chapters,
    thumbnailHeadline: blueprint.title.toUpperCase().slice(0, 32),
  };
}

/**
 * Runs environment, submodule, HyperFrames mode, vendor/SFX asset, TTS provider, and redacted API key checks.
 */
export async function runDoctor(
  configOverride?: StudioConfig,
): Promise<DoctorReport> {
  const config = configOverride ?? loadStudioConfig();
  const checks: DoctorCheckItem[] = [];

  // 1. Node.js 22+
  const nodeVersion = process.versions.node;
  const nodeMajor = Number(nodeVersion.split(".")[0]);
  checks.push({
    id: "node",
    label: "Node.js 22+",
    status: nodeMajor >= 22 ? "pass" : "fail",
    detail: `v${nodeVersion}`,
  });

  // 2. Bun (optional for workspace builds)
  const bunProbe = await probeBinaryVersion("bun", ["--version"]);
  checks.push({
    id: "bun",
    label: "Bun runtime",
    status: bunProbe.ok ? "pass" : "warn",
    detail: bunProbe.ok
      ? `v${bunProbe.versionLine}`
      : "not on PATH (optional when HyperFrames CLI is built)",
  });

  // 3. FFmpeg + FFprobe + NVENC
  const [ffmpegProbe, ffprobeProbe] = await Promise.all([
    probeBinaryVersion("ffmpeg", ["-version"]),
    probeBinaryVersion("ffprobe", ["-version"]),
  ]);
  const preferredEnc = ffmpegProbe.ok
    ? await detectPreferredVideoEncoder("ffmpeg", true)
    : "libx264";
  checks.push({
    id: "ffmpeg",
    label: "FFmpeg + H.264 encoder",
    status: ffmpegProbe.ok ? "pass" : "fail",
    detail: ffmpegProbe.ok
      ? `${ffmpegProbe.versionLine} (active encoder: ${preferredEnc})`
      : `missing (${ffmpegProbe.versionLine})`,
  });
  checks.push({
    id: "ffprobe",
    label: "FFprobe",
    status: ffprobeProbe.ok ? "pass" : "fail",
    detail: ffprobeProbe.ok ? ffprobeProbe.versionLine : `missing (${ffprobeProbe.versionLine})`,
  });

  // 4. Chrome / Chromium
  const chromePath = resolveDefaultChromePath(config);
  let chromeOk = Boolean(chromePath && existsSync(chromePath));
  let chromeDetail = chromePath ?? "not detected (set CHROME_PATH if needed)";
  if (!chromeOk && process.platform !== "win32") {
    for (const candidate of ["google-chrome", "chromium", "chromium-browser"]) {
      const p = await probeBinaryVersion(candidate, ["--version"]);
      if (p.ok) {
        chromeOk = true;
        chromeDetail = `${candidate}: ${p.versionLine}`;
        break;
      }
    }
  }
  checks.push({
    id: "chrome",
    label: "Local Chrome/Chromium",
    status: chromeOk ? "pass" : "warn",
    detail: chromeDetail,
  });

  // 5. submodules/aivis
  const aivisOk =
    existsSync(config.aivisSubmoduleDir) &&
    (existsSync(path.join(config.aivisSubmoduleDir, "pyproject.toml")) ||
      existsSync(path.join(config.aivisSubmoduleDir, "src")));
  checks.push({
    id: "aivis_submodule",
    label: "submodules/aivis (Stage 1)",
    status: aivisOk ? "pass" : "warn",
    detail: aivisOk
      ? config.aivisSubmoduleDir
      : `not initialized at ${config.aivisSubmoduleDir}`,
  });
  if (config.stage1Backend === "antigravity") {
    const agy = await probeBinaryVersion(config.agyBin || "agy", ["--version"]);
    checks.push({
      id: "stage1_backend", label: "Stage 1 Antigravity subscription",
      status: agy.ok ? "pass" : "fail",
      detail: agy.ok
        ? `agy ${agy.versionLine}. Stage 1 ignores API keys. Check model access with agy models.`
        : "Install agy or set AIVIS_AGY_BIN.",
    });
  }

  // 6. submodules/hyperframes CLI
  const hfCliExists = existsSync(config.hyperframesCliBin);
  const hfSubmoduleHasPkg = existsSync(path.join(config.hyperframesSubmoduleDir, "package.json"));
  const hfCliInSubmodule = path
    .resolve(config.hyperframesCliBin)
    .startsWith(path.resolve(config.hyperframesSubmoduleDir));
  const hfSubmoduleDistExists = existsSync(
    path.join(path.dirname(config.hyperframesCliBin), "..", "dist", "cli.js"),
  );
  const hfCliBuilt = !hfCliInSubmodule || !hfSubmoduleHasPkg || hfSubmoduleDistExists;
  checks.push({
    id: "hyperframes_cli",
    label: "submodules/hyperframes CLI",
    status: hfCliExists && hfCliBuilt ? "pass" : "fail",
    detail: !hfCliExists
      ? `missing at ${config.hyperframesCliBin} (run: git submodule update --init --recursive)`
      : !hfCliBuilt
        ? `submodule present at ${config.hyperframesCliBin} but not built yet (run: npm run setup:hyperframes)`
        : config.hyperframesCliBin,
  });

  // 7. HyperFrames execution mode (local free default vs heygen connected mode)
  let localGuardVerified = false;
  try {
    let blockedCloud = false;
    try {
      assertHyperFramesCommandAllowed("cloud", [], "local");
    } catch (err) {
      blockedCloud = err instanceof HyperFramesModeError;
    }
    const stripped = stripHeygenEnv({
      HEYGEN_API_KEY: "dummy",
      HYPERFRAMES_API_KEY: "dummy",
      SAFE_KEEP: "yes",
    });
    const envClean =
      !("HEYGEN_API_KEY" in stripped) &&
      !("HYPERFRAMES_API_KEY" in stripped) &&
      stripped.SAFE_KEEP === "yes";
    localGuardVerified = blockedCloud && envClean;
  } catch {
    localGuardVerified = false;
  }

  const modeDetail =
    config.hyperframesMode === "heygen"
      ? `HyperFrames mode: heygen (cloud render, share links & HeyGen media enabled${
          config.hyperframesCreditLimit ? `; credit cap=${config.hyperframesCreditLimit}` : ""
        })`
      : "HyperFrames mode: local (free local Chrome/FFmpeg; set HYPERFRAMES_MODE=heygen to enable cloud render, share links & HeyGen media)";

  checks.push({
    id: "hyperframes_mode",
    label: "HyperFrames mode",
    status: localGuardVerified ? "pass" : "fail",
    detail: localGuardVerified ? modeDetail : "mode configuration check failed",
  });

  // 8. Offline vendor assets
  const gsapExists = existsSync(path.join(config.vendorAssetsDir, "gsap.min.js"));
  const shaderExists = existsSync(
    path.join(config.vendorAssetsDir, "hyperframes-shader-transitions.js"),
  );
  const fontsDir = path.join(config.vendorAssetsDir, "fonts");
  const fontFiles = existsSync(fontsDir)
    ? (await readdir(fontsDir)).filter((f) => f.endsWith(".woff2"))
    : [];
  const vendorOk = gsapExists && shaderExists && fontFiles.length >= 3;
  checks.push({
    id: "vendor_assets",
    label: "Offline vendor assets (GSAP, shaders, fonts)",
    status: vendorOk ? "pass" : "fail",
    detail: vendorOk
      ? `gsap.min.js, shaders, ${fontFiles.length} woff2 fonts`
      : `incomplete in ${config.vendorAssetsDir}`,
  });

  // 9. Bundled procedural SFX
  const sfxDir = config.sfxAssetsDir;
  const sfxFiles = existsSync(sfxDir)
    ? (await readdir(sfxDir)).filter((f) => f.endsWith(".wav"))
    : [];
  checks.push({
    id: "sfx_assets",
    label: "Bundled CC0 SFX WAV library",
    status: sfxFiles.length >= 6 ? "pass" : "warn",
    detail:
      sfxFiles.length >= 6
        ? `${sfxFiles.length} WAV files in ${sfxDir}`
        : `${sfxFiles.length}/6 WAV files present (run "npm run generate:sfx" or auto-generated during compose)`,
  });

  // 10. TTS provider configuration
  let ttsStatus: "pass" | "warn" = "pass";
  let ttsDetail = "";
  if (config.ttsProvider === "none") {
    ttsDetail = "none (narration disabled; uses gameplay audio & clip transcripts)";
  } else if (config.ttsProvider === "elevenlabs") {
    if (config.elevenlabsApiKey) {
      ttsDetail = `elevenlabs (voice=${config.elevenlabsVoiceId}, model=${config.elevenlabsModelId})`;
    } else {
      ttsStatus = "warn";
      ttsDetail = "elevenlabs selected, but ELEVENLABS_API_KEY is unset";
    }
  } else if (config.ttsProvider === "heygen") {
    if (config.hyperframesMode === "heygen") {
      ttsDetail = `heygen (Starfish TTS via HyperFrames${config.heygenVoiceId ? `, voice=${config.heygenVoiceId}` : ""})`;
    } else {
      ttsStatus = "warn";
      ttsDetail = "heygen selected, but HYPERFRAMES_MODE=local (pass --hf-mode heygen or set HYPERFRAMES_MODE=heygen)";
    }
  } else {
    const resolvedAuto = config.elevenlabsApiKey
      ? "elevenlabs"
      : config.hyperframesMode === "heygen"
        ? "heygen"
        : "clip-transcripts (set ELEVENLABS_API_KEY or HYPERFRAMES_MODE=heygen for AI voiceover)";
    ttsDetail = `auto -> ${resolvedAuto}`;
  }
  checks.push({
    id: "tts_provider",
    label: "Voiceover provider (TTS)",
    status: ttsStatus,
    detail: ttsDetail,
  });

  // 11. Subscription CLIs (BYOS — OpenAI Codex & Anthropic Claude Code; strictly PII-free)
  const [claudeProbe, codexProbe] = await Promise.all([
    probeClaudeSubscription({ cliBin: config.claudeCliBin }),
    probeCodexSubscription({ cliBin: config.codexCliBin }),
  ]);
  checks.push({
    id: "subscription_clis",
    label: "Subscription CLIs (BYOS)",
    status: "pass",
    detail: `authMode=${config.directorAuthMode ?? "auto"} | claude=${claudeProbe.summary} | codex=${codexProbe.summary}`,
  });

  // 12. Director auth & redacted API keys check
  const summary = safeConfigSummary(config);
  const keySummary = `GEMINI=${summary.geminiApiKey} | OPENAI=${summary.openaiApiKey} | ANTHROPIC=${summary.anthropicApiKey} | ELEVENLABS=${summary.elevenlabsApiKey} | HEYGEN=${summary.heygenApiKey}`;
  let activeKeyValid = false;
  let activeKeyDetail = "";
  try {
    const resolvedAuth = await resolveEffectiveDirectorAuth(config);
    activeKeyValid = true;
    const effort = config.directorModel === "fable-5.2" && resolvedAuth.mode === "subscription" &&
      process.env.AIVIS_CLAUDE_EFFORT === "high" ? " effort=high" : "";
    activeKeyDetail = `director=${config.directorModel}${effort} ready via ${resolvedAuth.mode} (${resolvedAuth.detail}) | ${keySummary}`;
  } catch (err) {
    activeKeyDetail = `${scrubErrorMessage(err, config)} | ${keySummary}`;
  }
  checks.push({
    id: "api_keys",
    label: "Director auth & API keys (redacted)",
    status: activeKeyValid ? "pass" : "warn",
    detail: activeKeyDetail,
  });

  const ok = checks.every((c) => c.status !== "fail");
  return {
    ok,
    hyperframesMode: config.hyperframesMode,
    ossBoundaryVerified: localGuardVerified && config.hyperframesMode === "local",
    checks,
    configSummary: summary,
  };
}

/**
 * Phase 1 (`plan`): resolves Stage 1 bundle, prepares clip filmstrips & RMS summaries,
 * invokes the selected Studio Director, and writes `BRIEF.md`, `STORYBOARD.md`, `SCRIPT.md`,
 * `edl.json`, `blueprint.json`, and `studio_state.json`.
 */
export async function runPlan(options: PlanOptions): Promise<PlanResult> {
  const effectiveConfig = resolveEffectiveConfig(options.config, {
    directorModel: options.directorModel,
    defaultFps: options.fps,
    ...runtimeOverridesFrom(options),
  });

  const director = options.director ?? createStudioDirector(effectiveConfig);

  const runId = createRunId();
  const runDir = path.resolve(
    options.outputDir ?? path.join(effectiveConfig.repoRoot, "runs", runId),
  );
  await mkdir(runDir, { recursive: true });

  options.onProgress?.(`Stage 1: resolving clip bundle into ${runDir}...`);
  const bundle = await resolveStage1Bundle({
    manifestPath: options.manifestPath,
    inputSource: options.inputSource,
    scenarioPrompt: options.scenarioPrompt,
    workDir: runDir,
    config: effectiveConfig,
  });

  const maxClips = Math.max(1, options.maxClips ?? 8);
  const topClipIds = selectVarietyBalancedClips(
    bundle.manifest.clips,
    Math.max(maxClips, 8),
  ).map((c) => c.clip_id);

  options.onProgress?.(
    `Media Prep: probing ${topClipIds.length} variety-balanced clips, generating 5-frame filmstrips & RMS envelopes...`,
  );
  const clipPreps = await prepareClipMediaPreps(bundle, runDir, topClipIds);

  let brandKit: BrandStyleKit | undefined;
  if (effectiveConfig.brandStylePath) {
    options.onProgress?.(`Brand Style Kit: loading ${effectiveConfig.brandStylePath}...`);
    brandKit = await loadBrandStyleKit(effectiveConfig.brandStylePath);
  }

  let viralPlaybook: TopicViralPlaybook | undefined;
  if (effectiveConfig.viralPlaybookPath) {
    options.onProgress?.(`Viral Playbook: loading ${effectiveConfig.viralPlaybookPath}...`);
    viralPlaybook = await loadViralPlaybook(effectiveConfig.viralPlaybookPath);
  }

  const fps: 30 | 60 = options.fps ?? effectiveConfig.defaultFps;
  const targetDurationSec = options.targetDurationSec ?? 45;

  options.onProgress?.(
    `Director (${director.modelId}): planning narrative arc, scenes, voiceover, and overlays...`,
  );
  let blueprint = await director.planEdit({
    scenarioPrompt: options.scenarioPrompt,
    manifest: bundle.manifest,
    resolvedClipPaths: bundle.resolvedClipPaths,
    clipPreps,
    maxClips,
    targetDurationSec,
    fps,
    workDir: runDir,
    ...(brandKit ? { brandKit } : {}),
    ...(viralPlaybook ? { viralPlaybook } : {}),
  });

  if (brandKit) {
    blueprint = applyBrandKitToBlueprint(blueprint, brandKit);
  }

  const timeline = solveTimeline(blueprint, bundle);
  const captionPages9x16 = createTikTokStyleCaptions([], {
    maxDurationSec: timeline.totalDurationSec,
  });
  const captionPages16x9 = createTikTokStyleCaptions([], {
    maxDurationSec: timeline.totalDurationSec,
  });

  const briefPath = path.join(runDir, "BRIEF.md");
  const storyboardPath = path.join(runDir, "STORYBOARD.md");
  const scriptPath = path.join(runDir, "SCRIPT.md");
  const edlPath = path.join(runDir, "edl.json");
  const blueprintPath = path.join(runDir, "blueprint.json");

  await Promise.all([
    writeFile(
      briefPath,
      blueprint.briefMarkdown.trim()
        ? `${blueprint.briefMarkdown.trim()}\n`
        : `# ${blueprint.title}\n\n${blueprint.narrativeGoal}\n`,
      "utf8",
    ),
    writeFile(
      storyboardPath,
      blueprint.storyboardMarkdown.trim()
        ? `${blueprint.storyboardMarkdown.trim()}\n`
        : `# Storyboard — ${blueprint.title}\n`,
      "utf8",
    ),
    writeFile(
      scriptPath,
      blueprint.scriptMarkdown.trim()
        ? `${blueprint.scriptMarkdown.trim()}\n`
        : `# Script — ${blueprint.title}\n`,
      "utf8",
    ),
    writeFile(
      blueprintPath,
      `${JSON.stringify(blueprint, null, 2)}\n`,
      "utf8",
    ),
    writeFile(
      edlPath,
      `${JSON.stringify(
        {
          schemaVersion: blueprint.schemaVersion,
          title: blueprint.title,
          directorModel: blueprint.directorModel,
          fps: blueprint.fps,
          totalDurationSec: timeline.totalDurationSec,
          outroStartSec: timeline.outroStartSec,
          outroDurationSec: timeline.outroDurationSec,
          scenes: timeline.scenes,
          captionPages9x16,
          captionPages16x9,
          blueprint,
        },
        null,
        2,
      )}\n`,
      "utf8",
    ),
  ]);

  const state: PersistedRunState = {
    schemaVersion: "1.0.0",
    runId,
    createdAtUtc: new Date().toISOString(),
    scenarioPrompt: options.scenarioPrompt,
    manifestPath: bundle.manifestPath,
    directorModel: effectiveConfig.directorModel,
    fps,
    blueprintPath,
    edlPath,
    ...(effectiveConfig.brandStylePath
      ? { brandStylePath: path.resolve(effectiveConfig.brandStylePath) }
      : {}),
    ...(effectiveConfig.viralPlaybookPath
      ? { viralPlaybookPath: path.resolve(effectiveConfig.viralPlaybookPath) }
      : {}),
    burnCaptions9x16: effectiveConfig.burnCaptions9x16,
    burnCaptions16x9: effectiveConfig.burnCaptions16x9,
  };
  await saveRunState(runDir, state);

  return {
    runId,
    runDir,
    bundle,
    blueprint,
    briefPath,
    storyboardPath,
    scriptPath,
    edlPath,
    blueprintPath,
  };
}

/**
 * Phase 2 (`compose`): loads `edl.json`/`blueprint.json`, synthesizes TTS, BGM, badges,
 * SFX, and master audio mix, then compiles `projects/9x16/` and `projects/16x9/`.
 */
export async function runCompose(
  options: ComposeOptions,
): Promise<ComposeResult> {
  const runDir = path.resolve(options.runDir);
  const state = await loadRunState(runDir);
  const config = resolveEffectiveConfig(options.config, {
    directorModel: options.directorModel ?? (!options.config ? state.directorModel : undefined),
    defaultFps: !options.config ? state.fps : undefined,
    ...runtimeOverridesFrom(options, state),
  });

  let brandKit: BrandStyleKit | undefined;
  if (config.brandStylePath) {
    options.onProgress?.(`Brand Style Kit: loading ${config.brandStylePath}...`);
    brandKit = await loadBrandStyleKit(config.brandStylePath);
  }

  let blueprint = await loadBlueprintFromRun(runDir, state);
  if (brandKit) {
    blueprint = applyBrandKitToBlueprint(blueprint, brandKit);
  }
  const bundle = await resolveStage1Bundle({
    manifestPath: state.manifestPath,
    workDir: runDir,
    config,
  });

  options.onProgress?.("Ensuring bundled CC0 SFX assets exist...");
  await ensureBundledSfxAssets(config.sfxAssetsDir);

  const timeline = solveTimeline(blueprint, bundle);

  options.onProgress?.(
    "Media Synthesis: generating voiceover, word alignment, BGM, badges, and ducked master audio...",
  );
  const media = await synthesizeMediaBundle({
    blueprint,
    solvedScenes: timeline.scenes,
    bundle,
    workDir: runDir,
    config,
    clients: options.mediaClients,
  });

  options.onProgress?.(
    "Compiler: compiling dual self-contained 9x16 and 16x9 HyperFrames projects...",
  );
  const projects = await compileDualHyperFramesProjects({
    blueprint,
    bundle,
    media,
    runDir,
    config,
    visualTweaks: state.visualTweaks,
    ...(brandKit ? { brandKit } : {}),
  });

  if (config.brandStylePath) {
    state.brandStylePath = path.resolve(config.brandStylePath);
  }
  if (config.viralPlaybookPath) {
    state.viralPlaybookPath = path.resolve(config.viralPlaybookPath);
  }
  state.burnCaptions9x16 = config.burnCaptions9x16;
  state.burnCaptions16x9 = config.burnCaptions16x9;
  state.media = media;
  state.projects = projects;
  await saveRunState(runDir, state);

  return {
    runId: state.runId,
    runDir,
    blueprint,
    bundle,
    media,
    projects,
  };
}

/**
 * Phase 3 (`critique`): runs OSS HyperFrames `lint`, `check`, `snapshot`, `gemini-decision-1`
 * visual scoring, and the autonomous Director repair loop across both `9x16` and `16x9`.
 */
export async function runCritique(
  options: CritiqueOptions,
): Promise<CriticRepairLoopResult> {
  const runDir = path.resolve(options.runDir);
  const state = await loadRunState(runDir);
  if (!state.projects || !state.media) {
    throw new Error(
      `Run "${runDir}" has not been composed yet. Run "aivis-studio compose --run ${runDir}" first.`,
    );
  }

  const config = resolveEffectiveConfig(options.config, {
    directorModel: options.directorModel ?? (!options.config ? state.directorModel : undefined),
    defaultFps: !options.config ? state.fps : undefined,
    maxRepairIterations: options.maxRepairIterations,
    ...runtimeOverridesFrom(options, state),
  });

  let brandKit: BrandStyleKit | undefined;
  if (config.brandStylePath) {
    brandKit = await loadBrandStyleKit(config.brandStylePath);
  }

  const blueprint = await loadBlueprintFromRun(runDir, state);
  const bundle = await resolveStage1Bundle({
    manifestPath: state.manifestPath,
    workDir: runDir,
    config,
  });
  const media = state.media;
  const projects = state.projects;

  const director = options.director ?? createStudioDirector(config);
  const hfRunner = options.runner ?? options.ossRunner ?? createHyperFramesRunner(config);

  const result = await runCriticRepairLoop({
    config,
    director,
    blueprint,
    projects,
    ossRunner: hfRunner,
    decisionClient: options.decisionClient,
    onProgress: options.onProgress,
    recompile: async (updatedBlueprint, _iteration, visualTweaks) => {
      const effectiveBlueprint = brandKit
        ? applyBrandKitToBlueprint(updatedBlueprint, brandKit)
        : updatedBlueprint;
      await writeFile(
        state.blueprintPath,
        `${JSON.stringify(effectiveBlueprint, null, 2)}\n`,
        "utf8",
      );
      return compileDualHyperFramesProjects({
        blueprint: effectiveBlueprint,
        bundle,
        media,
        runDir,
        config,
        visualTweaks,
        ...(brandKit ? { brandKit } : {}),
      });
    },
  });

  await writeFile(
    state.blueprintPath,
    `${JSON.stringify(result.blueprint, null, 2)}\n`,
    "utf8",
  );

  state.projects = result.projects;
  state.visualTweaks = result.visualTweaks;
  state.critic = {
    passed: result.passed,
    iterationsRun: result.iterationsRun,
    vertical: {
      lint: result.vertical.lint,
      check: result.vertical.check,
      critic: result.vertical.critic,
      repairHistory: result.vertical.repairHistory,
    },
    landscape: {
      lint: result.landscape.lint,
      check: result.landscape.check,
      critic: result.landscape.critic,
      repairHistory: result.landscape.repairHistory,
    },
  };
  await saveRunState(runDir, state);

  return result;
}

/**
 * Opens `@hyperframes/studio` browser live preview on `projects/9x16/` or `projects/16x9/`.
 */
export async function runPreview(options: PreviewOptions): Promise<void> {
  const runDir = path.resolve(options.runDir);
  const projectDir = ensureWithinDirectory(
    runDir,
    path.join("projects", options.format),
  );
  if (!existsSync(path.join(projectDir, "index.html"))) {
    throw new Error(
      `Compiled HyperFrames project not found at "${projectDir}". Run "aivis-studio compose --run ${runDir}" first.`,
    );
  }

  const config = resolveEffectiveConfig(options.config, {directorModel: options.directorModel, ...runtimeOverridesFrom(options)});
  const args = [projectDir];
  assertHyperFramesCommandAllowed("preview", args, config.hyperframesMode);

  const injectedRunner = options.runner ?? options.ossRunner;
  if (injectedRunner) {
    await injectedRunner.runRaw("preview", args);
    return;
  }

  const cliBin = path.resolve(config.hyperframesCliBin);
  const ext = path.extname(cliBin).toLowerCase();
  const isJsEntry = ext === ".mjs" || ext === ".js" || ext === ".cjs";
  const command = isJsEntry ? process.execPath : cliBin;
  const spawnArgs = isJsEntry ? [cliBin, "preview", ...args] : ["preview", ...args];

  options.onProgress?.(
    `Launching HyperFrames Studio browser preview for ${options.format} (${projectDir})...`,
  );

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(command, spawnArgs, {
      env: { ...buildHyperFramesChildEnv(config), AIVIS_STUDIO_MODEL: config.directorModel, AIVIS_AUTH_MODE: config.directorAuthMode },
      stdio: "inherit",
      shell: false,
    });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      if (code === 0 || code === null) {
        resolvePromise();
      } else {
        rejectPromise(
          new Error(`HyperFrames Studio preview exited with code ${code}`),
        );
      }
    });
  });
}

export async function runEdit(options: EditOptions): Promise<OpenEditorResult> {
  const format: AspectFormat = options.format ?? "9x16";
  const runDir = path.resolve(options.runDir);
  const projectDir = ensureWithinDirectory(runDir, path.join("projects", format));
  if (!existsSync(path.join(projectDir, "index.html"))) {
    throw new Error(
      `Compiled HyperFrames project not found at "${projectDir}". Run "aivis-studio compose --run ${runDir}" first.`,
    );
  }

  const config = resolveEffectiveConfig(options.config, {directorModel: options.directorModel, ...runtimeOverridesFrom(options)});
  const hfRunner = options.runner ?? options.ossRunner ?? createHyperFramesRunner(config);

  if (options.preferBrowser === false) {
    options.onProgress?.(`Opening a separate ${format} copy in HyperFrames Desktop...`);
    return openDesktop(projectDir, hfRunner);
  }
  options.onProgress?.(`Opening the AIVIS browser editor for ${format}...`);
  if (hfRunner.openInEditor) return hfRunner.openInEditor(projectDir, { preferBrowser: true });
  await hfRunner.runRaw("preview", [projectDir]);
  return { openedWith: "browser-studio", projectDir };
}

async function inspectFormatCatchUp(
  format: AspectFormat,
  runDir: string,
  hfRunner: HyperFramesRunner,
): Promise<FormatCatchUpSummary> {
  const projectDir = ensureWithinDirectory(runDir, path.join("projects", format));
  const exists = existsSync(path.join(projectDir, "index.html"));
  if (!exists) {
    return {
      format,
      projectDir,
      exists: false,
      catchUp: null,
      timelineOk: false,
      timelineDurationSec: null,
      timelineData: null,
    };
  }

  let catchUp: CatchUpResult | null = null;
  try {
    if (hfRunner.catchUp) {
      catchUp = await hfRunner.catchUp(projectDir);
    } else {
      const res = await hfRunner.runRaw("catch-up", [projectDir, "--json"], {
        timeoutMs: 30_000,
      });
      const parsed = extractJsonPayload<{
        project?: string;
        turns?: Array<{ at?: string; asked?: string; did?: string; files?: string[] }>;
        files?: string[];
      }>(res.stdout);
      catchUp = {
        project: parsed?.project ?? projectDir,
        turns: Array.isArray(parsed?.turns) ? parsed.turns : [],
        files: Array.isArray(parsed?.files) ? parsed.files : [],
        rawOutput: [res.stdout, res.stderr].filter(Boolean).join("\n").trim(),
      };
    }
  } catch {
    catchUp = null;
  }

  let timelineOk = false;
  let timelineData: unknown = null;
  let timelineDurationSec: number | null = null;
  try {
    const tl = await hfRunner.timeline(projectDir);
    timelineOk = tl.ok;
    timelineData = tl.data;
    timelineDurationSec = extractTimelineDurationSec(tl.data);
  } catch {
    timelineOk = false;
    timelineData = null;
    timelineDurationSec = null;
  }

  return {
    format,
    projectDir,
    exists: true,
    catchUp,
    timelineOk,
    timelineDurationSec,
    timelineData,
  };
}

/**
 * Runs `hyperframes catch-up` and `hyperframes timeline` on `projects/9x16/` and `projects/16x9/`
 * to inspect any human edits made in the HyperFrames Desktop App or Browser Studio.
 */
export async function runCatchUp(
  options: CatchUpOptions,
): Promise<RunCatchUpResult> {
  const runDir = path.resolve(options.runDir);
  const config = resolveEffectiveConfig(options.config, runtimeOverridesFrom(options));
  const hfRunner = options.runner ?? options.ossRunner ?? createHyperFramesRunner(config);

  options.onProgress?.(`Inspecting HyperFrames Studio edits and timelines in ${runDir}...`);

  const [vertical, landscape] = await Promise.all([
    inspectFormatCatchUp("9x16", runDir, hfRunner),
    inspectFormatCatchUp("16x9", runDir, hfRunner),
  ]);

  return {
    runDir,
    vertical,
    landscape,
  };
}

/**
 * Publishes a shareable HyperFrames review link for `projects/<format>/`.
 * Requires `--hf-mode heygen` (`HYPERFRAMES_MODE=heygen`).
 */
export async function runShare(options: ShareOptions): Promise<ShareResult> {
  const format: AspectFormat = options.format ?? "9x16";
  const runDir = path.resolve(options.runDir);
  const projectDir = ensureWithinDirectory(runDir, path.join("projects", format));
  if (!existsSync(path.join(projectDir, "index.html"))) {
    throw new Error(
      `Compiled HyperFrames project not found at "${projectDir}". Run "aivis-studio compose --run ${runDir}" first.`,
    );
  }

  const config = resolveEffectiveConfig(options.config, runtimeOverridesFrom(options));
  assertHyperFramesCommandAllowed("share", [projectDir], config.hyperframesMode);

  const hfRunner = options.runner ?? options.ossRunner ?? createHyperFramesRunner(config);
  options.onProgress?.(`Creating HyperFrames share link for ${format} (${projectDir})...`);

  if (hfRunner.share) {
    const res = await hfRunner.share(projectDir);
    return {
      format,
      projectDir,
      ok: res.ok,
      rawOutput: res.rawOutput,
    };
  }

  const raw = await hfRunner.runRaw("share", [projectDir], { timeoutMs: 180_000 });
  return {
    format,
    projectDir,
    ok: raw.exitCode === 0,
    rawOutput: [raw.stdout, raw.stderr].filter(Boolean).join("\n").trim(),
  };
}

function makeDefaultEmptyLint(): HyperFramesLintResult {
  return {
    passed: true,
    errorCount: 0,
    warningCount: 0,
    infoCount: 0,
    findings: [],
    rawOutput: "skipped",
  };
}

function makeDefaultEmptyCheck(): HyperFramesCheckResult {
  return {
    passed: true,
    errorCount: 0,
    warningCount: 0,
    findings: [],
    rawOutput: "skipped",
  };
}

function makeDefaultEmptyCritic(format: AspectFormat): CriticEvaluation {
  return {
    format,
    passed: true,
    scores: {
      hookVisualImpact: 0,
      typographyLegibilityAndContrast: 0,
      safeZoneCompliance: 0,
      focalFramingAccuracy: 0,
      visualAestheticCohesion: 0,
      artifactAndClippingFree: 0,
      compositeScore: 0,
      meanConfidence: 0,
    },
    failingCriteria: [],
    notes: ["Visual critic not run prior to render."],
    contactSheetPath: "",
    framePaths: [],
  };
}

/**
 * Phase 4 (`render`): syncs any human HyperFrames Studio UI edits via `catch-up` + `timeline`,
 * renders both `9x16` and `16x9` (locally or via HyperFrames Cloud), applies 2-pass `-14 LUFS`
 * mastering, verifies rendered outputs with FFmpeg/FFprobe, generates copy & thumbnails,
 * and emits the `publish/` bundle.
 */
export async function runRender(
  options: RenderOptions,
): Promise<PublishArtifacts> {
  const runDir = path.resolve(options.runDir);
  const state = await loadRunState(runDir);
  if (!state.projects) {
    throw new Error(
      `Run "${runDir}" has not been composed yet. Run "aivis-studio compose --run ${runDir}" first.`,
    );
  }

  const effectiveConfig = resolveEffectiveConfig(options.config, {
    directorModel: options.directorModel ?? (!options.config ? state.directorModel : undefined),
    defaultFps: !options.config ? state.fps : undefined,
    ...runtimeOverridesFrom(options, state),
  });

  const renderTarget: RenderTarget = options.renderTarget ?? "local";
  if (renderTarget === "cloud") {
    assertHyperFramesCommandAllowed(
      "cloud",
      ["render"],
      effectiveConfig.hyperframesMode,
    );
  }

  const blueprint = await loadBlueprintFromRun(runDir, state);
  const bundle = await resolveStage1Bundle({
    manifestPath: state.manifestPath,
    workDir: runDir,
    config: effectiveConfig,
  });
  const projects = state.projects;
  const hfRunner =
    options.runner ?? options.ossRunner ?? createHyperFramesRunner(effectiveConfig);

  // Best-effort sync with any human edits made in HyperFrames Desktop App or Browser Studio
  let expected9x16DurationSec = projects.vertical.totalDurationSec;
  let expected16x9DurationSec = projects.landscape.totalDurationSec;
  try {
    const sync = await runCatchUp({
      runDir,
      config: effectiveConfig,
      runner: hfRunner,
    });
    const editedCount =
      (sync.vertical.catchUp?.turns.length ?? 0) +
      (sync.landscape.catchUp?.turns.length ?? 0);
    if (editedCount > 0) {
      options.onProgress?.(
        `HyperFrames Catch-Up: detected ${editedCount} Studio edit turn(s); honoring updated timelines.`,
      );
    }
    if (sync.vertical.timelineDurationSec !== null) {
      expected9x16DurationSec = sync.vertical.timelineDurationSec;
    }
    if (sync.landscape.timelineDurationSec !== null) {
      expected16x9DurationSec = sync.landscape.timelineDurationSec;
    }
  } catch {
    // Best-effort only: proceed using compiled project metadata if catch-up/timeline is unavailable
  }

  const rendersDir = path.join(runDir, "renders");
  const publishDir = path.join(runDir, "publish");
  await mkdir(rendersDir, { recursive: true });
  await mkdir(publishDir, { recursive: true });

  const raw9x16Path = path.join(rendersDir, "raw_9x16.mp4");
  const raw16x9Path = path.join(rendersDir, "raw_16x9.mp4");
  const final9x16Path = path.join(publishDir, "final_9x16.mp4");
  const final16x9Path = path.join(publishDir, "final_16x9.mp4");

  if (renderTarget === "cloud") {
    if (!hfRunner.cloudRender) {
      throw new Error(
        "Configured HyperFrames runner does not support cloudRender.",
      );
    }
    options.onProgress?.("Render (cloud): rendering 9x16 vertical HyperFrames project on HyperFrames Cloud...");
    await hfRunner.cloudRender(projects.vertical.projectDir, {
      outputPath: raw9x16Path,
      fps: projects.vertical.fps,
      quality: "delivery",
    });

    options.onProgress?.("Render (cloud): rendering 16x9 landscape HyperFrames project on HyperFrames Cloud...");
    await hfRunner.cloudRender(projects.landscape.projectDir, {
      outputPath: raw16x9Path,
      fps: projects.landscape.fps,
      quality: "delivery",
    });
  } else {
    const preferredEnc = await detectPreferredVideoEncoder("ffmpeg", !options.noNvenc);
    const useGpu = preferredEnc === "h264_nvenc";

    options.onProgress?.(
      `Render (local${useGpu ? ", NVENC GPU" : ""}): rendering 9x16 vertical HyperFrames project...`,
    );
    await hfRunner.render(projects.vertical.projectDir, {
      outputPath: raw9x16Path,
      fps: projects.vertical.fps,
      quality: "looks",
      gpu: useGpu,
    });

    options.onProgress?.(
      `Render (local${useGpu ? ", NVENC GPU" : ""}): rendering 16x9 landscape HyperFrames project...`,
    );
    await hfRunner.render(projects.landscape.projectDir, {
      outputPath: raw16x9Path,
      fps: projects.landscape.fps,
      quality: "looks",
      gpu: useGpu,
    });
  }

  options.onProgress?.("Mastering: applying 2-pass EBU R128 -14 LUFS loudness normalization (stream-copy video)...");
  const [mastering9x16, mastering16x9] = await Promise.all([
    masterVideoWithLoudnorm(raw9x16Path, final9x16Path, {
      preferNvenc: !options.noNvenc,
      streamCopyVideo: true,
    }),
    masterVideoWithLoudnorm(raw16x9Path, final16x9Path, {
      preferNvenc: !options.noNvenc,
      streamCopyVideo: true,
    }),
  ]);

  options.onProgress?.("Post-Verify: inspecting dimensions, blackdetect, silencedetect & LUFS...");
  const [postVerify9x16, postVerify16x9] = await Promise.all([
    verifyRenderedVideo(final9x16Path, {
      format: "9x16",
      width: projects.vertical.width,
      height: projects.vertical.height,
      minDurationSec: Math.max(0.5, expected9x16DurationSec * 0.75),
    }),
    verifyRenderedVideo(final16x9Path, {
      format: "16x9",
      width: projects.landscape.width,
      height: projects.landscape.height,
      minDurationSec: Math.max(0.5, expected16x9DurationSec * 0.75),
    }),
  ]);

  let viralPlaybook: TopicViralPlaybook | undefined;
  if (effectiveConfig.viralPlaybookPath) {
    try {
      viralPlaybook = await loadViralPlaybook(effectiveConfig.viralPlaybookPath);
    } catch {
      // Best-effort playbook load for publish copy
    }
  }

  let copy: PublishCopy;
  try {
    const director = options.director ?? createStudioDirector(effectiveConfig);
    options.onProgress?.(
      `Publish Copy (${director.modelId}): drafting YouTube, Shorts, TikTok & chapter metadata...`,
    );
    const copyInput: GeneratePublishCopyInput = {
      blueprint,
      manifest: bundle.manifest,
      ...(viralPlaybook ? { viralPlaybook } : {}),
    };
    copy = await director.generatePublishCopy(copyInput);
  } catch {
    copy = buildFallbackPublishCopy(blueprint, projects);
  }

  options.onProgress?.("Thumbnails: extracting 9x16 & 16x9 hook frames from rendered masters...");
  const thumbnailInput: Parameters<typeof generateThumbnails>[0] & {
    compiledProjects?: DualCompiledProjects;
    runner?: HyperFramesRunner;
    renderedVideos?: { final9x16Path?: string; final16x9Path?: string };
  } = {
    blueprint,
    solvedScenes: projects.landscape.solvedScenes,
    copy,
    outputDir: publishDir,
    config: effectiveConfig,
    client: options.mediaClients?.graphics,
    compiledProjects: projects,
    runner: hfRunner,
    renderedVideos: {
      final9x16Path,
      final16x9Path,
    },
  };
  const { thumb9x16Path, thumb16x9Path } = await generateThumbnails(thumbnailInput);

  options.onProgress?.("Subtitles: emitting .srt and .vtt closed-caption sidecars...");
  const subtitles = await writeSubtitleSidecars({
    publishDir,
    words: state.media?.allWordsTimeline ?? [],
    captionPages9x16: projects.vertical.captionPages,
    captionPages16x9: projects.landscape.captionPages,
    edited9x16: await savedCaptions(projects.vertical.projectDir),
    edited16x9: await savedCaptions(projects.landscape.projectDir),
    maxDurationSec: Math.max(expected9x16DurationSec, expected16x9DurationSec),
  });

  options.onProgress?.("Publish Bundle: writing PUBLISH.md, publish_metadata.json & qa_certificate.json...");
  const artifacts = await assemblePublishBundle({
    runId: state.runId,
    runDir,
    blueprint,
    copy,
    hyperframesMode: effectiveConfig.hyperframesMode,
    subtitles,
    vertical: {
      finalVideoPath: final9x16Path,
      thumbnailPath: thumb9x16Path,
      lint: state.critic?.vertical.lint ?? makeDefaultEmptyLint(),
      check: state.critic?.vertical.check ?? makeDefaultEmptyCheck(),
      critic: state.critic?.vertical.critic ?? makeDefaultEmptyCritic("9x16"),
      repairHistory: state.critic?.vertical.repairHistory ?? [],
      mastering: mastering9x16,
      postVerify: postVerify9x16,
    },
    landscape: {
      finalVideoPath: final16x9Path,
      thumbnailPath: thumb16x9Path,
      lint: state.critic?.landscape.lint ?? makeDefaultEmptyLint(),
      check: state.critic?.landscape.check ?? makeDefaultEmptyCheck(),
      critic: state.critic?.landscape.critic ?? makeDefaultEmptyCritic("16x9"),
      repairHistory: state.critic?.landscape.repairHistory ?? [],
      mastering: mastering16x9,
      postVerify: postVerify16x9,
    },
  });

  return artifacts;
}

/**
 * Full end-to-end autonomous pipeline: `plan -> compose -> critique (repair loop) -> render & publish`.
 */
export async function runProduce(
  options: ProduceOptions,
): Promise<ProduceResult> {
  const runtimeOverrides = runtimeOverridesFrom(options);
  const plan = await runPlan(options);

  const compose = await runCompose({
    runDir: plan.runDir,
    directorModel: options.directorModel,
    config: options.config,
    mediaClients: options.mediaClients,
    onProgress: options.onProgress,
    ...runtimeOverrides,
  });

  const critique = await runCritique({
    runDir: plan.runDir,
    directorModel: options.directorModel,
    maxRepairIterations: options.maxRepairIterations,
    config: options.config,
    director: options.director,
    runner: options.runner,
    ossRunner: options.ossRunner,
    decisionClient: options.decisionClient,
    onProgress: options.onProgress,
    ...runtimeOverrides,
  });

  const publish = await runRender({
    runDir: plan.runDir,
    directorModel: options.directorModel,
    renderTarget: options.renderTarget,
    noNvenc: options.noNvenc,
    config: options.config,
    director: options.director,
    runner: options.runner,
    ossRunner: options.ossRunner,
    mediaClients: options.mediaClients,
    onProgress: options.onProgress,
    ...runtimeOverrides,
  });

  return {
    runId: plan.runId,
    runDir: plan.runDir,
    plan,
    compose,
    critique,
    publish,
  };
}
