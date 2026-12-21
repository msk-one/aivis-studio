import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { selectVarietyBalancedClips } from "../aivis/variety.js";
import { redactSecrets, stripHeygenEnv } from "../security.js";
import type {
  BlueprintPatch,
  CriticEvaluation,
  DirectorAuthMode,
  DirectorModelId,
  DirectorPlanInput,
  EditBlueprint,
  PublishCopy,
  StudioConfig,
  StudioDirector,
} from "../types/core.js";
import {
  buildCriticEvaluationPrompt,
  buildDiagnoseAndPatchPrompt,
  buildDirectorSystemPrompt,
  buildPlanEditPrompt,
  buildPublishCopyPrompt,
} from "./prompts.js";
import {
  BLUEPRINT_PATCH_JSON_SCHEMA,
  CRITIC_EVALUATION_JSON_SCHEMA,
  EDIT_BLUEPRINT_JSON_SCHEMA,
  PUBLISH_COPY_JSON_SCHEMA,
  extractJsonObject,
  sanitizeAndValidateBlueprint,
  selectCriticSnapshotImagePaths,
  validateBlueprintPatch,
  validateDirectorCriticEvaluation,
  validatePublishCopy,
  type DiagnoseAndPatchInput,
  type EvaluateSnapshotsDirectorInput,
  type GeneratePublishCopyInput,
} from "./types.js";

const execFileAsync = promisify(execFile);

export type SubscriptionCliTool = "claude" | "codex";

export interface ResolvedCliCommand {
  command: string;
  prefixArgs: string[];
  resolvedPath: string;
}

export interface SubscriptionSubprocessRequest {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  stdinText?: string;
  cwd?: string;
  timeoutMs?: number;
}

export interface SubscriptionSubprocessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type SubscriptionSubprocessRunner = (
  req: SubscriptionSubprocessRequest,
) => Promise<SubscriptionSubprocessResult>;

export interface SubscriptionProbeStatus {
  tool: SubscriptionCliTool;
  installed: boolean;
  loggedIn: boolean;
  authMethod?: string;
  subscriptionType?: string;
  resolvedPath?: string;
  summary: string;
}

export interface EffectiveDirectorAuth {
  mode: "api-key" | "subscription";
  detail: string;
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const MAX_CLAUDE_IMAGE_SIDE = 1800;

/**
 * Removes email addresses and API key patterns from subscription CLI diagnostics
 * so personal account metadata is never printed to logs, doctor output, or reports.
 */
export function scrubIdentityPii(text: string): string {
  return redactSecrets(text).replace(EMAIL_RE, "[REDACTED_EMAIL]");
}

/**
 * Default safe subprocess runner using `spawn(..., { shell: false })`.
 * Pipes `stdinText` cleanly so large prompts never exceed OS command-line limits.
 */
export function defaultSubscriptionSubprocessRunner(
  req: SubscriptionSubprocessRequest,
): Promise<SubscriptionSubprocessResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(req.command, req.args, {
      cwd: req.cwd,
      env: req.env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timeoutMs = req.timeoutMs ?? 240_000;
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
            rejectPromise(new Error(`Subscription CLI timed out after ${timeoutMs}ms`));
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
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });

    child.stdin?.on("error", () => {
      // Ignore EPIPE if child exits before consuming stdin
    });

    if (req.stdinText !== undefined) {
      child.stdin?.write(req.stdinText, "utf8");
    }
    child.stdin?.end();
  });
}

function buildSubscriptionChildEnv(
  stripKeys: ReadonlyArray<string>,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const clean = stripHeygenEnv(baseEnv);
  const stripSet = new Set(stripKeys.map((k) => k.toUpperCase()));
  for (const key of Object.keys(clean)) {
    if (stripSet.has(key.toUpperCase())) {
      delete clean[key];
    }
  }
  return clean;
}

/**
 * Resolves a Windows `.cmd` npm shim to its underlying `.js`/`.mjs`/`.exe` target so we can
 * invoke it via `spawn(..., { shell: false })` without triggering Node's CVE-2024-27980 EINVAL.
 */
function resolveWindowsCmdShim(cmdPath: string): ResolvedCliCommand | null {
  try {
    const content = fs.readFileSync(cmdPath, "utf8");
    const cmdDir = path.dirname(cmdPath);
    const jsMatch = /"%dp0%\\([^"]+\.(?:m?js|cjs))"/i.exec(content);
    if (jsMatch?.[1]) {
      const targetJs = path.resolve(cmdDir, jsMatch[1]);
      if (fs.existsSync(targetJs)) {
        return { command: process.execPath, prefixArgs: [targetJs], resolvedPath: targetJs };
      }
    }
    const exeMatch = /"%dp0%\\([^"]+\.exe)"/i.exec(content);
    if (exeMatch?.[1]) {
      const targetExe = path.resolve(cmdDir, exeMatch[1]);
      if (fs.existsSync(targetExe)) {
        return { command: targetExe, prefixArgs: [], resolvedPath: targetExe };
      }
    }
  } catch {
    // ignore unreadable shims
  }
  return null;
}

