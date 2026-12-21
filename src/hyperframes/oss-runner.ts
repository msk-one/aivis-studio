import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import type {
  HyperFramesCheckFinding,
  HyperFramesCheckResult,
  HyperFramesLintFinding,
  HyperFramesLintResult,
  HyperFramesMode,
  SnapshotCaptureResult,
  StudioConfig,
} from "../types/core.js";

export const LOCAL_HYPERFRAMES_COMMANDS = [
  "lint",
  "check",
  "snapshot",
  "measure",
  "capture",
  "preview",
  "open",
  "catch-up",
  "render",
  "timeline",
  "audio",
  "beats",
  "normalize-audio",
  "doctor",
] as const;

export const HEYGEN_HYPERFRAMES_COMMANDS = [
  "auth",
  "cloud",
  "share",
  "media-use",
  "templates",
  "reverse",
] as const;

/** Backward-compatible alias for local commands. */
export const ALLOWED_OSS_COMMANDS = LOCAL_HYPERFRAMES_COMMANDS;

export type LocalHyperFramesCommand = (typeof LOCAL_HYPERFRAMES_COMMANDS)[number];
export type HeyGenHyperFramesCommand = (typeof HEYGEN_HYPERFRAMES_COMMANDS)[number];
export type AllowedHyperFramesCommand = LocalHyperFramesCommand | HeyGenHyperFramesCommand;
export type AllowedOssCommand = LocalHyperFramesCommand;

const LOCAL_COMMAND_SET = new Set<string>(LOCAL_HYPERFRAMES_COMMANDS);
const HEYGEN_COMMAND_SET = new Set<string>(HEYGEN_HYPERFRAMES_COMMANDS);

const HEYGEN_ONLY_FLAGS = [
  "--cloud",
  "--share",
  "--publish",
  "--upload",
];

const WINDOWS_DEFAULT_CHROME_PATHS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

export class HyperFramesModeError extends Error {
  readonly command: string;
  readonly args: string[];
  readonly reason: string;
  readonly mode: HyperFramesMode;

  constructor(
    command: string,
    args: readonly string[],
    reason: string,
    mode: HyperFramesMode = "local",
  ) {
    super(
      `HyperFrames command "${command}" is not enabled in "${mode}" mode: ${reason}`,
    );
    this.name = "HyperFramesModeError";
    this.command = command;
    this.args = [...args];
    this.reason = reason;
    this.mode = mode;
  }
}

/** Backward-compatible error alias. */
export const OssBoundaryViolationError = HyperFramesModeError;

/**
 * Validates that a HyperFrames CLI subcommand is permitted under the user's chosen mode:
 * - `"local"` (default): runs free local commands only (`lint`, `check`, `snapshot`, `measure`, `capture`, `preview`, `open`, `catch-up`, `render`, `timeline`, `audio`, `beats`, `normalize-audio`, `doctor`).
 * - `"heygen"`: additionally enables HeyGen-connected commands (`auth`, `cloud`, `share`, `media-use`, `templates`, `reverse`).
 */
export function assertHyperFramesCommandAllowed(
  subcommand: string,
  args: readonly string[] = [],
  mode: HyperFramesMode = "local",
): asserts subcommand is AllowedHyperFramesCommand {
  const normalized = subcommand.trim().toLowerCase();
  if (!normalized) {
    throw new HyperFramesModeError(subcommand, args, "Empty subcommand is not allowed.", mode);
  }

  if (LOCAL_COMMAND_SET.has(normalized)) {
    if (mode === "local") {
      for (const rawArg of args) {
        const lower = rawArg.trim().toLowerCase();
        for (const flag of HEYGEN_ONLY_FLAGS) {
          if (lower === flag || lower.startsWith(`${flag}=`)) {
            throw new HyperFramesModeError(
              subcommand,
              args,
              `Flag "${rawArg}" uses HyperFrames cloud services. Set HYPERFRAMES_MODE=heygen or pass --hf-mode heygen to enable it.`,
              mode,
            );
          }
        }
        if (!rawArg.trim().startsWith("-") && HEYGEN_COMMAND_SET.has(lower)) {
          throw new HyperFramesModeError(
            subcommand,
            args,
            `Argument "${rawArg}" requires HeyGen mode. Set HYPERFRAMES_MODE=heygen or pass --hf-mode heygen to enable it.`,
            mode,
          );
        }
      }
    }
    return;
  }

  if (HEYGEN_COMMAND_SET.has(normalized)) {
    if (mode === "heygen") {
      return;
    }
    throw new HyperFramesModeError(
      subcommand,
      args,
      `Subcommand "${normalized}" uses HyperFrames/HeyGen cloud services. Set HYPERFRAMES_MODE=heygen or pass --hf-mode heygen to opt in.`,
      mode,
    );
  }

  throw new HyperFramesModeError(
    subcommand,
    args,
    `Subcommand "${normalized}" is not in the supported command set for "${mode}" mode.`,
    mode,
  );
}

