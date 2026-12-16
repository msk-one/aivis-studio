#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import chalk from "chalk";
import { Command } from "commander";
import {
  loadStudioConfig,
  normalizeDirectorModelId,
} from "./config.js";
import {
  runCompose,
  runCritique,
  runDoctor,
  runPlan,
  runPreview,
  runProduce,
  runRender,
  scrubErrorMessage,
} from "./orchestrator.js";
import type { AspectFormat, DirectorModelId, StudioConfig } from "./types/core.js";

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
  if (raw === "9x16" || raw === "16x9") return raw;
  throw new Error(`Invalid --format "${raw}". Expected 9x16 or 16x9.`);
}

function logProgress(msg: string): void {
  console.log(chalk.cyan(`[aivis-studio]`), msg);
}

export function buildCliProgram(): Command {
  const program = new Command();

  program
    .name("aivis-studio")
    .description(
      "Agentic viral video studio orchestrator (Parts 2 & 3) — compile AIVIS Stage 1 footage to dual 9:16 & 16:9 local OSS HyperFrames projects and -14 LUFS publish-ready MP4s.",
    )
    .version("0.1.0");

  program
    .command("doctor")
    .description(
      "Verify Node 22+, Bun, FFmpeg/FFprobe/NVENC, Chrome, submodules, strict OSS-only HyperFrames boundary, vendor/SFX assets, and redacted API keys.",
    )
    .option("--json", "Output full doctor report as JSON", false)
    .action(async (opts: { json?: boolean }) => {
      const config = loadStudioConfig();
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
        console.log(chalk.green("Environment ready (strict OSS-only HyperFrames boundary verified)."));
      } else {
        console.log(chalk.red("One or more required checks failed. Fix FAIL items above before rendering."));
        process.exitCode = 1;
      }
    });

  program
    .command("produce")
    .description(
      "Run the full end-to-end autonomous pipeline: plan -> compose -> critique/repair -> local OSS render -> -14 LUFS master -> publish bundle.",
    )
    .option("--manifest <path>", "Path to an existing Stage 1 AIVIS manifest.json")
    .option("--input <drive-or-folder>", "Local video folder or Google Drive folder URL/ID for Stage 1")
    .option("--scenario <prompt>", "Editorial direction / narrative hook prompt", "High-energy viral gaming highlight montage")
    .option(
      "--director-model <model>",
      "Director brain: gemini-4-carbon | astra-6.3 | fable-5.2",
    )
    .option("--max-clips <n>", "Maximum Stage 1 clips to consider")
    .option("--target-duration <sec>", "Target master cut duration in seconds")
    .option("--fps <fps>", "Composition framerate: 30 | 60")
    .option("--output <dir>", "Target run output directory")
    .option("--max-repairs <n>", "Maximum Visual Critic repair iterations")
    .option("--no-nvenc", "Disable NVENC hardware probing and encode via libx264")
    .action(async (opts: {
      manifest?: string;
      input?: string;
      scenario: string;
      directorModel?: string;
      maxClips?: string;
      targetDuration?: string;
      fps?: string;
      output?: string;
      maxRepairs?: string;
      nvenc?: boolean;
    }) => {
      if (!opts.manifest && !opts.input) {
        throw new Error("Provide either --manifest <path> or --input <drive-or-folder>.");
      }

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
        noNvenc: opts.nvenc === false,
        onProgress: logProgress,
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
    });

  program
    .command("plan")
    .description(
      "Run Stage 1 resolution + Director editorial planning to emit BRIEF.md, STORYBOARD.md, SCRIPT.md, and edl.json.",
    )
    .option("--manifest <path>", "Path to an existing Stage 1 AIVIS manifest.json")
    .option("--input <drive-or-folder>", "Local video folder or Google Drive folder URL/ID")
    .option("--scenario <prompt>", "Editorial direction / narrative hook prompt", "High-energy viral gaming highlight montage")
    .option(
      "--director-model <model>",
      "Director brain: gemini-4-carbon | astra-6.3 | fable-5.2",
    )
    .option("--max-clips <n>", "Maximum Stage 1 clips to consider")
    .option("--target-duration <sec>", "Target master cut duration in seconds")
    .option("--fps <fps>", "Composition framerate: 30 | 60")
    .option("--output <dir>", "Target run output directory")
    .action(async (opts: {
      manifest?: string;
      input?: string;
      scenario: string;
      directorModel?: string;
      maxClips?: string;
      targetDuration?: string;
      fps?: string;
      output?: string;
    }) => {
      if (!opts.manifest && !opts.input) {
        throw new Error("Provide either --manifest <path> or --input <drive-or-folder>.");
      }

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
      });

      console.log(
        `\n${chalk.green("Plan Complete")}\n` +
          `  Run Dir:    ${plan.runDir}\n` +
          `  Brief:      ${plan.briefPath}\n` +
          `  Storyboard: ${plan.storyboardPath}\n` +
          `  Script:     ${plan.scriptPath}\n` +
          `  EDL:        ${plan.edlPath}\n`,
      );
    });

  program
    .command("compose")
    .description(
      "Load edl.json from a planned run, synthesize media assets, and compile projects/9x16/ and projects/16x9/.",
    )
    .requiredOption("--run <dir>", "Path to a planned run directory")
    .option(
      "--director-model <model>",
      "Override Director model metadata: gemini-4-carbon | astra-6.3 | fable-5.2",
    )
    .action(async (opts: { run: string; directorModel?: string }) => {
      const compose = await runCompose({
        runDir: opts.run,
        directorModel: parseDirectorOption(opts.directorModel),
        onProgress: logProgress,
      });

      console.log(
        `\n${chalk.green("Composition Complete")}\n` +
          `  9x16 Project: ${compose.projects.vertical.projectDir}\n` +
          `  16x9 Project: ${compose.projects.landscape.projectDir}\n`,
      );
    });

  program
    .command("critique")
    .description(
      "Run Part 3 OSS lint + check + snapshot + gemini-decision-1 visual rubric + autonomous repair loop on a run directory.",
    )
    .requiredOption("--run <dir>", "Path to a composed run directory")
    .option(
      "--director-model <model>",
      "Director brain for diagnosis & patches: gemini-4-carbon | astra-6.3 | fable-5.2",
    )
    .option("--max-repairs <n>", "Maximum repair loop iterations")
    .action(async (opts: {
      run: string;
      directorModel?: string;
      maxRepairs?: string;
    }) => {
      const critique = await runCritique({
        runDir: opts.run,
        directorModel: parseDirectorOption(opts.directorModel),
        maxRepairIterations: parseNonNegativeIntOption(
          opts.maxRepairs,
          "--max-repairs",
        ),
        onProgress: logProgress,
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
    });

  program
    .command("preview")
    .description(
      "Open local open-source @hyperframes/studio live preview on projects/9x16/ or projects/16x9/.",
    )
    .requiredOption("--run <dir>", "Path to a composed run directory")
    .option("--format <format>", "Format to preview: 9x16 | 16x9", "9x16")
    .action(async (opts: { run: string; format: string }) => {
      await runPreview({
        runDir: opts.run,
        format: parseFormatOption(opts.format),
        onProgress: logProgress,
      });
    });

  program
    .command("render")
    .description(
      "Run local OSS HyperFrames render + 2-pass -14 LUFS mastering + post-verify + emit publish/ bundle.",
    )
    .requiredOption("--run <dir>", "Path to a composed run directory")
    .option(
      "--director-model <model>",
      "Director brain for publish copy: gemini-4-carbon | astra-6.3 | fable-5.2",
    )
    .option("--no-nvenc", "Disable NVENC hardware probing and encode via libx264")
    .action(async (opts: {
      run: string;
      directorModel?: string;
      nvenc?: boolean;
    }) => {
      const publish = await runRender({
        runDir: opts.run,
        directorModel: parseDirectorOption(opts.directorModel),
        noNvenc: opts.nvenc === false,
        onProgress: logProgress,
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
    });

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