function toResolvedCommand(candidatePath: string): ResolvedCliCommand | null {
  const resolved = path.resolve(candidatePath);
  if (!fs.existsSync(resolved)) return null;
  const ext = path.extname(resolved).toLowerCase();
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    return { command: process.execPath, prefixArgs: [resolved], resolvedPath: resolved };
  }
  if (process.platform === "win32" && (ext === ".cmd" || ext === ".bat")) {
    return resolveWindowsCmdShim(resolved);
  }
  return { command: resolved, prefixArgs: [], resolvedPath: resolved };
}

/**
 * Locates a local `claude` or `codex` CLI binary safely for `shell: false` execution.
 */
export function resolveSubscriptionCliBinary(
  tool: SubscriptionCliTool,
  explicitBin?: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedCliCommand | null {
  if (explicitBin && explicitBin.trim()) {
    const explicitResolved = toResolvedCommand(explicitBin.trim());
    if (explicitResolved) return explicitResolved;
  }

  const home = os.homedir();
  const isWin = process.platform === "win32";
  const localAppData = env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local");
  const appData = env.APPDATA?.trim() || path.join(home, "AppData", "Roaming");

  const preferredCandidates: string[] =
    tool === "claude"
      ? isWin
        ? [
            path.join(home, ".local", "bin", "claude.exe"),
            path.join(localAppData, "Programs", "claude", "claude.exe"),
            path.join(appData, "npm", "node_modules", "@anthropic-ai", "claude-code", "cli.js"),
            path.join(appData, "npm", "claude.cmd"),
          ]
        : [
            path.join(home, ".local", "bin", "claude"),
            "/usr/local/bin/claude",
            "/opt/homebrew/bin/claude",
          ]
      : isWin
        ? [
            path.join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
            path.join(home, ".local", "bin", "codex.exe"),
            path.join(appData, "npm", "node_modules", "@openai", "codex", "bin", "codex.js"),
            path.join(appData, "npm", "codex.cmd"),
          ]
        : [
            path.join(home, ".local", "bin", "codex"),
            "/usr/local/bin/codex",
            "/opt/homebrew/bin/codex",
          ];

  const pathDirs = (env.PATH || env.Path || "")
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean);

  const pathCandidates: string[] = [];
  for (const dir of pathDirs) {
    if (isWin) {
      pathCandidates.push(path.join(dir, `${tool}.exe`));
      pathCandidates.push(path.join(dir, `${tool}.cmd`));
    } else {
      pathCandidates.push(path.join(dir, tool));
    }
  }

  for (const candidate of [...pathCandidates, ...preferredCandidates]) {
    const resolved = toResolvedCommand(candidate);
    if (resolved) return resolved;
  }

  return null;
}

/**
 * Probes local Claude Code CLI subscription status (`claude auth status`).
 * Strictly ignores `email`, `orgId`, `orgName`, and `configDirectory` to protect user PII.
 */
