import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import {
  ReviewAuditSchema, ReviewIndexSchema, ReviewRankingSchema, Stage1ManifestSchema,
} from "../schemas/manifest.js";
import { ensureWithinDirectory, redactSecrets, stripHeygenEnv } from "../security.js";
import type { ResolvedStage1Bundle, StudioConfig } from "../types/core.js";

const execFileAsync = promisify(execFile);

const STAGE1_DEFAULT_TIMEOUT_MS = 45 * 60 * 1000;

export interface ResolveStage1BundleInput {
  manifestPath?: string;
  inputSource?: string;
  scenarioPrompt?: string;
  workDir: string;
  config: StudioConfig;
  timeoutMs?: number;
}

/**
 * Loads and Zod-validates an existing Stage 1 `manifest.json` bundle, verifying that
 * every `clip_relpath` resolves strictly within `bundleRootDir` and exists on disk.
 */
export function loadValidatedManifestBundle(manifestPath: string): ResolvedStage1Bundle {
  const resolvedManifestPath = path.resolve(manifestPath);
  if (!fs.existsSync(resolvedManifestPath)) {
    throw new Error(`Stage 1 manifest not found: "${resolvedManifestPath}"`);
  }

  let parsedJson: unknown;
  try {
    const raw = fs.readFileSync(resolvedManifestPath, "utf8");
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Failed to read or parse Stage 1 manifest "${resolvedManifestPath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const manifest = Stage1ManifestSchema.parse(parsedJson);
  const bundleRootDir = path.dirname(resolvedManifestPath);
  const resolvedClipPaths: Record<string, string> = {};

  for (const clip of manifest.clips) {
    const safeClipPath = ensureWithinDirectory(bundleRootDir, clip.clip_relpath);
    if (!fs.existsSync(safeClipPath)) {
      throw new Error(
        `Manifest clip "${clip.clip_id}" references missing file "${clip.clip_relpath}" (resolved: "${safeClipPath}")`,
      );
    }
    resolvedClipPaths[clip.clip_id] = safeClipPath;
  }

  return {
    manifestPath: resolvedManifestPath,
    bundleRootDir,
    manifest,
    resolvedClipPaths,
  };
}

function validateInputSource(rawSource: string): string {
  const trimmed = rawSource.trim();
  if (!trimmed) {
    throw new Error("inputSource must be a non-empty Google Drive URL/ID or local directory path.");
  }
  if (trimmed.startsWith("-")) {
    throw new Error(
      `Rejected unsafe inputSource starting with "-": "${trimmed}". Leading hyphens are blocked to prevent CLI flag injection.`,
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error("Rejected inputSource containing ASCII control characters.");
  }
  return trimmed;
}

function resolveAivisRunner(aivisSubmoduleDir: string): { command: string; prefixArgs: string[] } {
  const winVenvPython = path.join(aivisSubmoduleDir, ".venv", "Scripts", "python.exe");
  if (fs.existsSync(winVenvPython)) {
    return { command: winVenvPython, prefixArgs: ["-m", "aivis"] };
  }

  const posixVenvPython = path.join(aivisSubmoduleDir, ".venv", "bin", "python");
  if (fs.existsSync(posixVenvPython)) {
    return { command: posixVenvPython, prefixArgs: ["-m", "aivis"] };
  }

  return {
    command: "uv",
    prefixArgs: ["run", "--directory", aivisSubmoduleDir, "python", "-m", "aivis"],
  };
}

function locateGeneratedManifest(outDir: string): string {
  const directManifest = path.join(outDir, "manifest.json");
  if (fs.existsSync(directManifest)) {
    return directManifest;
  }

  if (fs.existsSync(outDir)) {
    const entries = fs.readdirSync(outDir, { withFileTypes: true });
    const nested = entries
      .filter((e) => e.isDirectory())
      .map((e) => path.join(outDir, e.name, "manifest.json"))
      .filter((candidate) => fs.existsSync(candidate))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    const newest = nested[0];
    if (newest) {
      return newest;
    }
  }

  throw new Error(
    `Stage 1 AIVIS subprocess finished, but no manifest.json was found in "${outDir}".`,
  );
}

/**
 * Resolves a Stage 1 AIVIS clip bundle from either an existing `manifestPath`
 * or by invoking `submodules/aivis` (`run`) on a local folder / Google Drive URL/ID.
 */
export async function resolveStage1Bundle(
  input: ResolveStage1BundleInput,
): Promise<ResolvedStage1Bundle> {
  if (input.manifestPath) {
    return loadValidatedManifestBundle(input.manifestPath);
  }

  if (!input.inputSource) {
    throw new Error(
      "resolveStage1Bundle requires either manifestPath (existing Stage 1 bundle) or inputSource (Drive URL/ID or local folder).",
    );
  }

  const stage1OutDir = ensureWithinDirectory(path.resolve(input.workDir), "stage1_bundle");
  await invokeStage1({ ...input, inputSource: input.inputSource }, "run", stage1OutDir);
  return loadValidatedManifestBundle(locateGeneratedManifest(stage1OutDir));
}

interface Stage1Invocation extends ResolveStage1BundleInput {
  inputSource: string;
  maxClips?: number;
  deepScan?: boolean;
  onProgress?: (text: string) => void;
}

export async function reviewStage1(input: Stage1Invocation): Promise<string> {
  const outDir = path.resolve(input.workDir);
  await invokeStage1(input, "review", outDir);
  return validateStage1Review(outDir, input.config.stage1Backend ?? "api");
}

export function validateStage1Review(outDir: string, backend: "api" | "antigravity"): string {
  const read = (file: string): unknown => JSON.parse(fs.readFileSync(path.join(outDir, file), "utf8"));
  const audit = ReviewAuditSchema.parse(read("watch_audit.json"));
  const ranking = ReviewRankingSchema.parse(read("ranked.json"));
  if (ranking.run_id !== audit.run_id || ranking.backend !== backend) {
    throw new Error("Stage 1 rankings do not match the watch audit or selected backend.");
  }
  const durations = new Map<string, number>();
  for (const [i, cert] of audit.certificates.entries()) {
    const file = `indexes/${String(i).padStart(3, "0")}.json`;
    const index = ReviewIndexSchema.parse(read(file));
    if (!isDeepStrictEqual(cert, index.certificate)) {
      throw new Error(`The Stage 1 watch audit does not match ${file}.`);
    }
    durations.set(cert.file_id, cert.duration_sec);
  }
  for (const [i, moment] of ranking.moments.entries()) {
    const duration = durations.get(moment.source_file_id);
    const { action_start_sec: start, peak_sec: peak, action_end_sec: end } = moment.analysis;
    if (moment.rank !== i + 1 || duration === undefined || start >= end ||
        start > peak || peak > end || end > duration + 0.001) {
      throw new Error(`Stage 1 moment ${i + 1} has an invalid rank, source or time range.`);
    }
  }
  return path.join(outDir, "ranked.json");
}

async function invokeStage1(input: Stage1Invocation, operation: "run" | "review", stage1OutDir: string) {
  const safeInputSource = validateInputSource(input.inputSource);
  const isLocalDir =
    fs.existsSync(safeInputSource) && fs.statSync(safeInputSource).isDirectory();

  if (operation === "review" && fs.existsSync(stage1OutDir) && fs.readdirSync(stage1OutDir).length) {
    throw new Error("Choose an empty review directory to avoid mixing runs.");
  }
  fs.mkdirSync(stage1OutDir, { recursive: true });

  const { command, prefixArgs } = resolveAivisRunner(input.config.aivisSubmoduleDir);
  const args: string[] = [
    ...prefixArgs,
    operation,
    isLocalDir ? "--local-dir" : "--drive-folder",
    isLocalDir ? path.resolve(safeInputSource) : safeInputSource,
    "--out",
    stage1OutDir,
  ];
  if (input.deepScan) args.push("--deep-scan");
  if (input.maxClips !== undefined) args.push("--max-clips", String(input.maxClips));

  if (input.scenarioPrompt && input.scenarioPrompt.trim()) {
    const trimmedPrompt = input.scenarioPrompt.trim();
    if (trimmedPrompt.startsWith("-")) {
      throw new Error("scenarioPrompt cannot begin with '-' when passed to Stage 1 CLI.");
    }
    args.push("--scenario", trimmedPrompt);
  }

  const env = stripHeygenEnv(process.env);
  env.AIVIS_GEMINI_BACKEND = input.config.stage1Backend ?? "api";
  env.AIVIS_AGY_BIN = input.config.agyBin ?? "agy";
  env.PYTHONUNBUFFERED = "1";
  if (env.AIVIS_GEMINI_BACKEND === "antigravity") {
    delete env.GEMINI_API_KEY;
    delete env.GOOGLE_API_KEY;
  } else if (input.config.geminiApiKey) {
    env.GEMINI_API_KEY = input.config.geminiApiKey;
  }

  const extraSecrets = [
    input.config.geminiApiKey,
    input.config.openaiApiKey,
    input.config.anthropicApiKey,
  ].filter((v): v is string => Boolean(v));

  try {
    const execution = execFileAsync(command, args, {
      cwd: input.config.aivisSubmoduleDir,
      env,
      timeout: input.timeoutMs ?? (input.config.stage1Backend === "antigravity" ? 0 : STAGE1_DEFAULT_TIMEOUT_MS),
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
    });
    if (input.onProgress) {
      execution.child.stdout?.on("data", (chunk: Buffer) => {
        input.onProgress?.(redactSecrets(String(chunk), extraSecrets));
      });
    }
    await execution;
  } catch (err) {
    const errObj = err as { message?: string; stdout?: string; stderr?: string };
    const detail = redactSecrets(
      [errObj.message, errObj.stderr, errObj.stdout].filter(Boolean).join("\n"),
      extraSecrets,
    );
    throw new Error(`Stage 1 AIVIS run failed:\n${detail}`);
  }
}
