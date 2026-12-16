import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Stage1ManifestSchema } from "../schemas/manifest.js";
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

  const safeInputSource = validateInputSource(input.inputSource);
  const isLocalDir =
    fs.existsSync(safeInputSource) && fs.statSync(safeInputSource).isDirectory();

  const resolvedWorkDir = path.resolve(input.workDir);
  const stage1OutDir = ensureWithinDirectory(resolvedWorkDir, "stage1_bundle");
  fs.mkdirSync(stage1OutDir, { recursive: true });

  const { command, prefixArgs } = resolveAivisRunner(input.config.aivisSubmoduleDir);
  const args: string[] = [
    ...prefixArgs,
    "run",
    isLocalDir ? "--local-dir" : "--drive-folder",
    isLocalDir ? path.resolve(safeInputSource) : safeInputSource,
    "--out",
    stage1OutDir,
  ];

  if (input.scenarioPrompt && input.scenarioPrompt.trim()) {
    const trimmedPrompt = input.scenarioPrompt.trim();
    if (trimmedPrompt.startsWith("-")) {
      throw new Error("scenarioPrompt cannot begin with '-' when passed to Stage 1 CLI.");
    }
    args.push("--scenario", trimmedPrompt);
  }

  const env = stripHeygenEnv(process.env);
  if (input.config.geminiApiKey) {
    env.GEMINI_API_KEY = input.config.geminiApiKey;
  }

  const extraSecrets = [
    input.config.geminiApiKey,
    input.config.openaiApiKey,
    input.config.anthropicApiKey,
  ].filter((v): v is string => Boolean(v));

  try {
    await execFileAsync(command, args, {
      cwd: input.config.aivisSubmoduleDir,
      env,
      timeout: input.timeoutMs ?? STAGE1_DEFAULT_TIMEOUT_MS,
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err) {
    const errObj = err as { message?: string; stdout?: string; stderr?: string };
    const detail = redactSecrets(
      [errObj.message, errObj.stderr, errObj.stdout].filter(Boolean).join("\n"),
      extraSecrets,
    );
    throw new Error(`Stage 1 AIVIS run failed:\n${detail}`);
  }

  const manifestPath = locateGeneratedManifest(stage1OutDir);
  return loadValidatedManifestBundle(manifestPath);
}