export async function probeClaudeSubscription(opts?: {
  cliBin?: string;
  runner?: SubscriptionSubprocessRunner;
}): Promise<SubscriptionProbeStatus> {
  const resolved = opts?.runner
    ? { command: opts.cliBin || "claude", prefixArgs: [], resolvedPath: opts.cliBin || "claude" }
    : resolveSubscriptionCliBinary("claude", opts?.cliBin);

  if (!resolved) {
    return {
      tool: "claude",
      installed: false,
      loggedIn: false,
      summary: "not installed (install Claude Code CLI and run: claude auth login)",
    };
  }

  const runner = opts?.runner ?? defaultSubscriptionSubprocessRunner;
  try {
    const res = await runner({
      command: resolved.command,
      args: [...resolved.prefixArgs, "auth", "status"],
      env: buildSubscriptionChildEnv(["ANTHROPIC_API_KEY"]),
      timeoutMs: 8_000,
    });
    const raw = (res.stdout || res.stderr || "").trim();
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const loggedIn = parsed.loggedIn === true;
      const authMethod =
        typeof parsed.authMethod === "string" && parsed.authMethod.trim()
          ? parsed.authMethod.trim()
          : undefined;
      const subscriptionType =
        typeof parsed.subscriptionType === "string" && parsed.subscriptionType.trim()
          ? parsed.subscriptionType.trim()
          : undefined;
      if (loggedIn) {
        const meta = [authMethod, subscriptionType].filter(Boolean).join(", ");
        return {
          tool: "claude",
          installed: true,
          loggedIn: true,
          authMethod,
          subscriptionType,
          resolvedPath: resolved.resolvedPath,
          summary: meta ? `logged in (${meta})` : "logged in (Claude subscription)",
        };
      }
      return {
        tool: "claude",
        installed: true,
        loggedIn: false,
        resolvedPath: resolved.resolvedPath,
        summary: "installed, not logged in (run: claude auth login)",
      };
    } catch {
      const loggedIn = res.exitCode === 0 && /logged\s*in/i.test(raw) && !/not\s+logged\s*in/i.test(raw);
      return {
        tool: "claude",
        installed: true,
        loggedIn,
        resolvedPath: resolved.resolvedPath,
        summary: loggedIn
          ? "logged in (Claude subscription)"
          : "installed, not logged in (run: claude auth login)",
      };
    }
  } catch {
    return {
      tool: "claude",
      installed: true,
      loggedIn: false,
      resolvedPath: resolved.resolvedPath,
      summary: "installed, auth status check failed (run: claude auth login)",
    };
  }
}

/**
 * Probes local OpenAI Codex CLI subscription status (`codex login status`).
 * Strips any email addresses or secrets before building summaries.
 */
export async function probeCodexSubscription(opts?: {
  cliBin?: string;
  runner?: SubscriptionSubprocessRunner;
}): Promise<SubscriptionProbeStatus> {
  const resolved = opts?.runner
    ? { command: opts.cliBin || "codex", prefixArgs: [], resolvedPath: opts.cliBin || "codex" }
    : resolveSubscriptionCliBinary("codex", opts?.cliBin);

  if (!resolved) {
    return {
      tool: "codex",
      installed: false,
      loggedIn: false,
      summary: "not installed (install Codex CLI and run: codex login)",
    };
  }

  const runner = opts?.runner ?? defaultSubscriptionSubprocessRunner;
  try {
    const res = await runner({
      command: resolved.command,
      args: [...resolved.prefixArgs, "login", "status"],
      env: buildSubscriptionChildEnv(["OPENAI_API_KEY", "CODEX_API_KEY"]),
      timeoutMs: 8_000,
    });
    const combined = scrubIdentityPii(`${res.stdout}\n${res.stderr}`.trim());
    const loggedIn =
      res.exitCode === 0 && /logged\s+in/i.test(combined) && !/not\s+logged\s+in/i.test(combined);
    if (loggedIn) {
      const viaChatGpt = /chatgpt/i.test(combined);
      return {
        tool: "codex",
        installed: true,
        loggedIn: true,
        authMethod: viaChatGpt ? "chatgpt" : "codex",
        resolvedPath: resolved.resolvedPath,
        summary: viaChatGpt
          ? "logged in (ChatGPT subscription)"
          : "logged in (Codex subscription)",
      };
    }
    return {
      tool: "codex",
      installed: true,
      loggedIn: false,
      resolvedPath: resolved.resolvedPath,
      summary: "installed, not logged in (run: codex login)",
    };
  } catch {
    return {
      tool: "codex",
      installed: true,
      loggedIn: false,
      resolvedPath: resolved.resolvedPath,
      summary: "installed, login status check failed (run: codex login)",
    };
  }
}

/**
 * Resolves how the configured Director should authenticate (`api-key` vs `subscription`).
 */
