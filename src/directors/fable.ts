import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { selectVarietyBalancedClips } from "../aivis/variety.js";
import { redactSecrets } from "../security.js";
import type {
  BlueprintPatch,
  ClipMediaPrep,
  CriticEvaluation,
  DirectorModelId,
  DirectorPlanInput,
  EditBlueprint,
  PublishCopy,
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

export const FABLE_API_MODEL = "claude-fable-5-2" as const;
const execFileAsync = promisify(execFile);
const ANTHROPIC_MAX_IMAGE_SIDE_PX = 1800;
const ANTHROPIC_PROBE_MIN_BYTES = 32 * 1024;

export type FableImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface FableTextBlock {
  type: "text";
  text: string;
}

export interface FableImageBlock {
  type: "image";
  source: {
    type: "base64";
    media_type: FableImageMediaType;
    data: string;
  };
}

export interface FableThinkingBlock {
  type: "thinking";
  thinking: string;
  signature: string;
}

export interface FableRedactedThinkingBlock {
  type: "redacted_thinking";
  data: string;
}

export type FableContentBlock =
  | FableTextBlock
  | FableImageBlock
  | FableThinkingBlock
  | FableRedactedThinkingBlock
  | Record<string, unknown>;

export interface FableMessageParam {
  readonly role: "user" | "assistant";
  readonly content: ReadonlyArray<FableContentBlock>;
}

export interface FableMessageResponse {
  id?: string;
  stop_reason?: string | null;
  content: FableContentBlock[];
}

export interface FableClientLike {
  messages: {
    create(params: Record<string, unknown>): Promise<FableMessageResponse>;
  };
}

export interface FableDirectorOptions {
  apiKey?: string;
  client?: FableClientLike;
  maxTokens?: number;
  effort?: "low" | "medium" | "high" | "xhigh";
}

function guessAnthropicMediaType(filePath: string): FableImageMediaType {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/png";
}

/**
 * Loads an image as base64 for Anthropic Messages API, downscaling images larger than
 * `ANTHROPIC_MAX_IMAGE_SIDE_PX` (e.g. tall 9:16 contact sheets at 1816x3295) so multi-turn
 * conversations exceeding 20 cumulative images never trigger `image_dimensions_too_large`.
 * Small synthetic files (<= 32 KB) skip ffprobe/ffmpeg cleanly.
 */
async function loadAnthropicImageBase64(
  filePath: string,
): Promise<{ media_type: FableImageMediaType; data: string }> {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > ANTHROPIC_PROBE_MIN_BYTES) {
      const { stdout } = await execFileAsync(
        "ffprobe",
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=width,height",
          "-of",
          "csv=s=x:p=0",
          "-i",
          filePath,
        ],
        { timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true },
      );
      const dims = stdout.trim().split("x");
      const width = Number(dims[0]);
      const height = Number(dims[1]);
      if (
        Number.isFinite(width) &&
        Number.isFinite(height) &&
        Math.max(width, height) > ANTHROPIC_MAX_IMAGE_SIDE_PX
      ) {
        const cachedJpg = `${filePath}.fable1800.jpg`;
        if (!fs.existsSync(cachedJpg) || fs.statSync(cachedJpg).size === 0) {
          await execFileAsync(
            "ffmpeg",
            [
              "-y",
              "-v",
              "error",
              "-i",
              filePath,
              "-vf",
              `scale=${ANTHROPIC_MAX_IMAGE_SIDE_PX}:${ANTHROPIC_MAX_IMAGE_SIDE_PX}:force_original_aspect_ratio=decrease`,
              "-frames:v",
              "1",
              "-q:v",
              "3",
              cachedJpg,
            ],
            { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
          );
        }
        if (fs.existsSync(cachedJpg) && fs.statSync(cachedJpg).size > 0) {
          return {
            media_type: "image/jpeg",
            data: fs.readFileSync(cachedJpg).toString("base64"),
          };
        }
      }
    }
  } catch {
    // Gracefully fall back to original file bytes
  }

  return {
    media_type: guessAnthropicMediaType(filePath),
    data: fs.readFileSync(filePath).toString("base64"),
  };
}