/** Backward-compatible alias for local-mode validation. */
export function assertOssCommandAllowed(
  subcommand: string,
  args: readonly string[] = [],
): asserts subcommand is LocalHyperFramesCommand {
  assertHyperFramesCommandAllowed(subcommand, args, "local");
}

/**
 * Resolves the local Chrome executable path for local HyperFrames rendering and inspection.
 */
export function resolveDefaultChromePath(config: StudioConfig): string | undefined {
  if (config.chromePath && config.chromePath.trim()) {
    return config.chromePath.trim();
  }
  if (process.platform === "win32") return WINDOWS_DEFAULT_CHROME_PATHS.find(existsSync);
  if (process.platform === "darwin") {
    const chrome = "Google Chrome.app/Contents/MacOS/Google Chrome";
    const chromium = "Chromium.app/Contents/MacOS/Chromium";
    return ["/Applications", join(homedir(), "Applications")]
      .flatMap((dir) => [join(dir, chrome), join(dir, chromium)])
      .find(existsSync);
  }
  return undefined;
}

/**
 * Constructs a child-process environment for HyperFrames CLI execution:
 * - In `"local"` mode (default): omits `HEYGEN_*` and `HYPERFRAMES_API_KEY` so no cloud services are invoked.
 * - In `"heygen"` mode: forwards configured `HEYGEN_API_KEY` and existing credentials.
 */
export function buildHyperFramesChildEnv(
  config: StudioConfig,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const mode = config.hyperframesMode ?? "local";
  const result: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (
      mode === "local" &&
      (upper.startsWith("HEYGEN_") ||
        upper === "HYPERFRAMES_API_KEY" ||
        upper === "HYPERFRAMES_TOKEN" ||
        upper === "HYPERFRAMES_CLOUD_TOKEN" ||
        upper === "HF_CLOUD_TOKEN")
    ) {
      continue;
    }
    result[key] = value;
  }

  if (mode === "heygen" && config.heygenApiKey) {
    result.HEYGEN_API_KEY = config.heygenApiKey;
  }

  result.DO_NOT_TRACK = "1";
  result.HYPERFRAMES_NO_TELEMETRY = "1";

  const chromePath = resolveDefaultChromePath(config);
  if (chromePath) {
    result.CHROME_PATH = chromePath;
    // HyperFrames has its own browser overrides. Keep an explicit selection intact.
    if (
      !result.HYPERFRAMES_BROWSER_PATH &&
      !result.PRODUCER_HEADLESS_SHELL_PATH &&
      !result.PUPPETEER_EXECUTABLE_PATH
    ) {
      result.HYPERFRAMES_BROWSER_PATH = chromePath;
    }
  }

  return result;
}

/** Backward-compatible alias. */
export const buildOssChildEnv = buildHyperFramesChildEnv;

/**
 * Writes `.hyperframes/credit-limit.json` into a project directory when running in `heygen` mode
 * with a user-configured credit cap.
 */
export function writeProjectCreditLimit(projectDir: string, credits: number): string {
  const absDir = resolve(projectDir);
  const hfDir = join(absDir, ".hyperframes");
  mkdirSync(hfDir, { recursive: true });
  const filePath = join(hfDir, "credit-limit.json");
  writeFileSync(filePath, `${JSON.stringify({ credits }, null, 2)}\n`, "utf8");
  return filePath;
}

export interface RawOssCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface OssCheckOptions {
  samples?: number;
  safeZone?: "tiktok" | "reels" | "shorts" | "standard" | "off";
  noCache?: boolean;
  snapshots?: boolean;
  craft?: boolean;
  timeoutMs?: number;
  noBrowserGpu?: boolean;
}

export interface OssSnapshotOptions {
  timestampsSec?: number[];
  frames?: number;
  outputDir: string;
  timeoutMs?: number;
  noBrowserGpu?: boolean;
}