export async function resolveEffectiveDirectorAuth(
  config: StudioConfig,
  opts?: { runner?: SubscriptionSubprocessRunner },
): Promise<EffectiveDirectorAuth> {
  const authMode: DirectorAuthMode = config.directorAuthMode ?? "auto";

  if (config.directorModel === "gemini-4-carbon") {
    if (authMode === "subscription") {
      throw new Error(
        'Director "gemini-4-carbon" uses GEMINI_API_KEY (free tier available via Google AI Studio). Use --director-model astra-6.3 (codex) or fable-5.2 (claude) for subscription auth.',
      );
    }
    if (!config.geminiApiKey) {
      throw new Error(
        'Missing GEMINI_API_KEY for directorModel "gemini-4-carbon". Set GEMINI_API_KEY in .env or run "aivis-studio setup".',
      );
    }
    return { mode: "api-key", detail: "GEMINI_API_KEY" };
  }

  if (config.directorModel === "astra-6.3") {
    if (authMode === "api-key") {
      if (!config.openaiApiKey) {
        throw new Error(
          'Missing OPENAI_API_KEY for directorModel "astra-6.3" (--auth-mode api-key). Set OPENAI_API_KEY or switch to --auth-mode subscription.',
        );
      }
      return { mode: "api-key", detail: "OPENAI_API_KEY" };
    }
    if (authMode === "auto" && config.openaiApiKey) {
      return { mode: "api-key", detail: "OPENAI_API_KEY" };
    }
    const probe = await probeCodexSubscription({
      cliBin: config.codexCliBin,
      runner: opts?.runner,
    });
    if (probe.loggedIn) {
      return { mode: "subscription", detail: `codex CLI (${probe.summary})` };
    }
    if (authMode === "subscription") {
      throw new Error(
        `Codex subscription auth requested for "astra-6.3", but codex CLI is ${probe.summary}. Run "codex login" or "aivis-studio setup".`,
      );
    }
    throw new Error(
      `No OPENAI_API_KEY set and codex CLI is ${probe.summary}. Set OPENAI_API_KEY or run "codex login" / "aivis-studio setup".`,
    );
  }

  // fable-5.2
  if (authMode === "api-key") {
    if (!config.anthropicApiKey) {
      throw new Error(
        'Missing ANTHROPIC_API_KEY for directorModel "fable-5.2" (--auth-mode api-key). Set ANTHROPIC_API_KEY or switch to --auth-mode subscription.',
      );
    }
    return { mode: "api-key", detail: "ANTHROPIC_API_KEY" };
  }
  if (authMode === "auto" && config.anthropicApiKey) {
    return { mode: "api-key", detail: "ANTHROPIC_API_KEY" };
  }
  const probe = await probeClaudeSubscription({
    cliBin: config.claudeCliBin,
    runner: opts?.runner,
  });
  if (probe.loggedIn) {
    return { mode: "subscription", detail: `claude CLI (${probe.summary})` };
  }
  if (authMode === "subscription") {
    throw new Error(
      `Claude subscription auth requested for "fable-5.2", but claude CLI is ${probe.summary}. Run "claude auth login" or "aivis-studio setup".`,
    );
  }
  throw new Error(
    `No ANTHROPIC_API_KEY set and claude CLI is ${probe.summary}. Set ANTHROPIC_API_KEY or run "claude auth login" / "aivis-studio setup".`,
  );
}

/**
 * Converts a JSON Schema object into OpenAI Strict Structured Outputs form:
 * every object sets `additionalProperties: false`, lists all keys in `required`,
 * and allows `null` for originally-optional properties.
 */
export function toOpenAiStrictJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const clone: Record<string, unknown> = { ...schema };

  if (clone.type === "object" && clone.properties && typeof clone.properties === "object") {
    const origRequired = new Set(
      Array.isArray(clone.required) ? clone.required.map((r) => String(r)) : [],
    );
    const props = clone.properties as Record<string, Record<string, unknown>>;
    const nextProps: Record<string, unknown> = {};
    const allKeys = Object.keys(props);

    for (const key of allKeys) {
      const converted = toOpenAiStrictJsonSchema(props[key]!);
      if (!origRequired.has(key)) {
        if (typeof converted.type === "string" && converted.type !== "null") {
          nextProps[key] = { ...converted, type: [converted.type, "null"] };
        } else if (Array.isArray(converted.type) && !converted.type.includes("null")) {
          nextProps[key] = { ...converted, type: [...converted.type, "null"] };
        } else if (Array.isArray(converted.anyOf)) {
          nextProps[key] = { ...converted, anyOf: [...converted.anyOf, { type: "null" }] };
        } else {
          nextProps[key] = converted;
        }
      } else {
        nextProps[key] = converted;
      }
    }

    clone.properties = nextProps;
    clone.required = allKeys;
    clone.additionalProperties = false;
  } else if (clone.type === "array" && clone.items && typeof clone.items === "object") {
    clone.items = toOpenAiStrictJsonSchema(clone.items as Record<string, unknown>);
  }

  return clone;
}

function stripNullFieldsDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripNullFieldsDeep(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === null) continue;
      out[k] = stripNullFieldsDeep(v);
    }
    return out;
  }
  return value;
}

