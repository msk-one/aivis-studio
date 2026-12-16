import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import type {
  HyperFramesCheckFinding,
  HyperFramesCheckResult,
  HyperFramesLintFinding,
  HyperFramesLintResult,
  SnapshotCaptureResult,
  StudioConfig,
} from "../types/core.js";

export const ALLOWED_OSS_COMMANDS = [
  "lint",
  "check",
  "snapshot",
  "preview",
  "render",
  "timeline",
  "audio",
  "doctor",
] as const;

export type AllowedOssCommand = (typeof ALLOWED_OSS_COMMANDS)[number];

const ALLOWED_COMMAND_SET = new Set<string>(ALLOWED_OSS_COMMANDS);

const FORBIDDEN_COMMANDS = new Set<string>([
  "auth",
  "cloud",
  "share",
  "publish",
  "billing",
  "lambda",
  "cloudrun",
  "login",
  "logout",
  "upload",
  "sync",
  "upgrade",
  "account",
  "credits",
  "sites",
]);

const FORBIDDEN_FLAG_PREFIXES = [
  "--cloud",
  "--lambda",
  "--cloudrun",
  "--remote",
  "--share",
  "--publish",
  "--upload",
];

const WINDOWS_DEFAULT_CHROME_PATHS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

export class OssBoundaryViolationError extends Error {
  readonly command: string;
  readonly args: string[];
  readonly reason: string;

  constructor(command: string, args: readonly string[], reason: string) {
    super(`OSS Boundary Violation blocked HyperFrames invocation "${command}": ${reason}`);
    this.name = "OssBoundaryViolationError";
    this.command = command;
    this.args = [...args];
    this.reason = reason;
  }
}

/**
 * Enforces the strict OSS-only fence on all HyperFrames CLI invocations.
 * Throws `OssBoundaryViolationError` synchronously before any child process can spawn.
 */
export function assertOssCommandAllowed(
  subcommand: string,
  args: readonly string[] = [],
): asserts subcommand is AllowedOssCommand {
  const normalized = subcommand.trim().toLowerCase();
  if (!normalized) {
    throw new OssBoundaryViolationError(subcommand, args, "Empty subcommand is not allowed.");
  }

  if (FORBIDDEN_COMMANDS.has(normalized)) {
    throw new OssBoundaryViolationError(
      subcommand,
      args,
      `Subcommand "${normalized}" accesses paid/cloud/auth services outside the local OSS boundary.`,
    );
  }

  if (!ALLOWED_COMMAND_SET.has(normalized)) {
    throw new OssBoundaryViolationError(
      subcommand,
      args,
      `Subcommand "${normalized}" is not in the allowed local OSS command list (${ALLOWED_OSS_COMMANDS.join(", ")}).`,
    );
  }

  for (const rawArg of args) {
    const trimmed = rawArg.trim();
    const lower = trimmed.toLowerCase();
    for (const forbiddenFlag of FORBIDDEN_FLAG_PREFIXES) {
      if (lower === forbiddenFlag || lower.startsWith(`${forbiddenFlag}=`)) {
        throw new OssBoundaryViolationError(
          subcommand,
          args,
          `Flag "${rawArg}" is forbidden by the local OSS-only boundary.`,
        );
      }
    }
    if (!trimmed.startsWith("-") && FORBIDDEN_COMMANDS.has(lower)) {
      // Allow filesystem paths that merely contain words only when they have path separators/extensions;
      // reject bare forbidden subcommand tokens like `hyperframes render cloud`.
      throw new OssBoundaryViolationError(
        subcommand,
        args,
        `Argument "${rawArg}" attempts to invoke forbidden cloud/auth subcommand "${lower}".`,
      );
    }
  }
}

/**
 * Resolves the local Chrome executable path for Puppeteer/HyperFrames without relying
 * on cloud browsers.
 */
export function resolveDefaultChromePath(config: StudioConfig): string | undefined {
  if (config.chromePath && config.chromePath.trim()) {
    return config.chromePath.trim();
  }
  if (process.platform === "win32") {
    for (const candidate of WINDOWS_DEFAULT_CHROME_PATHS) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

/**
 * Constructs a sanitized child-process environment for local HyperFrames execution:
 * - Strips all `HEYGEN_*` variables and `HYPERFRAMES_API_KEY` / cloud token variables.
 * - Sets `CHROME_PATH` to the configured or detected local Chrome binary.
 * - Disables telemetry.
 */
export function buildOssChildEnv(
  config: StudioConfig,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (
      upper.startsWith("HEYGEN_") ||
      upper === "HYPERFRAMES_API_KEY" ||
      upper === "HYPERFRAMES_TOKEN" ||
      upper === "HYPERFRAMES_CLOUD_TOKEN" ||
      upper === "HF_CLOUD_TOKEN"
    ) {
      continue;
    }
    sanitized[key] = value;
  }

  sanitized.DO_NOT_TRACK = "1";
  sanitized.HYPERFRAMES_NO_TELEMETRY = "1";

  const chromePath = resolveDefaultChromePath(config);
  if (chromePath) {
    sanitized.CHROME_PATH = chromePath;
  }

  return sanitized;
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
  noBrowserGpu?: boolean;
  strict?: boolean;
  timeoutMs?: number;
}

export interface OssHyperFramesRunner {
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
  timeline(projectDir: string): Promise<{ ok: boolean; data: unknown; rawOutput: string }>;
  doctor(): Promise<{ ok: boolean; rawOutput: string }>;
}

/**
 * Extracts a JSON object payload from CLI stdout even if non-JSON log lines precede or follow it.
 */
export function extractJsonPayload<T = Record<string, unknown>>(stdout: string): T | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Fallback: locate outermost JSON object in stdout.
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
  subcommand: AllowedOssCommand,
  args: string[],
  env: NodeJS.ProcessEnv,
  opts: { cwd?: string; timeoutMs?: number } = {},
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
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timeoutMs = opts.timeoutMs ?? 180_000;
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
              new Error(`HyperFrames OSS command "${subcommand}" timed out after ${timeoutMs}ms`),
            );
          }, timeoutMs)
        : null;

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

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

export function createOssHyperFramesRunner(config: StudioConfig): OssHyperFramesRunner {
  const cliBin = resolve(config.hyperframesCliBin);

  async function runRaw(
    subcommand: string,
    args: string[],
    opts: { cwd?: string; timeoutMs?: number } = {},
  ): Promise<RawOssCommandResult> {
    assertOssCommandAllowed(subcommand, args);
    const env = buildOssChildEnv(config);
    return spawnHyperFramesCli(cliBin, subcommand, args, env, opts);
  }

  return {
    runRaw,

    async lint(projectDir: string): Promise<HyperFramesLintResult> {
      const absDir = resolve(projectDir);
      const res = await runRaw("lint", [absDir, "--json"], { timeoutMs: 60_000 });
      return parseLintJson(res.stdout, res.stderr, res.exitCode);
    },

    async check(projectDir: string, opts: OssCheckOptions = {}): Promise<HyperFramesCheckResult> {
      const absDir = resolve(projectDir);
      const args = [absDir, "--json"];
      if (opts.noCache !== false) args.push("--no-cache");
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