export interface OssRenderOptions {
  outputPath: string;
  fps?: number;
  quality?: "draft" | "looks" | "delivery" | "standard" | "high";
  workers?: number;
  gpu?: boolean;
  noBrowserGpu?: boolean;
  strict?: boolean;
  timeoutMs?: number;
}

export interface CatchUpResult {
  project: string;
  turns: Array<{ at?: string; asked?: string; did?: string; files?: string[] }>;
  files: string[];
  rawOutput: string;
}

export interface OpenEditorResult {
  openedWith: "desktop-app" | "browser-studio";
  projectDir: string;
}

export interface HyperFramesRunner {
  readonly mode: HyperFramesMode;
  runRaw(
    subcommand: string,
    args: string[],
    opts?: { cwd?: string; timeoutMs?: number },
  ): Promise<RawOssCommandResult>;
  lint(projectDir: string): Promise<HyperFramesLintResult>;
  check(projectDir: string, opts?: OssCheckOptions): Promise<HyperFramesCheckResult>;
  snapshot(projectDir: string, opts: OssSnapshotOptions): Promise<SnapshotCaptureResult>;
  render(
    projectDir: string,
    opts: OssRenderOptions,
  ): Promise<{ outputPath: string; rawOutput: string }>;
  cloudRender?(
    projectDir: string,
    opts: OssRenderOptions,
  ): Promise<{ outputPath: string; rawOutput: string }>;
  share?(projectDir: string): Promise<{ ok: boolean; rawOutput: string }>;
  openInEditor?(projectDir: string, opts?: { preferBrowser?: boolean }): Promise<OpenEditorResult>;
  catchUp?(projectDir: string): Promise<CatchUpResult>;
  timeline(projectDir: string): Promise<{ ok: boolean; data: unknown; rawOutput: string }>;
  doctor(): Promise<{ ok: boolean; rawOutput: string }>;
}

/** Backward-compatible type alias. */
export type OssHyperFramesRunner = HyperFramesRunner;

/**
 * Extracts a JSON object payload from CLI stdout even if non-JSON log lines precede or follow it.
 */
export function extractJsonPayload<T = Record<string, unknown>>(stdout: string): T | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeSeverity(raw: unknown): "error" | "warning" | "info" {
  if (raw === "error" || raw === "warning" || raw === "info") return raw;
  return "warning";
}

function parseLintJson(stdout: string, stderr: string, exitCode: number): HyperFramesLintResult {
  const rawOutput = [stdout, stderr].filter(Boolean).join("\n").trim();
  const parsed = extractJsonPayload<{
    ok?: boolean;
    errorCount?: number;
    warningCount?: number;
    infoCount?: number;
    error?: string;
    message?: string;
    findings?: Array<{
      code?: string;
      rule?: string;
      severity?: string;
      message?: string;
      file?: string;
      sourceFile?: string;
      line?: number;
    }>;
  }>(stdout);

  if (!parsed) {
    return {
      passed: false,
      errorCount: 1,
      warningCount: 0,
      infoCount: 0,
      findings: [
        {
          rule: "lint_parse_error",
          severity: "error",
          message: `Failed to parse hyperframes lint --json output (exit ${exitCode}).`,
        },
      ],
      rawOutput,
    };
  }

  const findings: HyperFramesLintFinding[] = (parsed.findings ?? []).map((f) => ({
    rule: f.code ?? f.rule ?? "unknown",
    severity: normalizeSeverity(f.severity),
    message: f.message ?? "",
    file: f.file ?? f.sourceFile,
    line: typeof f.line === "number" ? f.line : undefined,
  }));

  let errorCount =
    typeof parsed.errorCount === "number"
      ? parsed.errorCount
      : findings.filter((f) => f.severity === "error").length;
  const warningCount =
    typeof parsed.warningCount === "number"
      ? parsed.warningCount
      : findings.filter((f) => f.severity === "warning").length;
  const infoCount =
    typeof parsed.infoCount === "number"
      ? parsed.infoCount
      : findings.filter((f) => f.severity === "info").length;

  if (parsed.ok === false && errorCount === 0) {
    errorCount = 1;
    findings.push({
      rule: "runtime_error",
      severity: "error",
      message: parsed.message ?? parsed.error ?? `hyperframes lint failed (exit ${exitCode})`,
    });
  }

  return {
    passed: parsed.ok === true && errorCount === 0 && exitCode === 0,
    errorCount,
    warningCount,
    infoCount,
    findings,
    rawOutput,
  };
}