async function stageImageForClaudeRead(
  sourcePath: string,
  destPath: string,
): Promise<string | null> {
  if (!sourcePath || !fs.existsSync(sourcePath)) return null;
  try {
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-i",
        sourcePath,
        "-vf",
        `scale='min(${MAX_CLAUDE_IMAGE_SIDE},iw)':'min(${MAX_CLAUDE_IMAGE_SIDE},ih)':force_original_aspect_ratio=decrease`,
        "-frames:v",
        "1",
        destPath,
      ],
      { timeout: 20_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    );
    if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
      return destPath;
    }
  } catch {
    // Fallback to raw copy if ffmpeg is unavailable in unit tests
  }
  try {
    await copyFile(sourcePath, destPath);
    return destPath;
  } catch {
    return null;
  }
}

export interface SubscriptionDirectorOptions {
  cliBin?: string;
  runner?: SubscriptionSubprocessRunner;
  timeoutMs?: number;
}

/**
 * OpenAI ChatGPT/Codex Subscription Director (`astra-6.3` via `codex exec`).
 * Never requires `OPENAI_API_KEY`; authenticates via the user's local `codex login` session.
 */
export class CodexSubscriptionDirector implements StudioDirector {
  public readonly modelId: DirectorModelId = "astra-6.3";
  private readonly cliBin?: string;
  private readonly runner: SubscriptionSubprocessRunner;
  private readonly timeoutMs: number;

  public constructor(options: SubscriptionDirectorOptions = {}) {
    this.cliBin = options.cliBin;
    this.runner = options.runner ?? defaultSubscriptionSubprocessRunner;
    this.timeoutMs = options.timeoutMs ?? 240_000;
  }

  private resolveCmd(): ResolvedCliCommand {
    if (this.runner !== defaultSubscriptionSubprocessRunner) {
      return {
        command: this.cliBin || "codex",
        prefixArgs: [],
        resolvedPath: this.cliBin || "codex",
      };
    }
    const resolved = resolveSubscriptionCliBinary("codex", this.cliBin);
    if (!resolved) {
      throw new Error(
        'Codex CLI not found. Install @openai/codex and run "codex login", or set OPENAI_API_KEY.',
      );
    }
    return resolved;
  }

  private async runCodexStructured(params: {
    systemPrompt: string;
    userPrompt: string;
    schema: Record<string, unknown>;
    imagePaths?: string[];
    enableSearch?: boolean;
  }): Promise<unknown> {
    const cmd = this.resolveCmd();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "aivis-codex-sub-"));
    try {
      const schemaPath = path.join(tmpDir, "schema.json");
      const outPath = path.join(tmpDir, "output.json");
      const strictSchema = toOpenAiStrictJsonSchema(params.schema);
      await writeFile(schemaPath, JSON.stringify(strictSchema), "utf8");

      const validImages = (params.imagePaths ?? [])
        .filter((p) => Boolean(p) && fs.existsSync(p))
        .slice(0, 6);

      const args: string[] = [
        ...cmd.prefixArgs,
        ...(params.enableSearch ? ["--search"] : []),
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        "-s",
        "read-only",
        "--color",
        "never",
        "--output-schema",
        schemaPath,
        "-o",
        outPath,
      ];

      const modelOverride = process.env.CODEX_MODEL?.trim();
      if (modelOverride) {
        args.push("-m", modelOverride);
      }

      for (const imgPath of validImages) {
        args.push("-i", path.resolve(imgPath));
      }
      args.push("-");

      const fullPrompt = [
        params.systemPrompt,
        "",
        "---",
        "",
        params.userPrompt,
        "",
        "Return ONLY valid JSON matching the provided output schema.",
      ].join("\n");

      const res = await this.runner({
        command: cmd.command,
        args,
        env: buildSubscriptionChildEnv(["OPENAI_API_KEY", "CODEX_API_KEY"]),
        stdinText: fullPrompt,
        cwd: tmpDir,
        timeoutMs: this.timeoutMs,
      });

      if (res.exitCode !== 0) {
        const detail = scrubIdentityPii(`${res.stderr}\n${res.stdout}`.trim()).slice(0, 800);
        throw new Error(`codex exec failed (exit ${res.exitCode}): ${detail}`);
      }

      let rawText = "";
      if (fs.existsSync(outPath)) {
        rawText = (await readFile(outPath, "utf8")).trim();
      }
      if (!rawText) {
        rawText = res.stdout.trim();
      }
      const parsed = extractJsonObject(rawText);
      return stripNullFieldsDeep(parsed);
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  public async planEdit(input: DirectorPlanInput): Promise<EditBlueprint> {
    const topClips = selectVarietyBalancedClips(input.manifest.clips, Math.max(1, input.maxClips));
    const topIds = new Set(topClips.map((c) => c.clip_id));
    const filmstrips = input.clipPreps
      .filter((p) => topIds.has(p.clipId) && Boolean(p.filmstripPath))
      .map((p) => p.filmstripPath!);

    const parsed = await this.runCodexStructured({
      systemPrompt: buildDirectorSystemPrompt(this.modelId),
      userPrompt: buildPlanEditPrompt(input, this.modelId),
      schema: EDIT_BLUEPRINT_JSON_SCHEMA,
      imagePaths: filmstrips,
    });
    return sanitizeAndValidateBlueprint(parsed, input, this.modelId);
  }

  public async evaluateSnapshots(input: EvaluateSnapshotsDirectorInput): Promise<CriticEvaluation> {
    const imagePaths = selectCriticSnapshotImagePaths(input.snapshot, 4);
    const parsed = await this.runCodexStructured({
      systemPrompt:
        "You are a strict broadcast & social-video Visual QA Critic. Inspect the attached rendered frames and return calibrated 0-100 rubric JSON.",
      userPrompt: buildCriticEvaluationPrompt(input),
      schema: CRITIC_EVALUATION_JSON_SCHEMA,
      imagePaths,
    });
    return validateDirectorCriticEvaluation(parsed, input);
  }

  public async diagnoseAndPatch(input: DiagnoseAndPatchInput): Promise<BlueprintPatch> {
    const parsed = await this.runCodexStructured({
      systemPrompt: buildDirectorSystemPrompt(this.modelId),
      userPrompt: buildDiagnoseAndPatchPrompt(input),
      schema: BLUEPRINT_PATCH_JSON_SCHEMA,
      imagePaths: input.snapshotImagePaths.slice(0, 5),
    });
    return validateBlueprintPatch(parsed, input.blueprint);
  }

  public async suggestEdit(system: string, prompt: string, schema: Record<string, unknown>): Promise<unknown> {
    return this.runCodexStructured({systemPrompt: system, userPrompt: prompt, schema});
  }

  public async generatePublishCopy(input: GeneratePublishCopyInput): Promise<PublishCopy> {
    const parsed = await this.runCodexStructured({
      systemPrompt: buildDirectorSystemPrompt(this.modelId),
      userPrompt: buildPublishCopyPrompt(input),
      schema: PUBLISH_COPY_JSON_SCHEMA,
    });
    return validatePublishCopy(parsed);
  }
}

