import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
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

export const FABLE_API_MODEL = "claude-fable-5-2" as const;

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
}

function guessAnthropicMediaType(filePath: string): FableImageMediaType {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/png";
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
    throw new Error("Anthropic Fable response contained no text content blocks.");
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
    this.systemPrompt = buildDirectorSystemPrompt(this.modelId);
  }

  /** Returns a read-only view of the immutable session history (useful for auditing & tests). */
  public getConversationHistory(): ReadonlyArray<FableMessageParam> {
    return this.history;
  }

  private buildFilmstripBlocks(preps: ClipMediaPrep[]): FableContentBlock[] {
    const blocks: FableContentBlock[] = [];
    for (const prep of preps) {
      if (!prep.filmstripPath || !fs.existsSync(prep.filmstripPath)) continue;
      const data = fs.readFileSync(prep.filmstripPath).toString("base64");
      blocks.push({
        type: "text",
        text: `Clip ${prep.clipId} 5-frame filmstrip (start | action_start | mid | peak | action_end) — ${prep.rmsEnvelopeSummary}`,
      });
      blocks.push({
        type: "image",
        source: {
          type: "base64",
          media_type: guessAnthropicMediaType(prep.filmstripPath),
          data,
        },
      });
    }
    return blocks;
  }

  private async sendTurn(
    userContent: FableContentBlock[],
    options: { resetHistory: boolean; schema?: Record<string, unknown> },
  ): Promise<FableMessageResponse> {
    const userMessage: FableMessageParam = Object.freeze({
      role: "user" as const,
      content: Object.freeze([...userContent]),
    });

    const baseHistory = options.resetHistory ? [] : this.history;
    const messagesForRequest: FableMessageParam[] = [...baseHistory, userMessage];

    // IMPORTANT for claude-fable-5-2 with adaptive thinking:
    // - Use thinking: { type: "adaptive" } + output_config: { effort: "xhigh" }
    // - NEVER pass temperature, top_p, or top_k!
    const outputConfig: Record<string, unknown> = {
      effort: "xhigh",
    };
    if (options.schema) {
      outputConfig.format = {
        type: "json_schema",
        schema: options.schema,
      };
    }

    const requestParams: Record<string, unknown> = {
      model: FABLE_API_MODEL,
      max_tokens: this.maxTokens,
      thinking: { type: "adaptive" },
      output_config: outputConfig,
      system: this.systemPrompt,
      messages: messagesForRequest,
    };

    const response = await this.client.messages.create(requestParams);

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
      const topClips = [...input.manifest.clips]
        .sort((a, b) => a.rank - b.rank)
        .slice(0, Math.max(1, input.maxClips));
      const topClipIds = new Set(topClips.map((c) => c.clip_id));
      const relevantPreps = input.clipPreps.filter((p) => topClipIds.has(p.clipId));

      const userContent: FableContentBlock[] = [
        {
          type: "text",
          text: buildPlanEditPrompt(input, this.modelId),
        },
        ...this.buildFilmstripBlocks(relevantPreps),
      ];

      const response = await this.sendTurn(userContent, {
        resetHistory: true,
        schema: EDIT_BLUEPRINT_JSON_SCHEMA,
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

      for (const imgPath of input.snapshotImagePaths) {
        if (!imgPath || !fs.existsSync(imgPath)) continue;
        const data = fs.readFileSync(imgPath).toString("base64");
        userContent.push({
          type: "text",
          text: `Rendered QA snapshot (${input.format}, iter ${input.iteration}): ${path.basename(imgPath)}`,
        });
        userContent.push({
          type: "image",
          source: {
            type: "base64",
            media_type: guessAnthropicMediaType(imgPath),
            data,
          },
        });
      }

      // Append onto immutable multi-turn history so all prior thinking blocks stay verbatim!
      const response = await this.sendTurn(userContent, {
        resetHistory: false,
        schema: BLUEPRINT_PATCH_JSON_SCHEMA,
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

  public async generatePublishCopy(input: GeneratePublishCopyInput): Promise<PublishCopy> {
    try {
      const userContent: FableContentBlock[] = [
        {
          type: "text",
          text: buildPublishCopyPrompt(input),
        },
      ];

      // Run publish copy as a standalone single turn (keeping repair history clean)
      const response = await this.client.messages.create({
        model: FABLE_API_MODEL,
        max_tokens: 4096,
        thinking: { type: "adaptive" },
        output_config: {
          effort: "high",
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
        const data = fs.readFileSync(imgPath).toString("base64");
        userContent.push({
          type: "text",
          text: `Rendered snapshot (${input.format}): ${path.basename(imgPath)}`,
        });
        userContent.push({
          type: "image",
          source: {
            type: "base64",
            media_type: guessAnthropicMediaType(imgPath),
            data,
          },
        });
      }

      // Stateless single-turn call so the repair loop's thinking-block history is NEVER mutated.
      const response = await this.client.messages.create({
        model: FABLE_API_MODEL,
        max_tokens: 4096,
        thinking: { type: "adaptive" },
        output_config: {
          effort: "high",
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
