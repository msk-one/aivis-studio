#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import chalk from "chalk";
import { Command } from "commander";
import {
  loadStudioConfig,
  normalizeDirectorModelId,
  normalizeHyperFramesMode,
  normalizeTtsProvider,
} from "./config.js";
import {
  runCatchUp,
  runCompose,
  runCritique,
  runDoctor,
  runEdit,
  runPlan,
  runPreview,
  runProduce,
  runRender,
  runShare,
  scrubErrorMessage,
  type StudioRuntimeOverrides,
} from "./orchestrator.js";
import type {
  AspectFormat,
  DirectorModelId,
  HyperFramesMode,
  RenderTarget,
  StudioConfig,
  TtsProviderId,
} from "./types/core.js";

function parseFpsOption(raw: string | undefined): 30 | 60 | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (n === 30 || n === 60) return n;
  throw new Error(`Invalid --fps "${raw}". Expected 30 or 60.`);
}

function parsePositiveIntOption(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${flagName} "${raw}". Expected a positive integer.`);
  }
  return n;
}

function parsePositiveNumberOption(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Invalid ${flagName} "${raw}". Expected a positive number.`);
  }
  return n;
}

function parseNonNegativeIntOption(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid ${flagName} "${raw}". Expected a non-negative integer.`);
  }
  return n;
}

function parseDirectorOption(raw: string | undefined): DirectorModelId | undefined {
  if (raw === undefined) return undefined;
  return normalizeDirectorModelId(raw);
}

function parseFormatOption(raw: string | undefined): AspectFormat {
  if (raw === undefined) return "9x16";
  if (raw === "9x16" || raw === "16x9") return raw;
  throw new Error(`Invalid --format "${raw}". Expected 9x16 or 16x9.`);
}

function parseHyperFramesModeOption(
  raw: string | undefined,
): HyperFramesMode | undefined {
  if (raw === undefined) return undefined;
  return normalizeHyperFramesMode(raw);
}

function parseTtsProviderOption(
  raw: string | undefined,
): TtsProviderId | undefined {
  if (raw === undefined) return undefined;
  return normalizeTtsProvider(raw);
}

function parseRenderTargetOption(
  raw: string | undefined,
): RenderTarget | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === "local" || cleaned === "cloud") return cleaned;
  throw new Error(`Invalid --render-target "${raw}". Expected "local" or "cloud".`);
}

interface SharedRuntimeFlags {
  hfMode?: string;
  hfCreditLimit?: string;
  ttsProvider?: string;
  bgmFile?: string;
  generativeGraphics?: boolean;
}

function addHyperFramesFlags(cmd: Command): Command {
  return cmd
    .option(
      "--hf-mode <mode>",
      "HyperFrames execution mode: local (free default) | heygen",
    )
    .option(
      "--hf-credit-limit <n>",
      "Optional HyperFrames credit cap when using heygen mode",
    );
}

function addMediaFlags(cmd: Command): Command {
  return cmd
    .option(
      "--tts-provider <provider>",
      "Voiceover provider: auto | elevenlabs | heygen | none",
    )
    .option("--bgm-file <path>", "Optional local background music file path")
    .option(
      "--generative-graphics",
      "Opt in to Nano Banana 3 generative badges and thumbnails",
    );
}

function resolveRuntimeFlags(
  program: Command,
  localOpts: SharedRuntimeFlags,
): StudioRuntimeOverrides {
  const globalOpts = program.opts<SharedRuntimeFlags>();
  const hfModeRaw = localOpts.hfMode ?? globalOpts.hfMode;
  const hfCreditRaw = localOpts.hfCreditLimit ?? globalOpts.hfCreditLimit;
  const ttsProviderRaw = localOpts.ttsProvider ?? globalOpts.ttsProvider;
  const bgmFile = localOpts.bgmFile ?? globalOpts.bgmFile;
  const generativeGraphics =
    localOpts.generativeGraphics ?? globalOpts.generativeGraphics;

  return {
    hyperframesMode: parseHyperFramesModeOption(hfModeRaw),
    hyperframesCreditLimit: parsePositiveNumberOption(
      hfCreditRaw,
      "--hf-credit-limit",
    ),
    ttsProvider: parseTtsProviderOption(ttsProviderRaw),
    bgmFilePath: bgmFile,
    generativeGraphics: generativeGraphics ? true : undefined,
  };
}

function logProgress(msg: string): void {
  console.log(chalk.cyan(`[aivis-studio]`), msg);
}

export function buildCliProgram(): Command {
  const program = new Command();

  program
    .name("aivis-studio")
    .description(
      "Agentic gameplay editing & composition orchestrator — turn AIVIS Stage 1 footage into dual 9:16 & 16:9 HyperFrames projects and -14 LUFS publish-ready MP4s.",
    )
    .version("0.1.0");

  addHyperFramesFlags(program);
  addMediaFlags(program);

  const doctorCmd = program
    .command("doctor")
    .description(
      "Check Node 22+, Bun, FFmpeg/FFprobe/NVENC, Chrome, submodules, HyperFrames mode, vendor/SFX assets, TTS provider, and redacted API keys.",
    )
    .option("--json", "Output full doctor report as JSON", false);
  addHyperFramesFlags(doctorCmd);
  addMediaFlags(doctorCmd);
  doctorCmd.action(async (opts: SharedRuntimeFlags & { json?: boolean }) => {
    const runtime = resolveRuntimeFlags(program, opts);
    const config = loadStudioConfig(runtime);
    const report = await runDoctor(config);

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
      return;
    }

    console.log(chalk.bold("\nAIVIS Studio Doctor\n"));
    for (const item of report.checks) {
      const badge =
        item.status === "pass"
          ? chalk.green("PASS")
          : item.status === "warn"
            ? chalk.yellow("WARN")
            : chalk.red("FAIL");
      console.log(`  [${badge}] ${chalk.bold(item.label)} — ${item.detail}`);
    }
    console.log("");
    if (report.ok) {
      console.log(
        chalk.green(`Environment ready (HyperFrames mode: ${report.hyperframesMode}).`),
      );
    } else {
      console.log(
        chalk.red("One or more required checks failed. Fix FAIL items above before rendering."),
      );
      process.exitCode = 1;
    }
  });

  const produceCmd = program
    .command("produce")
    .description(
      "Run the full end-to-end pipeline: plan -> compose -> critique/repair -> render -> -14 LUFS master -> publish bundle.",
    )
    .option("--manifest <path>", "Path to an existing Stage 1 AIVIS manifest.json")
    .option(
      "--input <drive-or-folder>",
      "Local video folder or Google Drive folder URL/ID for Stage 1",
    )
    .option(
      "--scenario <prompt>",
      "Editorial direction / narrative hook prompt",
      "Dynamic gameplay highlight cut",
    )
    .option(
      "--director-model <model>",
      "Director brain: gemini-4-carbon | astra-6.3 | fable-5.2",
    )
    .option("--max-clips <n>", "Maximum Stage 1 clips to consider")
    .option("--target-duration <sec>", "Target master cut duration in seconds")
    .option("--fps <fps>", "Composition framerate: 30 | 60")
    .option("--output <dir>", "Target run output directory")
    .option("--max-repairs <n>", "Maximum Visual Critic repair iterations")
    .option(
      "--render-target <target>",
      "Render target: local (default) | cloud (requires --hf-mode heygen)",
    )
    .option("--no-nvenc", "Disable NVENC hardware probing and encode via libx264");
  addHyperFramesFlags(produceCmd);
  addMediaFlags(produceCmd);
  produceCmd.action(
    async (
      opts: SharedRuntimeFlags & {
        manifest?: string;
        input?: string;
        scenario: string;
        directorModel?: string;
        maxClips?: string;
        targetDuration?: string;
        fps?: string;
        output?: string;
        maxRepairs?: string;
        renderTarget?: string;
        nvenc?: boolean;
      },
    ) => {
      if (!opts.manifest && !opts.input) {
        throw new Error(
          "Provide either --manifest <path> or --input <drive-or-folder>.",
        );
      }

      const runtime = resolveRuntimeFlags(program, opts);
      const result = await runProduce({
        manifestPath: opts.manifest,
        inputSource: opts.input,
        scenarioPrompt: opts.scenario,
        directorModel: parseDirectorOption(opts.directorModel),
        maxClips: parsePositiveIntOption(opts.maxClips, "--max-clips"),
        targetDurationSec: parsePositiveIntOption(
          opts.targetDuration,
          "--target-duration",
        ),
        fps: parseFpsOption(opts.fps),
        outputDir: opts.output,
        maxRepairIterations: parseNonNegativeIntOption(
          opts.maxRepairs,
          "--max-repairs",
        ),
        renderTarget: parseRenderTargetOption(opts.renderTarget),
        noNvenc: opts.nvenc === false,
        onProgress: logProgress,
        ...runtime,
      });

      const verdict = result.publish.qaCertificate.overallPassed
        ? chalk.green("PASSED")
        : chalk.yellow("REVIEW REQUIRED");
      console.log(
        `\n${chalk.bold("Production Complete")} [${verdict}]\n` +
          `  Run Dir:     ${result.runDir}\n` +
          `  9x16 Final:  ${result.publish.final9x16Path}\n` +
          `  16x9 Final:  ${result.publish.final16x9Path}\n` +
          `  Publish Doc: ${result.publish.publishMarkdownPath}\n` +
          `  QA Cert:     ${result.publish.qaCertificatePath}\n`,
      );
      if (!result.publish.qaCertificate.overallPassed) {
        process.exitCode = 1;
      }
    },
  );

  const planCmd = program
    .command("plan")
    .description(
      "Run Stage 1 resolution + Director editorial planning to emit BRIEF.md, STORYBOARD.md, SCRIPT.md, and edl.json.",
    )
    .option("--manifest <path>", "Path to an existing Stage 1 AIVIS manifest.json")
    .option(
      "--input <drive-or-folder>",
      "Local video folder or Google Drive folder URL/ID",
    )
    .option(
      "--scenario <prompt>",
      "Editorial direction / narrative hook prompt",
      "Dynamic gameplay highlight cut",
    )
    .option(
      "--director-model <model>",
      "Director brain: gemini-4-carbon | astra-6.3 | fable-5.2",
    )
    .option("--max-clips <n>", "Maximum Stage 1 clips to consider")
    .option("--target-duration <sec>", "Target master cut duration in seconds")
    .option("--fps <fps>", "Composition framerate: 30 | 60")
    .option("--output <dir>", "Target run output directory");
  addHyperFramesFlags(planCmd);
  addMediaFlags(planCmd);
  planCmd.action(
    async (
      opts: SharedRuntimeFlags & {
        manifest?: string;
        input?: string;
        scenario: string;
        directorModel?: string;
        maxClips?: string;
        targetDuration?: string;
        fps?: string;
        output?: string;
      },
    ) => {
      if (!opts.manifest && !opts.input) {
        throw new Error(
          "Provide either --manifest <path> or --input <drive-or-folder>.",
        );
      }

      const runtime = resolveRuntimeFlags(program, opts);
      const plan = await runPlan({
        manifestPath: opts.manifest,
        inputSource: opts.input,
        scenarioPrompt: opts.scenario,
        directorModel: parseDirectorOption(opts.directorModel),
        maxClips: parsePositiveIntOption(opts.maxClips, "--max-clips"),
        targetDurationSec: parsePositiveIntOption(
          opts.targetDuration,
          "--target-duration",
        ),
        fps: parseFpsOption(opts.fps),
        outputDir: opts.output,
        onProgress: logProgress,
        ...runtime,
      });

      console.log(
        `\n${chalk.green("Plan Complete")}\n` +
          `  Run Dir:    ${plan.runDir}\n` +
          `  Brief:      ${plan.briefPath}\n` +
          `  Storyboard: ${plan.storyboardPath}\n` +
          `  Script:     ${plan.scriptPath}\n` +
          `  EDL:        ${plan.edlPath}\n`,
      );
    },
  );

  const composeCmd = program
    .command("compose")
    .description(
      "Load edl.json from a planned run, synthesize media assets, and compile projects/9x16/ and projects/16x9/.",
    )
    .requiredOption("--run <dir>", "Path to a planned run directory")
    .option(
      "--director-model <model>",
      "Override Director model metadata: gemini-4-carbon | astra-6.3 | fable-5.2",
    );
  addHyperFramesFlags(composeCmd);
  addMediaFlags(composeCmd);
  composeCmd.action(
    async (opts: SharedRuntimeFlags & { run: string; directorModel?: string }) => {
      const runtime = resolveRuntimeFlags(program, opts);
      const compose = await runCompose({
        runDir: opts.run,
        directorModel: parseDirectorOption(opts.directorModel),
        onProgress: logProgress,
        ...runtime,
      });

      console.log(
        `\n${chalk.green("Composition Complete")}\n` +
          `  9x16 Project: ${compose.projects.vertical.projectDir}\n` +
          `  16x9 Project: ${compose.projects.landscape.projectDir}\n` +
          `\nNext: open in HyperFrames UI with "aivis-studio edit --run ${compose.runDir}" or render with "aivis-studio render --run ${compose.runDir}".\n`,
      );
    },
  );

  const critiqueCmd = program
    .command("critique")
    .description(
      "Run HyperFrames lint + check + snapshot + visual rubric + autonomous repair loop on a run directory.",
    )
    .requiredOption("--run <dir>", "Path to a composed run directory")
    .option(
      "--director-model <model>",
      "Director brain for diagnosis & patches: gemini-4-carbon | astra-6.3 | fable-5.2",
    )
    .option("--max-repairs <n>", "Maximum repair loop iterations");
  addHyperFramesFlags(critiqueCmd);
  critiqueCmd.action(
    async (
      opts: SharedRuntimeFlags & {
        run: string;
        directorModel?: string;
        maxRepairs?: string;
      },
    ) => {
      const runtime = resolveRuntimeFlags(program, opts);
      const critique = await runCritique({
        runDir: opts.run,
        directorModel: parseDirectorOption(opts.directorModel),
        maxRepairIterations: parseNonNegativeIntOption(
          opts.maxRepairs,
          "--max-repairs",
        ),
        onProgress: logProgress,
        ...runtime,
      });

      console.log(
        `\n${critique.passed ? chalk.green("Visual Critic PASSED") : chalk.yellow("Visual Critic FINISHED WITH ISSUES")}\n` +
          `  Iterations: ${critique.iterationsRun}\n` +
          `  9x16 Score: ${critique.vertical.critic.scores.compositeScore.toFixed(1)}/100 (${critique.vertical.passed ? "PASS" : "FAIL"})\n` +
          `  16x9 Score: ${critique.landscape.critic.scores.compositeScore.toFixed(1)}/100 (${critique.landscape.passed ? "PASS" : "FAIL"})\n`,
      );
      if (!critique.passed) {
        process.exitCode = 1;
      }
    },
  );

  const editCmd = program
    .command("edit")
    .description(
      "Open projects/9x16/ or projects/16x9/ in the HyperFrames Desktop App (falls back automatically to Browser Studio).",
    )
    .requiredOption("--run <dir>", "Path to a composed run directory")
    .option("--format <format>", "Format to open: 9x16 | 16x9", "9x16")
    .option(
      "--browser",
      "Open directly in HyperFrames Browser Studio instead of trying the Desktop App first",
      false,
    );
  addHyperFramesFlags(editCmd);
  editCmd.action(
    async (
      opts: SharedRuntimeFlags & {
        run: string;
        format: string;
        browser?: boolean;
      },
    ) => {
      const runtime = resolveRuntimeFlags(program, opts);
      const result = await runEdit({
        runDir: opts.run,
        format: parseFormatOption(opts.format),
        preferBrowser: opts.browser === true,
        onProgress: logProgress,
        ...runtime,
      });

      const modeLabel =
        result.openedWith === "desktop-app"
          ? "HyperFrames Desktop App"
          : "HyperFrames Browser Studio";
      console.log(
        `\n${chalk.green("Editor Ready")} (${modeLabel})\n` +
          `  Project: ${result.projectDir}\n`,
      );
    },
  );

  const catchUpCmd = program
    .command("catch-up")
    .description(
      "Summarize human edits made in HyperFrames Desktop App or Browser Studio across projects/9x16/ and projects/16x9/.",
    )
    .requiredOption("--run <dir>", "Path to a composed run directory")
    .option("--json", "Output catch-up and timeline summary as JSON", false);
  addHyperFramesFlags(catchUpCmd);
  catchUpCmd.action(
    async (opts: SharedRuntimeFlags & { run: string; json?: boolean }) => {
      const runtime = resolveRuntimeFlags(program, opts);
      const summary = await runCatchUp({
        runDir: opts.run,
        onProgress: logProgress,
        ...runtime,
      });

      if (opts.json) {
        console.log(JSON.stringify(summary, null, 2));
        return;
      }

      console.log(chalk.bold("\nHyperFrames Catch-Up Summary\n"));
      for (const fmt of [summary.vertical, summary.landscape]) {
        if (!fmt.exists) {
          console.log(`  [${fmt.format}] not compiled yet`);
          continue;
        }
        const turns = fmt.catchUp?.turns.length ?? 0;
        const files = fmt.catchUp?.files.length ?? 0;
        const durLabel =
          fmt.timelineDurationSec !== null
            ? `${fmt.timelineDurationSec.toFixed(2)}s`
            : "unknown";
        console.log(
          `  [${chalk.cyan(fmt.format)}] duration=${durLabel} | edit turns=${turns} | modified files=${files}`,
        );
        for (const turn of fmt.catchUp?.turns ?? []) {
          if (turn.did || turn.asked) {
            console.log(`      - ${turn.did ?? turn.asked}`);
          }
        }
      }
      console.log("");
    },
  );

  const shareCmd = program
    .command("share")
    .description(
      "Publish a shareable HyperFrames review link for projects/9x16/ or projects/16x9/ (requires --hf-mode heygen).",
    )
    .requiredOption("--run <dir>", "Path to a composed run directory")
    .option("--format <format>", "Format to share: 9x16 | 16x9", "9x16");
  addHyperFramesFlags(shareCmd);
  shareCmd.action(
    async (opts: SharedRuntimeFlags & { run: string; format: string }) => {
      const runtime = resolveRuntimeFlags(program, opts);
      const result = await runShare({
        runDir: opts.run,
        format: parseFormatOption(opts.format),
        onProgress: logProgress,
        ...runtime,
      });

      console.log(
        `\n${result.ok ? chalk.green("Share Complete") : chalk.red("Share Failed")} (${result.format})\n` +
          `  Project: ${result.projectDir}\n` +
          (result.rawOutput ? `  Output:  ${result.rawOutput}\n` : ""),
      );
      if (!result.ok) {
        process.exitCode = 1;
      }
    },
  );

  const previewCmd = program
    .command("preview")
    .description(
      "Launch HyperFrames Browser Studio live preview on projects/9x16/ or projects/16x9/.",
    )
    .requiredOption("--run <dir>", "Path to a composed run directory")
    .option("--format <format>", "Format to preview: 9x16 | 16x9", "9x16");
  addHyperFramesFlags(previewCmd);
  previewCmd.action(
    async (opts: SharedRuntimeFlags & { run: string; format: string }) => {
      const runtime = resolveRuntimeFlags(program, opts);
      await runPreview({
        runDir: opts.run,
        format: parseFormatOption(opts.format),
        onProgress: logProgress,
        ...runtime,
      });
    },
  );

  const renderCmd = program
    .command("render")
    .description(
      "Sync HyperFrames Studio edits, render (local or cloud), apply 2-pass -14 LUFS mastering, verify, and emit publish/ bundle.",
    )
    .requiredOption("--run <dir>", "Path to a composed run directory")
    .option(
      "--director-model <model>",
      "Director brain for publish copy: gemini-4-carbon | astra-6.3 | fable-5.2",
    )
    .option(
      "--render-target <target>",
      "Render target: local (default) | cloud (requires --hf-mode heygen)",
    )
    .option("--no-nvenc", "Disable NVENC hardware probing and encode via libx264");
  addHyperFramesFlags(renderCmd);
  addMediaFlags(renderCmd);
  renderCmd.action(
    async (
      opts: SharedRuntimeFlags & {
        run: string;
        directorModel?: string;
        renderTarget?: string;
        nvenc?: boolean;
      },
    ) => {
      const runtime = resolveRuntimeFlags(program, opts);
      const publish = await runRender({
        runDir: opts.run,
        directorModel: parseDirectorOption(opts.directorModel),
        renderTarget: parseRenderTargetOption(opts.renderTarget),
        noNvenc: opts.nvenc === false,
        onProgress: logProgress,
        ...runtime,
      });

      console.log(
        `\n${publish.qaCertificate.overallPassed ? chalk.green("Render & Publish PASSED") : chalk.yellow("Render Complete — QA Review Needed")}\n` +
          `  9x16 Final:  ${publish.final9x16Path}\n` +
          `  16x9 Final:  ${publish.final16x9Path}\n` +
          `  Publish Doc: ${publish.publishMarkdownPath}\n` +
          `  QA Cert:     ${publish.qaCertificatePath}\n`,
      );
      if (!publish.qaCertificate.overallPassed) {
        process.exitCode = 1;
      }
    },
  );

  return program;
}

export async function runCli(argv: string[] = process.argv): Promise<void> {
  let config: StudioConfig | undefined;
  try {
    config = loadStudioConfig();
  } catch {
    // Allow CLI commands like --help or doctor to proceed even if .env has an invalid model value
  }

  const program = buildCliProgram();
  try {
    await program.parseAsync(argv);
  } catch (err) {
    const safeMsg = scrubErrorMessage(err, config);
    console.error(chalk.red(`Error: ${safeMsg}`));
    process.exitCode = 1;
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectExecution) {
  void runCli(process.argv);
}