function selectRepairSnapshotPaths(paths: string[], maxCount = 5): string[] {
  const existing = paths.filter((p) => Boolean(p) && fs.existsSync(p));
  if (existing.length <= maxCount) return existing;
  // Keep index 0 (contact sheet when present) + evenly sampled remaining frames
  const selected: string[] = [existing[0]!];
  const rest = existing.slice(1);
  const slots = maxCount - 1;
  for (let i = 0; i < slots; i++) {
    const idx = Math.round((i * (rest.length - 1)) / Math.max(1, slots - 1));
    const candidate = rest[idx];
    if (candidate && !selected.includes(candidate)) {
      selected.push(candidate);
    }
  }
  return selected;
}

function hasAnthropicText(response: FableMessageResponse): boolean {
  return (response.content ?? []).some(
    (block) =>
      block &&
      typeof block === "object" &&
      "type" in block &&
      block.type === "text" &&
      "text" in block &&
      typeof block.text === "string" &&
      block.text.trim().length > 0,
  );
}

function extractAnthropicText(response: FableMessageResponse): string {
  const parts: string[] = [];
  for (const block of response.content ?? []) {
    if (
      block &&
      typeof block === "object" &&
      "type" in block &&
      block.type === "text" &&
      "text" in block &&
      typeof block.text === "string" &&
      block.text.trim()
    ) {
      parts.push(block.text);
    }
  }
  if (parts.length === 0) {
    const types = (response.content ?? [])
      .map((b) => (b && typeof b === "object" && "type" in b ? String(b.type) : typeof b))
      .join(",");
    throw new Error(
      `Anthropic Fable response contained no text content blocks (stop_reason=${response.stop_reason ?? "unknown"}, blocks=[${types}]).`,
    );
  }
  return parts.join("\n").trim();
}

/**
 * Clones the assistant's returned content blocks verbatim (preserving exact `thinking` + `signature`
 * and `redacted_thinking` + `data` blocks in their exact original order) so multi-turn follow-ups
 * never trigger prefix-modification 400 errors.
 */
function preserveAssistantBlocksVerbatim(
  blocks: ReadonlyArray<FableContentBlock>,
): ReadonlyArray<FableContentBlock> {
  return Object.freeze(
    blocks.map((block) => {
      if (block && typeof block === "object") {
        return Object.freeze({ ...block });
      }
      return block;
    }),
  );
}

export class FableStudioDirector implements StudioDirector {
  public readonly modelId: DirectorModelId = "fable-5.2";
  private readonly client: FableClientLike;
  private readonly apiKey?: string;
  private readonly maxTokens: number;
  private readonly effort: "low" | "medium" | "high" | "xhigh";
  private readonly systemPrompt: string;
  /** Immutable multi-turn conversation history preserving assistant thinking blocks verbatim. */
  private history: ReadonlyArray<FableMessageParam> = Object.freeze([]);

  public constructor(options: FableDirectorOptions) {
    this.apiKey = options.apiKey;
    if (options.client) {
      this.client = options.client;
    } else {
      if (!options.apiKey) {
        throw new Error('FableStudioDirector requires ANTHROPIC_API_KEY when no custom client is provided.');
      }
      this.client = new Anthropic({ apiKey: options.apiKey }) as unknown as FableClientLike;
    }
    this.maxTokens = Math.max(4096, options.maxTokens ?? 16384);
    this.effort = options.effort ?? "high";
    this.systemPrompt = buildDirectorSystemPrompt(this.modelId);
  }

  /** Returns a read-only view of the immutable session history (useful for auditing & tests). */
  public getConversationHistory(): ReadonlyArray<FableMessageParam> {
    return this.history;
  }

  private async buildFilmstripBlocks(preps: ClipMediaPrep[]): Promise<FableContentBlock[]> {
    const blocks: FableContentBlock[] = [];
    for (const prep of preps) {
      if (!prep.filmstripPath || !fs.existsSync(prep.filmstripPath)) continue;
      const img = await loadAnthropicImageBase64(prep.filmstripPath);
      blocks.push({
        type: "text",
        text: `Clip ${prep.clipId} 5-frame filmstrip (start | action_start | mid | peak | action_end) — ${prep.rmsEnvelopeSummary}`,
      });
      blocks.push({
        type: "image",
        source: {
          type: "base64",
          media_type: img.media_type,
          data: img.data,
        },
      });
    }
    return blocks;
  }

