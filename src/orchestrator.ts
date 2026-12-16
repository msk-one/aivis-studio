import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { resolveStage1Bundle } from "./aivis/bridge.js";
import {
  compileDualHyperFramesProjects,
  type FormatVisualTweaks,
} from "./compiler/index.js";
import {
  loadStudioConfig,
  safeConfigSummary,
  validateApiKeyForDirector,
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
  assertOssCommandAllowed,
  buildOssChildEnv,
  createOssHyperFramesRunner,
  OssBoundaryViolationError,
  resolveDefaultChromePath,
  type OssHyperFramesRunner,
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
} from "./publish/index.js";
import {
  createTikTokStyleCaptions,
  solveTimeline,
} from "./remotion-bridge/index.js";
import {
  ensureWithinDirectory,
  redactSecrets,
  stripHeygenEnv,
} from "./security.js";
import type {
  AspectFormat,
  CriticEvaluation,
  DirectorModelId,
  DualCompiledProjects,
  EditBlueprint,
  HyperFramesCheckResult,
  HyperFramesLintResult,
  PublishArtifacts,
  PublishCopy,
  RepairIterationRecord,
  ResolvedStage1Bundle,
  StudioConfig,
  StudioDirector,
  SynthesizedMediaBundle,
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
  ossBoundaryVerified: boolean;
  checks: DoctorCheckItem[];
  configSummary: SafeStudioConfigSummary;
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

export interface PlanOptions {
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

export interface ComposeOptions {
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

export interface CritiqueOptions {
  runDir: string;
  directorModel?: DirectorModelId;
  maxRepairIterations?: number;
  config?: StudioConfig;
  director?: StudioDirector;
  ossRunner?: CriticOssRunnerLike;
  decisionClient?: DecisionClientLike;
  onProgress?: (message: string) => void;
}

export interface PreviewOptions {
  runDir: string;
  format: AspectFormat;
  config?: StudioConfig;
  ossRunner?: OssHyperFramesRunner;
  onProgress?: (message: string) => void;
}

export interface RenderOptions {
  runDir: string;
  directorModel?: DirectorModelId;
  noNvenc?: boolean;
  config?: StudioConfig;
  director?: StudioDirector;
  ossRunner?: OssHyperFramesRunner;
  mediaClients?: MediaSynthesisClients;
  onProgress?: (message: string) => void;
}

export interface ProduceOptions extends PlanOptions {
  noNvenc?: boolean;
  maxRepairIterations?: number;
  ossRunner?: OssHyperFramesRunner;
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
  ].filter((v): v is string => typeof v === "string" && v.length > 0);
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
 * Runs full environment, submodule, OSS boundary, vendor asset, SFX, and redacted API key checks.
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
    detail: bunProbe.ok ? `v${bunProbe.versionLine}` : "not on PATH (optional when HyperFrames CLI is built)",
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

  // 6. submodules/hyperframes local OSS CLI
  const hfCliExists = existsSync(config.hyperframesCliBin);
  checks.push({
    id: "hyperframes_cli",
    label: "submodules/hyperframes local OSS CLI",
    status: hfCliExists ? "pass" : "fail",
    detail: hfCliExists
      ? config.hyperframesCliBin
      : `missing at ${config.hyperframesCliBin}`,
  });

  // 7. Strict OSS-only HyperFrames boundary self-test (zero HeyGen Cloud dependency)
  let ossBoundaryVerified = false;
  let ossDetail = "failed";
  try {
    let blockedCloud = false;
    try {
      assertOssCommandAllowed("cloud", []);
    } catch (err) {
      blockedCloud = err instanceof OssBoundaryViolationError;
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

    ossBoundaryVerified = blockedCloud && envClean;
    ossDetail = ossBoundaryVerified
      ? "verified (cloud/auth commands blocked, HEYGEN_* & HYPERFRAMES_API_KEY stripped)"
      : "boundary check failed";
  } catch (err) {
    ossDetail = scrubErrorMessage(err, config);
  }
  checks.push({
    id: "oss_boundary",
    label: "OSS-only HyperFrames boundary",
    status: ossBoundaryVerified ? "pass" : "fail",
    detail: ossDetail,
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

  // 10. Redacted API keys check
  const summary = safeConfigSummary(config);
  let activeKeyValid = false;
  let activeKeyDetail = "";
  try {
    validateApiKeyForDirector(config);
    activeKeyValid = true;
    activeKeyDetail = `director=${config.directorModel} ready | GEMINI=${summary.geminiApiKey} | OPENAI=${summary.openaiApiKey} | ANTHROPIC=${summary.anthropicApiKey}`;
  } catch (err) {
    activeKeyDetail = `${scrubErrorMessage(err, config)} | GEMINI=${summary.geminiApiKey} | OPENAI=${summary.openaiApiKey} | ANTHROPIC=${summary.anthropicApiKey}`;
  }
  checks.push({
    id: "api_keys",
    label: "Configured API keys (redacted)",
    status: activeKeyValid ? "pass" : "warn",
    detail: activeKeyDetail,
  });

  const ok = checks.every((c) => c.status !== "fail");
  return {
    ok,
    ossBoundaryVerified,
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
  const config =
    options.config ??
    loadStudioConfig({
      directorModel: options.directorModel,
      defaultFps: options.fps,
    });
  const effectiveConfig: StudioConfig = {
    ...config,
    directorModel: options.directorModel ?? config.directorModel,
    defaultFps: options.fps ?? config.defaultFps,
  };

  if (!options.director) {
    validateApiKeyForDirector(effectiveConfig);
  }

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

  const maxClips = Math.max(1, options.maxClips ?? 6);
  const topClipIds = [...bundle.manifest.clips]
    .sort((a, b) => a.rank - b.rank)
    .slice(0, Math.max(maxClips, 8))
    .map((c) => c.clip_id);

  options.onProgress?.(
    `Media Prep: probing ${topClipIds.length} clips, generating 5-frame filmstrips & RMS envelopes...`,
  );
  const clipPreps = await prepareClipMediaPreps(bundle, runDir, topClipIds);

  const director = options.director ?? createStudioDirector(effectiveConfig);
  const fps: 30 | 60 = options.fps ?? effectiveConfig.defaultFps;
  const targetDurationSec = options.targetDurationSec ?? 45;

  options.onProgress?.(
    `Director (${director.modelId}): planning narrative arc, scenes, voiceover, and overlays...`,
  );
  const blueprint = await director.planEdit({
    scenarioPrompt: options.scenarioPrompt,
    manifest: bundle.manifest,
    resolvedClipPaths: bundle.resolvedClipPaths,
    clipPreps,
    maxClips,
    targetDurationSec,
    fps,
    workDir: runDir,
  });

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
  const config =
    options.config ??
    loadStudioConfig({
      directorModel: options.directorModel ?? state.directorModel,
      defaultFps: state.fps,
    });

  const blueprint = await loadBlueprintFromRun(runDir, state);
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
  });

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

  const baseConfig =
    options.config ??
    loadStudioConfig({
      directorModel: options.directorModel ?? state.directorModel,
      defaultFps: state.fps,
      maxRepairIterations: options.maxRepairIterations,
    });
  const config: StudioConfig = {
    ...baseConfig,
    directorModel: options.directorModel ?? baseConfig.directorModel,
    maxRepairIterations:
      options.maxRepairIterations ?? baseConfig.maxRepairIterations,
  };

  const blueprint = await loadBlueprintFromRun(runDir, state);
  const bundle = await resolveStage1Bundle({
    manifestPath: state.manifestPath,
    workDir: runDir,
    config,
  });
  const media = state.media;
  const projects = state.projects;

  const director = options.director ?? createStudioDirector(config);
  const ossRunner = options.ossRunner ?? createOssHyperFramesRunner(config);

  const result = await runCriticRepairLoop({
    config,
    director,
    blueprint,
    projects,
    ossRunner,
    decisionClient: options.decisionClient,
    onProgress: options.onProgress,
    recompile: async (updatedBlueprint, _iteration, visualTweaks) => {
      await writeFile(
        state.blueprintPath,
        `${JSON.stringify(updatedBlueprint, null, 2)}\n`,
        "utf8",
      );
      return compileDualHyperFramesProjects({
        blueprint: updatedBlueprint,
        bundle,
        media,
        runDir,
        config,
        visualTweaks,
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
 * Opens local open-source `@hyperframes/studio` live preview on `projects/9x16/` or `projects/16x9/`.
 * Enforces the strict OSS-only boundary and stripped HeyGen environment.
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

  const config = options.config ?? loadStudioConfig();
  const args = [projectDir];
  assertOssCommandAllowed("preview", args);

  if (options.ossRunner) {
    await options.ossRunner.runRaw("preview", args);
    return;
  }

  const cliBin = path.resolve(config.hyperframesCliBin);
  const ext = path.extname(cliBin).toLowerCase();
  const isJsEntry = ext === ".mjs" || ext === ".js" || ext === ".cjs";
  const command = isJsEntry ? process.execPath : cliBin;
  const spawnArgs = isJsEntry ? [cliBin, "preview", ...args] : ["preview", ...args];

  options.onProgress?.(
    `Launching local open-source HyperFrames Studio preview for ${options.format} (${projectDir})...`,
  );

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(command, spawnArgs, {
      env: buildOssChildEnv(config),
      stdio: "inherit",
      shell: false,
    });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      if (code === 0 || code === null) {
        resolvePromise();
      } else {
        rejectPromise(
          new Error(`Local OSS HyperFrames preview exited with code ${code}`),
        );
      }
    });
  });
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
 * Phase 4 (`render`): runs local OSS HyperFrames render on both `9x16` and `16x9`,
 * applies 2-pass `-14 LUFS` mastering, verifies rendered outputs with FFmpeg/FFprobe,
 * generates copy & thumbnails, and emits the `publish/` bundle.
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

  const config =
    options.config ??
    loadStudioConfig({
      directorModel: options.directorModel ?? state.directorModel,
      defaultFps: state.fps,
    });
  const effectiveConfig: StudioConfig = {
    ...config,
    directorModel: options.directorModel ?? config.directorModel,
  };

  const blueprint = await loadBlueprintFromRun(runDir, state);
  const bundle = await resolveStage1Bundle({
    manifestPath: state.manifestPath,
    workDir: runDir,
    config: effectiveConfig,
  });
  const projects = state.projects;
  const ossRunner = options.ossRunner ?? createOssHyperFramesRunner(effectiveConfig);

  const rendersDir = path.join(runDir, "renders");
  const publishDir = path.join(runDir, "publish");
  await mkdir(rendersDir, { recursive: true });
  await mkdir(publishDir, { recursive: true });

  const raw9x16Path = path.join(rendersDir, "raw_9x16.mp4");
  const raw16x9Path = path.join(rendersDir, "raw_16x9.mp4");
  const final9x16Path = path.join(publishDir, "final_9x16.mp4");
  const final16x9Path = path.join(publishDir, "final_16x9.mp4");

  options.onProgress?.("OSS Render: rendering 9x16 vertical HyperFrames project locally...");
  await ossRunner.render(projects.vertical.projectDir, {
    outputPath: raw9x16Path,
    fps: projects.vertical.fps,
    quality: "delivery",
  });

  options.onProgress?.("OSS Render: rendering 16x9 landscape HyperFrames project locally...");
  await ossRunner.render(projects.landscape.projectDir, {
    outputPath: raw16x9Path,
    fps: projects.landscape.fps,
    quality: "delivery",
  });

  options.onProgress?.("Mastering: applying 2-pass EBU R128 -14 LUFS loudness normalization...");
  const [mastering9x16, mastering16x9] = await Promise.all([
    masterVideoWithLoudnorm(raw9x16Path, final9x16Path, {
      preferNvenc: !options.noNvenc,
    }),
    masterVideoWithLoudnorm(raw16x9Path, final16x9Path, {
      preferNvenc: !options.noNvenc,
    }),
  ]);

  options.onProgress?.("Post-Verify: inspecting dimensions, blackdetect, silencedetect & LUFS...");
  const [postVerify9x16, postVerify16x9] = await Promise.all([
    verifyRenderedVideo(final9x16Path, {
      format: "9x16",
      width: projects.vertical.width,
      height: projects.vertical.height,
      minDurationSec: Math.max(0.5, projects.vertical.totalDurationSec * 0.75),
    }),
    verifyRenderedVideo(final16x9Path, {
      format: "16x9",
      width: projects.landscape.width,
      height: projects.landscape.height,
      minDurationSec: Math.max(0.5, projects.landscape.totalDurationSec * 0.75),
    }),
  ]);

  let copy: PublishCopy;
  try {
    const director = options.director ?? createStudioDirector(effectiveConfig);
    options.onProgress?.(
      `Publish Copy (${director.modelId}): drafting YouTube, Shorts, TikTok & chapter metadata...`,
    );
    copy = await director.generatePublishCopy({
      blueprint,
      manifest: bundle.manifest,
    });
  } catch {
    copy = buildFallbackPublishCopy(blueprint, projects);
  }

  options.onProgress?.("Thumbnails: generating 9x16 & 16x9 publish thumbnails...");
  const { thumb9x16Path, thumb16x9Path } = await generateThumbnails({
    blueprint,
    solvedScenes: projects.landscape.solvedScenes,
    copy,
    outputDir: publishDir,
    config: effectiveConfig,
    client: options.mediaClients?.graphics,
  });

  options.onProgress?.("Publish Bundle: writing PUBLISH.md, publish_metadata.json & qa_certificate.json...");
  const artifacts = await assemblePublishBundle({
    runId: state.runId,
    runDir,
    blueprint,
    copy,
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
  const plan = await runPlan(options);

  const compose = await runCompose({
    runDir: plan.runDir,
    directorModel: options.directorModel,
    config: options.config,
    mediaClients: options.mediaClients,
    onProgress: options.onProgress,
  });

  const critique = await runCritique({
    runDir: plan.runDir,
    directorModel: options.directorModel,
    maxRepairIterations: options.maxRepairIterations,
    config: options.config,
    director: options.director,
    ossRunner: options.ossRunner,
    decisionClient: options.decisionClient,
    onProgress: options.onProgress,
  });

  const publish = await runRender({
    runDir: plan.runDir,
    directorModel: options.directorModel,
    noNvenc: options.noNvenc,
    config: options.config,
    director: options.director,
    ossRunner: options.ossRunner,
    mediaClients: options.mediaClients,
    onProgress: options.onProgress,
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