interface RawCheckSection {
  ok?: boolean;
  errorCount?: number;
  warningCount?: number;
  infoCount?: number;
  findings?: Array<{
    code?: string;
    severity?: string;
    message?: string;
    time?: number;
  }>;
}

function parseCheckJson(stdout: string, stderr: string, exitCode: number): HyperFramesCheckResult {
  const rawOutput = [stdout, stderr].filter(Boolean).join("\n").trim();
  const parsed = extractJsonPayload<{
    ok?: boolean;
    browserSkipped?: boolean;
    error?: string;
    message?: string;
    lint?: RawCheckSection;
    runtime?: RawCheckSection;
    layout?: RawCheckSection;
    motion?: RawCheckSection;
    contrast?: RawCheckSection;
    craft?: RawCheckSection;
    audio?: RawCheckSection;
  }>(stdout);

  if (!parsed) {
    return {
      passed: false,
      errorCount: 1,
      warningCount: 0,
      findings: [
        {
          code: "check_parse_error",
          severity: "error",
          message: `Failed to parse hyperframes check --json output (exit ${exitCode}).`,
        },
      ],
      rawOutput,
    };
  }

  const sections: Array<[string, RawCheckSection | undefined]> = [
    ["lint", parsed.lint],
    ["runtime", parsed.runtime],
    ["layout", parsed.layout],
    ["motion", parsed.motion],
    ["contrast", parsed.contrast],
    ["craft", parsed.craft],
    ["audio", parsed.audio],
  ];

  const findings: HyperFramesCheckFinding[] = [];
  let errorCount = 0;
  let warningCount = 0;

  for (const [sectionName, section] of sections) {
    if (!section) continue;
    errorCount += typeof section.errorCount === "number" ? section.errorCount : 0;
    warningCount += typeof section.warningCount === "number" ? section.warningCount : 0;
    for (const f of section.findings ?? []) {
      findings.push({
        code: f.code ?? `${sectionName}_finding`,
        severity: normalizeSeverity(f.severity),
        message: f.message ?? "",
        timeSec: typeof f.time === "number" ? f.time : undefined,
      });
    }
  }

  if (parsed.ok === false && errorCount === 0) {
    errorCount = 1;
    findings.push({
      code: "check_failed",
      severity: "error",
      message: parsed.message ?? parsed.error ?? `hyperframes check failed (exit ${exitCode})`,
    });
  }

  const passed = parsed.ok === true && errorCount === 0 && !parsed.browserSkipped;
  return {
    passed,
    errorCount,
    warningCount,
    findings,
    rawOutput,
  };
}

function spawnHyperFramesCli(
  cliBin: string,
  subcommand: AllowedHyperFramesCommand,
  args: string[],
  env: NodeJS.ProcessEnv,
  opts: { cwd?: string; timeoutMs?: number; inheritStdio?: boolean } = {},
): Promise<RawOssCommandResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const ext = extname(cliBin).toLowerCase();
    const isJsEntry = ext === ".mjs" || ext === ".js" || ext === ".cjs";
    const command = isJsEntry ? process.execPath : cliBin;
    const spawnArgs = isJsEntry ? [cliBin, subcommand, ...args] : [subcommand, ...args];

    const child = spawn(command, spawnArgs, {
      cwd: opts.cwd,
      env,
      shell: false,
      windowsHide: !opts.inheritStdio,
      stdio: opts.inheritStdio ? "inherit" : ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timeoutMs = opts.timeoutMs ?? (opts.inheritStdio ? 0 : 180_000);
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore kill errors
            }
            rejectPromise(
              new Error(`HyperFrames command "${subcommand}" timed out after ${timeoutMs}ms`),
            );
          }, timeoutMs)
        : null;

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      rejectPromise(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf-8"),
        stderr: Buffer.concat(stderrChunks).toString("utf-8"),
      });
    });
  });
}