  private async sendTurn(
    userContent: FableContentBlock[],
    options: {
      resetHistory: boolean;
      schema?: Record<string, unknown>;
      effort?: "low" | "medium" | "high" | "xhigh";
    },
  ): Promise<FableMessageResponse> {
    const userMessage: FableMessageParam = Object.freeze({
      role: "user" as const,
      content: Object.freeze([...userContent]),
    });

    const baseHistory = options.resetHistory ? [] : this.history;
    const messagesForRequest: FableMessageParam[] = [...baseHistory, userMessage];

    // IMPORTANT for claude-fable-5-2 with adaptive thinking:
    // - Use thinking: { type: "adaptive" } + output_config: { effort } (standard tier ONLY;
    //   never pass service_tier: "priority" / "fast", and NEVER pass temperature, top_p, or top_k!)
    const buildParams = (effortLevel: "low" | "medium" | "high" | "xhigh"): Record<string, unknown> => {
      const outputConfig: Record<string, unknown> = {
        effort: effortLevel,
      };
      if (options.schema) {
        outputConfig.format = {
          type: "json_schema",
          schema: options.schema,
        };
      }
      return {
        model: FABLE_API_MODEL,
        max_tokens: this.maxTokens,
        thinking: { type: "adaptive" },
        output_config: outputConfig,
        system: this.systemPrompt,
        messages: messagesForRequest,
      };
    };

    const primaryEffort = options.effort ?? this.effort;
    let response = await this.client.messages.create(buildParams(primaryEffort));
    if (!hasAnthropicText(response) && primaryEffort !== "low") {
      // Adaptive thinking consumed max_tokens; step down effort cleanly until text emits
      const nextEffort = primaryEffort === "medium" ? "low" : "medium";
      response = await this.client.messages.create(buildParams(nextEffort));
      if (!hasAnthropicText(response) && nextEffort !== "low") {
        response = await this.client.messages.create(buildParams("low"));
      }
    }

    const assistantMessage: FableMessageParam = Object.freeze({
      role: "assistant" as const,
      content: preserveAssistantBlocksVerbatim(response.content ?? []),
    });

    // Replace history reference immutably — prior turns are NEVER mutated.
    this.history = Object.freeze([...messagesForRequest, assistantMessage]);
    return response;
  }