/**
 * Anthropic Claude Subscription Director (`fable-5.2` via `claude -p --safe-mode`).
 * Never requires `ANTHROPIC_API_KEY`; authenticates via the user's local `claude auth login` session.
 */
export class ClaudeSubscriptionDirector implements StudioDirector {
  public readonly modelId: DirectorModelId = "fable-5.2";
  private readonly cliBin?: string;
  private readonly runner: SubscriptionSubprocessRunner;
  private readonly timeoutMs: number;

  public constructor(options: SubscriptionDirectorOptions = {}) {
    this.cliBin = options.cliBin;
    this.runner = options.runner ?? defaultSubscriptionSubprocessRunner;
    this.timeoutMs = options.timeoutMs ?? 240_000;
  }

  private resolveCmd(): ResolvedCliCommand {
    if (this.runner !== defaultSubscriptionSubprocessRunner) {
      return {
        command: this.cliBin || "claude",
        prefixArgs: [],
        resolvedPath: this.cliBin || "claude",
      };
    }
    const resolved = resolveSubscriptionCliBinary("claude", this.cliBin);
    if (!resolved) {
      throw new Error(
        'Claude Code CLI not found. Install Claude Code and run "claude auth login", or set ANTHROPIC_API_KEY.',
      );
    }
    return resolved;
  }