export function createHyperFramesRunner(config: StudioConfig): HyperFramesRunner {
  const cliBin = resolve(config.hyperframesCliBin);
  const mode: HyperFramesMode = config.hyperframesMode ?? "local";

  async function runRaw(
    subcommand: string,
    args: string[],
    opts: { cwd?: string; timeoutMs?: number; inheritStdio?: boolean } = {},
  ): Promise<RawOssCommandResult> {
    assertHyperFramesCommandAllowed(subcommand, args, mode);
    const env = buildHyperFramesChildEnv(config);
    if (subcommand === "preview") {
      env.AIVIS_STUDIO_MODEL = config.directorModel;
      env.AIVIS_AUTH_MODE = config.directorAuthMode;
      env.TTS_PROVIDER = config.ttsProvider;
      env.HYPERFRAMES_MODE = config.hyperframesMode;
    }
    if (subcommand === "open") {
      delete env.CLAUDE_CODE_SESSION_ID;
      delete env.CODEX_THREAD_ID;
      delete env.GROK_SESSION_ID;
    }
    return spawnHyperFramesCli(cliBin, subcommand, args, env, opts);
  }

  return {
    mode,
    runRaw,

    async lint(projectDir: string): Promise<HyperFramesLintResult> {
      const absDir = resolve(projectDir);
      const res = await runRaw("lint", [absDir, "--json"], { timeoutMs: 60_000 });
      return parseLintJson(res.stdout, res.stderr, res.exitCode);
    },

    async check(projectDir: string, opts: OssCheckOptions = {}): Promise<HyperFramesCheckResult> {
      const absDir = resolve(projectDir);
      const args = [absDir, "--json"];
      if (opts.noCache === true) args.push("--no-cache");
      if (opts.snapshots === true) args.push("--snapshots");
      if (opts.craft === false) args.push("--no-craft");
      if (opts.samples !== undefined) args.push("--samples", String(opts.samples));
      if (opts.safeZone !== undefined) args.push("--safe-zone", opts.safeZone);
      if (opts.noBrowserGpu) args.push("--no-browser-gpu");
      if (opts.timeoutMs !== undefined) args.push("--timeout", String(opts.timeoutMs));

      const res = await runRaw("check", args, {
        timeoutMs: Math.max(120_000, (opts.timeoutMs ?? 60_000) + 90_000),
      });
      return parseCheckJson(res.stdout, res.stderr, res.exitCode);
    },

    async snapshot(projectDir: string, opts: OssSnapshotOptions): Promise<SnapshotCaptureResult> {
      const absDir = resolve(projectDir);
      const absOut = resolve(opts.outputDir);
      mkdirSync(absOut, { recursive: true });

      const args = [absDir, "--json", "--output", absOut];
      if (opts.timestampsSec && opts.timestampsSec.length > 0) {
        const csv = opts.timestampsSec.map((t) => String(Math.round(t * 1000) / 1000)).join(",");
        args.push("--at", csv, "--no-end");
      } else {
        args.push("--frames", String(opts.frames ?? 5));
      }
      if (opts.noBrowserGpu) args.push("--no-browser-gpu");
      if (opts.timeoutMs !== undefined) args.push("--timeout", String(opts.timeoutMs));

      const res = await runRaw("snapshot", args, {
        timeoutMs: Math.max(120_000, (opts.timeoutMs ?? 60_000) + 90_000),
      });
      const parsed = extractJsonPayload<{
        ok?: boolean;
        error?: string;
        message?: string;
        frames?: Array<{ path: string; time: number | null }>;
        contactSheets?: string[];
      }>(res.stdout);

      if (!parsed || parsed.ok !== true) {
        const msg = parsed?.message ?? parsed?.error ?? (res.stderr || res.stdout).slice(0, 500);
        throw new Error(`HyperFrames snapshot failed (exit ${res.exitCode}): ${msg}`);
      }

      const frames = parsed.frames ?? [];
      const timestampsSec = frames.map((f, idx) =>
        typeof f.time === "number" ? f.time : (opts.timestampsSec?.[idx] ?? 0),
      );
      const framePaths = frames.map((f) => resolve(f.path));
      const contactSheetPath = parsed.contactSheets?.[0]
        ? resolve(parsed.contactSheets[0])
        : join(absOut, "contact-sheet.jpg");

      return {
        timestampsSec,
        framePaths,
        contactSheetPath,
      };
    },

    async render(
      projectDir: string,
      opts: OssRenderOptions,
    ): Promise<{ outputPath: string; rawOutput: string }> {
      const absDir = resolve(projectDir);
      const absOut = resolve(opts.outputPath);
      mkdirSync(dirname(absOut), { recursive: true });

      const args = [absDir, "--output", absOut, "--quiet"];
      if (opts.fps !== undefined) args.push("--fps", String(opts.fps));
      if (opts.quality !== undefined) args.push("--quality", opts.quality);
      if (opts.workers !== undefined) args.push("--workers", String(opts.workers));
      if (opts.gpu === true) args.push("--gpu");
      if (opts.noBrowserGpu) args.push("--no-browser-gpu");
      if (opts.strict) args.push("--strict");

      const res = await runRaw("render", args, {
        timeoutMs: opts.timeoutMs ?? 600_000,
      });
      const rawOutput = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      if (res.exitCode !== 0 || !existsSync(absOut)) {
        throw new Error(
          `HyperFrames render failed (exit ${res.exitCode}): ${rawOutput.slice(0, 1200)}`,
        );
      }

      return { outputPath: absOut, rawOutput };
    },

    async cloudRender(
      projectDir: string,
      opts: OssRenderOptions,
    ): Promise<{ outputPath: string; rawOutput: string }> {
      const absDir = resolve(projectDir);
      const absOut = resolve(opts.outputPath);
      mkdirSync(dirname(absOut), { recursive: true });

      if (config.hyperframesCreditLimit) {
        writeProjectCreditLimit(absDir, config.hyperframesCreditLimit);
      }

      const args = ["render", absDir, "--output", absOut];
      if (opts.fps !== undefined) args.push("--fps", String(opts.fps));

      const res = await runRaw("cloud", args, {
        timeoutMs: opts.timeoutMs ?? 600_000,
      });
      const rawOutput = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      if (res.exitCode !== 0 || !existsSync(absOut)) {
        throw new Error(
          `HyperFrames cloud render failed (exit ${res.exitCode}): ${rawOutput.slice(0, 1200)}`,
        );
      }

      return { outputPath: absOut, rawOutput };
    },

    async share(projectDir: string): Promise<{ ok: boolean; rawOutput: string }> {
      const absDir = resolve(projectDir);
      const res = await runRaw("share", [absDir], { timeoutMs: 180_000 });
      const rawOutput = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      return { ok: res.exitCode === 0, rawOutput };
    },

    async openInEditor(
      projectDir: string,
      opts: { preferBrowser?: boolean } = {},
    ): Promise<OpenEditorResult> {
      const absDir = resolve(projectDir);
      if (!opts.preferBrowser) {
        const openRes = await runRaw("open", [absDir, "--json"], { timeoutMs: 30_000 });
        const parsed = extractJsonPayload<{ opened?: boolean }>(openRes.stdout);
        if (openRes.exitCode === 0 && parsed?.opened === true) {
          return { openedWith: "desktop-app", projectDir: absDir };
        }
      }
      await runRaw("preview", [absDir], { inheritStdio: true, timeoutMs: 0 });
      return { openedWith: "browser-studio", projectDir: absDir };
    },

    async catchUp(projectDir: string): Promise<CatchUpResult> {
      const absDir = resolve(projectDir);
      const res = await runRaw("catch-up", [absDir, "--json"], { timeoutMs: 30_000 });
      const rawOutput = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      const parsed = extractJsonPayload<{
        project?: string;
        turns?: Array<{ at?: string; asked?: string; did?: string; files?: string[] }>;
        files?: string[];
      }>(res.stdout);
      return {
        project: parsed?.project ?? absDir,
        turns: Array.isArray(parsed?.turns) ? parsed.turns : [],
        files: Array.isArray(parsed?.files) ? parsed.files : [],
        rawOutput,
      };
    },

    async timeline(projectDir: string): Promise<{ ok: boolean; data: unknown; rawOutput: string }> {
      const absDir = resolve(projectDir);
      const res = await runRaw("timeline", [absDir, "--json"], { timeoutMs: 45_000 });
      const rawOutput = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      const data = extractJsonPayload(res.stdout);
      return { ok: res.exitCode === 0 && data !== null, data, rawOutput };
    },

    async doctor(): Promise<{ ok: boolean; rawOutput: string }> {
      const res = await runRaw("doctor", [], { timeoutMs: 45_000 });
      const rawOutput = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
      return { ok: res.exitCode === 0, rawOutput };
    },
  };
}

/** Backward-compatible factory alias. */
export const createOssHyperFramesRunner = createHyperFramesRunner;