  public async planEdit(input: DirectorPlanInput): Promise<EditBlueprint> {
    try {
      const topClips = selectVarietyBalancedClips(
        input.manifest.clips,
        Math.max(1, input.maxClips),
      );
      const topClipIds = new Set(topClips.map((c) => c.clip_id));
      const relevantPreps = input.clipPreps.filter((p) => topClipIds.has(p.clipId));

      const filmstripBlocks = await this.buildFilmstripBlocks(relevantPreps);
      const userContent: FableContentBlock[] = [
        {
          type: "text",
          text: buildPlanEditPrompt(input, this.modelId),
        },
        ...filmstripBlocks,
      ];

      // Omit output_config.format on planEdit because EDIT_BLUEPRINT_JSON_SCHEMA (~65 properties)
      // exceeds Anthropic's server-side CFG grammar compiler limit ("compiled grammar is too large").
      // Exact schema instructions are embedded in buildPlanEditPrompt and enforced by sanitizeAndValidateBlueprint.
      const response = await this.sendTurn(userContent, {
        resetHistory: true,
      });

      const text = extractAnthropicText(response);
      const parsedJson = extractJsonObject(text);
      return sanitizeAndValidateBlueprint(parsedJson, input, this.modelId);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`FableStudioDirector.planEdit failed: ${msg}`);
    }
  }

  public async diagnoseAndPatch(input: DiagnoseAndPatchInput): Promise<BlueprintPatch> {
    try {
      const userContent: FableContentBlock[] = [
        {
          type: "text",
          text: buildDiagnoseAndPatchPrompt(input),
        },
      ];

      for (const imgPath of selectRepairSnapshotPaths(input.snapshotImagePaths, 5)) {
        const img = await loadAnthropicImageBase64(imgPath);
        userContent.push({
          type: "text",
          text: `Rendered QA snapshot (${input.format}, iter ${input.iteration}): ${path.basename(imgPath)}`,
        });
        userContent.push({
          type: "image",
          source: {
            type: "base64",
            media_type: img.media_type,
            data: img.data,
          },
        });
      }

      // Append onto immutable multi-turn history so all prior thinking blocks stay verbatim!
      const response = await this.sendTurn(userContent, {
        resetHistory: false,
        schema: BLUEPRINT_PATCH_JSON_SCHEMA,
        effort: "medium",
      });

      const text = extractAnthropicText(response);
      const parsedJson = extractJsonObject(text);
      return validateBlueprintPatch(parsedJson, input.blueprint);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`FableStudioDirector.diagnoseAndPatch failed: ${msg}`);
    }
  }

  public async suggestEdit(system: string, prompt: string, schema: Record<string, unknown>): Promise<unknown> {
    const response = await this.client.messages.create({
      model: FABLE_API_MODEL, max_tokens: 8192, system,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
      output_config: { format: { type: "json_schema", schema } },
    });
    return extractJsonObject(extractAnthropicText(response));
  }

  public async generatePublishCopy(input: GeneratePublishCopyInput): Promise<PublishCopy> {
    try {
      const userContent: FableContentBlock[] = [
        {
          type: "text",
          text: buildPublishCopyPrompt(input),
        },
      ];

      // Run publish copy as a standalone single turn (keeping repair history clean)
      const makeCopyParams = (effortLevel: "medium" | "low"): Record<string, unknown> => ({
        model: FABLE_API_MODEL,
        max_tokens: 8192,
        thinking: { type: "adaptive" },
        output_config: {
          effort: effortLevel,
          format: {
            type: "json_schema",
            schema: PUBLISH_COPY_JSON_SCHEMA,
          },
        },
        system: this.systemPrompt,
        messages: [
          {
            role: "user",
            content: userContent,
          },
        ],
      });

      let response = await this.client.messages.create(makeCopyParams("medium"));
      if (!hasAnthropicText(response)) {
        response = await this.client.messages.create(makeCopyParams("low"));
      }

      const text = extractAnthropicText(response);
      const parsedJson = extractJsonObject(text);
      return validatePublishCopy(parsedJson);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`FableStudioDirector.generatePublishCopy failed: ${msg}`);
    }
  }

  public async evaluateSnapshots(
    input: EvaluateSnapshotsDirectorInput,
  ): Promise<CriticEvaluation> {
    try {
      const userContent: FableContentBlock[] = [
        {
          type: "text",
          text: buildCriticEvaluationPrompt(input),
        },
      ];

      for (const imgPath of selectCriticSnapshotImagePaths(input.snapshot)) {
        if (!imgPath || !fs.existsSync(imgPath)) continue;
        const img = await loadAnthropicImageBase64(imgPath);
        userContent.push({
          type: "text",
          text: `Rendered snapshot (${input.format}): ${path.basename(imgPath)}`,
        });
        userContent.push({
          type: "image",
          source: {
            type: "base64",
            media_type: img.media_type,
            data: img.data,
          },
        });
      }

      // Stateless single-turn call so the repair loop's thinking-block history is NEVER mutated.
      const makeEvalParams = (effortLevel: "medium" | "low"): Record<string, unknown> => ({
        model: FABLE_API_MODEL,
        max_tokens: 12288,
        thinking: { type: "adaptive" },
        output_config: {
          effort: effortLevel,
          format: {
            type: "json_schema",
            schema: CRITIC_EVALUATION_JSON_SCHEMA,
          },
        },
        system: this.systemPrompt,
        messages: [
          {
            role: "user",
            content: userContent,
          },
        ],
      });

      let response = await this.client.messages.create(makeEvalParams("medium"));
      if (!hasAnthropicText(response)) {
        response = await this.client.messages.create(makeEvalParams("low"));
      }

      const text = extractAnthropicText(response);
      const parsedJson = extractJsonObject(text);
      return validateDirectorCriticEvaluation(parsedJson, input);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`FableStudioDirector.evaluateSnapshots failed: ${msg}`);
    }
  }
}