  private async runClaudeStructured(params: {
    systemPrompt: string;
    userPrompt: string;
    effort: "high" | "medium";
    jsonSchema?: Record<string, unknown>;
    imagePaths?: string[];
    enableWebSearch?: boolean;
  }): Promise<unknown> {
    const cmd = this.resolveCmd();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "aivis-claude-sub-"));
    try {
      const framesDir = path.join(tmpDir, "frames");
      const stagedPaths: string[] = [];

      const rawImages = (params.imagePaths ?? []).filter((p) => Boolean(p) && fs.existsSync(p)).slice(0, 5);
      if (rawImages.length > 0) {
        await mkdir(framesDir, { recursive: true });
        for (let i = 0; i < rawImages.length; i++) {
          const ext = path.extname(rawImages[i]!).toLowerCase() || ".png";
          const dest = path.join(framesDir, `frame_${String(i + 1).padStart(2, "0")}${ext}`);
          const staged = await stageImageForClaudeRead(rawImages[i]!, dest);
          if (staged) stagedPaths.push(staged);
        }
      }

      const tools: string[] = [];
      if (stagedPaths.length > 0) tools.push("Read");
      if (params.enableWebSearch) tools.push("WebSearch");

      // IMPORTANT: Use --safe-mode (keeps OAuth/keychain subscription auth while disabling user hooks/MCPs).
      // NEVER pass --bare, which disables OAuth subscription auth.
      const args: string[] = [
        ...cmd.prefixArgs,
        "-p",
        "--safe-mode",
        "--no-session-persistence",
        "--permission-prompts",
        "none",
        "--output-format",
        "json",
        "--model",
        process.env.CLAUDE_MODEL?.trim() || "fable",
        "--effort",
        process.env.AIVIS_CLAUDE_EFFORT === "high" ? "high" : params.effort,
        "--system-prompt",
        params.systemPrompt,
        "--tools",
        tools.join(","),
      ];

      if (tools.length > 0) {
        args.push("--allowedTools", tools.join(","));
      }
      if (stagedPaths.length > 0) {
        args.push("--add-dir", framesDir);
      }
      if (params.jsonSchema) {
        args.push("--json-schema", JSON.stringify(params.jsonSchema));
      }

      const imagePreamble =
        stagedPaths.length > 0
          ? [
              "VISUAL FRAMES TO INSPECT FIRST (call the Read tool on each image file path below before producing your final JSON):",
              ...stagedPaths.map((p) => `- ${p}`),
              "",
            ].join("\n")
          : "";

      const promptBody = [
        imagePreamble,
        params.userPrompt,
        params.jsonSchema
          ? ""
          : "\nCRITICAL: Output ONLY the raw JSON object starting with { and ending with } (no markdown fences or prose).",
      ]
        .filter(Boolean)
        .join("\n");

      const res = await this.runner({
        command: cmd.command,
        args,
        env: buildSubscriptionChildEnv(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]),
        stdinText: promptBody,
        cwd: tmpDir,
        timeoutMs: this.timeoutMs,
      });

      if (res.exitCode !== 0) {
        if (/hit your [^"]{0,40}limit|rate.limit.exceeded/i.test(res.stdout)) {
          throw new Error("Claude subscription limit reached.");
        }
        const detail = scrubIdentityPii(`${res.stderr}\n${res.stdout}`.trim()).slice(0, 800);
        throw new Error(`claude -p failed (exit ${res.exitCode}): ${detail}`);
      }

      const rawStdout = res.stdout.trim();
      try {
        const envelope = JSON.parse(rawStdout) as Record<string, unknown>;
        if (envelope.structured_output && typeof envelope.structured_output === "object") {
          return envelope.structured_output;
        }
        if (typeof envelope.result === "string" && envelope.result.trim()) {
          return extractJsonObject(envelope.result);
        }
      } catch {
        // Fall through to raw JSON extraction
      }
      return extractJsonObject(rawStdout);
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  public async planEdit(input: DirectorPlanInput): Promise<EditBlueprint> {
    const topClips = selectVarietyBalancedClips(input.manifest.clips, Math.max(1, input.maxClips));
    const topIds = new Set(topClips.map((c) => c.clip_id));
    const filmstrips = input.clipPreps
      .filter((p) => topIds.has(p.clipId) && Boolean(p.filmstripPath))
      .map((p) => p.filmstripPath!);

    // Omit --json-schema on EditBlueprint to avoid Anthropic's compiled-grammar size cap;
    // sanitizeAndValidateBlueprint validates strictly with Zod.
    const parsed = await this.runClaudeStructured({
      systemPrompt: buildDirectorSystemPrompt(this.modelId),
      userPrompt: buildPlanEditPrompt(input, this.modelId),
      effort: "high",
      imagePaths: filmstrips,
    });
    return sanitizeAndValidateBlueprint(parsed, input, this.modelId);
  }

  public async evaluateSnapshots(input: EvaluateSnapshotsDirectorInput): Promise<CriticEvaluation> {
    const imagePaths = selectCriticSnapshotImagePaths(input.snapshot, 4);
    const parsed = await this.runClaudeStructured({
      systemPrompt:
        "You are a strict broadcast & social-video Visual QA Critic. Inspect the attached rendered frames and return calibrated 0-100 rubric JSON.",
      userPrompt: buildCriticEvaluationPrompt(input),
      effort: "medium",
      jsonSchema: CRITIC_EVALUATION_JSON_SCHEMA,
      imagePaths,
    });
    return validateDirectorCriticEvaluation(parsed, input);
  }

  public async diagnoseAndPatch(input: DiagnoseAndPatchInput): Promise<BlueprintPatch> {
    const parsed = await this.runClaudeStructured({
      systemPrompt: buildDirectorSystemPrompt(this.modelId),
      userPrompt: buildDiagnoseAndPatchPrompt(input),
      effort: "medium",
      jsonSchema: BLUEPRINT_PATCH_JSON_SCHEMA,
      imagePaths: input.snapshotImagePaths.slice(0, 5),
    });
    return validateBlueprintPatch(parsed, input.blueprint);
  }

  public async suggestEdit(system: string, prompt: string, schema: Record<string, unknown>): Promise<unknown> {
    return this.runClaudeStructured({systemPrompt: system, userPrompt: prompt, jsonSchema: schema, effort: "medium"});
  }

  public async generatePublishCopy(input: GeneratePublishCopyInput): Promise<PublishCopy> {
    const parsed = await this.runClaudeStructured({
      systemPrompt: buildDirectorSystemPrompt(this.modelId),
      userPrompt: buildPublishCopyPrompt(input),
      effort: "medium",
      jsonSchema: PUBLISH_COPY_JSON_SCHEMA,
    });
    return validatePublishCopy(parsed);
  }
}

/**
 * Synthesizes a viral research playbook over the user's local `claude` or `codex` subscription CLI
 * when running `aivis-studio research` without pay-per-token API keys.
 */
export async function synthesizePlaybookViaSubscriptionCli(params: {
  modelId: "astra-6.3" | "fable-5.2";
  prompt: string;
  thumbnailPaths: string[];
  config: StudioConfig;
  runner?: SubscriptionSubprocessRunner;
}): Promise<unknown> {
  if (params.modelId === "fable-5.2") {
    const director = new ClaudeSubscriptionDirector({
      cliBin: params.config.claudeCliBin,
      runner: params.runner,
    });
    return (
      director as unknown as {
        runClaudeStructured(args: {
          systemPrompt: string;
          userPrompt: string;
          effort: "high" | "medium";
          imagePaths?: string[];
          enableWebSearch?: boolean;
        }): Promise<unknown>;
      }
    ).runClaudeStructured({
      systemPrompt:
        "You are an expert video packaging researcher. Analyze the provided benchmarks and thumbnails and return ONLY valid JSON matching the requested schema.",
      userPrompt: params.prompt,
      effort: "medium",
      imagePaths: params.thumbnailPaths,
      enableWebSearch: true,
    });
  }

  const director = new CodexSubscriptionDirector({
    cliBin: params.config.codexCliBin,
    runner: params.runner,
  });
  return (
    director as unknown as {
      runCodexStructured(args: {
        systemPrompt: string;
        userPrompt: string;
        schema: Record<string, unknown>;
        imagePaths?: string[];
        enableSearch?: boolean;
      }): Promise<unknown>;
    }
  ).runCodexStructured({
    systemPrompt:
      "You are an expert video packaging researcher. Analyze the provided benchmarks and thumbnails and return ONLY valid JSON.",
    userPrompt: params.prompt,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["topChannels", "videoWhyClicked", "platformGuidelines", "directorDirectives"],
      properties: {
        topChannels: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["channel", "formatPattern"],
            properties: {
              channel: { type: "string" },
              formatPattern: { type: "string" },
            },
          },
        },
        videoWhyClicked: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["videoId", "whyItClicked"],
            properties: {
              videoId: { type: "string" },
              whyItClicked: { type: "string" },
            },
          },
        },
        platformGuidelines: {
          type: "object",
          additionalProperties: false,
          required: ["youtube16x9", "shorts9x16", "reddit"],
          properties: {
            youtube16x9: { type: "array", items: { type: "string" } },
            shorts9x16: { type: "array", items: { type: "string" } },
            reddit: { type: "array", items: { type: "string" } },
          },
        },
        directorDirectives: {
          type: "object",
          additionalProperties: false,
          required: [
            "recommendedTargetDurationSec",
            "idealSceneDurationRangeSec",
            "minDistinctClipsRatio",
            "shaderTransitionRatio",
            "openingHookRule",
            "featureBoxRule",
            "titleFormulas",
          ],
          properties: {
            recommendedTargetDurationSec: { type: "number" },
            idealSceneDurationRangeSec: { type: "array", items: { type: "number" } },
            minDistinctClipsRatio: { type: "number" },
            shaderTransitionRatio: { type: "number" },
            openingHookRule: { type: "string" },
            featureBoxRule: { type: "string" },
            titleFormulas: { type: "array", items: { type: "string" } },
          },
        },
      },
    },
    imagePaths: params.thumbnailPaths,
    enableSearch: true,
  });
}
