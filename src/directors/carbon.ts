import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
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

export const CARBON_API_MODEL = "gemini-4-carbon" as const;

export interface CarbonInteractionOutputBlock {
  type?: string;
  text?: string;
}

export interface CarbonInteractionResponse {
  id?: string;
  outputs?: CarbonInteractionOutputBlock[];
}

export interface CarbonUploadedFile {
  name?: string;
  uri?: string;
  mimeType?: string;
  state?: string;
}

export interface CarbonClientLike {
  interactions: {
    create(params: Record<string, unknown>): Promise<CarbonInteractionResponse>;
  };
  files: {
    upload(params: { file: string; config?: { mimeType?: string } }): Promise<CarbonUploadedFile>;
    get(params: { name: string }): Promise<CarbonUploadedFile>;
    delete(params: { name: string }): Promise<unknown>;
  };
}

export interface CarbonDirectorOptions {
  apiKey?: string;
  client?: CarbonClientLike;
  /** Upload top clip MP4 files via Files API in addition to 5-frame filmstrips. Default: false. */
  uploadClips?: boolean;
  /** Max clip MP4s to upload when `uploadClips` is true. Default: 4. */
  maxUploadedClips?: number;
  /** File processing poll interval in ms. Default: 2000. */
  filePollIntervalMs?: number;
  /** File processing timeout in ms. Default: 120000. */
  filePollTimeoutMs?: number;
}

function guessImageMimeType(filePath: string): "image/png" | "image/jpeg" | "image/webp" {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

function extractInteractionText(response: CarbonInteractionResponse): string {
  const outputs = response.outputs ?? [];
  const textParts: string[] = [];
  for (const out of outputs) {
    if (out.type === "text" && typeof out.text === "string" && out.text.trim()) {
      textParts.push(out.text);
    }
  }
  if (textParts.length === 0) {
    throw new Error("Gemini Carbon interaction returned no text output blocks.");
  }
  return textParts.join("\n").trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CarbonStudioDirector implements StudioDirector {
  public readonly modelId: DirectorModelId = "gemini-4-carbon";
  private readonly client: CarbonClientLike;
  private readonly apiKey?: string;
  private readonly uploadClips: boolean;
  private readonly maxUploadedClips: number;
  private readonly filePollIntervalMs: number;
  private readonly filePollTimeoutMs: number;
  private lastInteractionId: string | undefined;

  public constructor(options: CarbonDirectorOptions) {
    this.apiKey = options.apiKey;
    if (options.client) {
      this.client = options.client;
    } else {
      if (!options.apiKey) {
        throw new Error('CarbonStudioDirector requires GEMINI_API_KEY when no custom client is provided.');
      }
      this.client = new GoogleGenAI({ apiKey: options.apiKey }) as unknown as CarbonClientLike;
    }
    this.uploadClips = options.uploadClips ?? false;
    this.maxUploadedClips = Math.max(1, options.maxUploadedClips ?? 4);
    this.filePollIntervalMs = Math.max(10, options.filePollIntervalMs ?? 2000);
    this.filePollTimeoutMs = Math.max(1000, options.filePollTimeoutMs ?? 120_000);
  }

  private async uploadAndAwaitActive(clipPath: string): Promise<CarbonUploadedFile> {
    const uploaded = await this.client.files.upload({
      file: clipPath,
      config: { mimeType: "video/mp4" },
    });

    const name = uploaded.name;
    if (!name) {
      return uploaded;
    }

    let current = uploaded;
    const deadline = Date.now() + this.filePollTimeoutMs;
    while (current.state && current.state !== "ACTIVE") {
      if (current.state === "FAILED") {
        throw new Error(`Gemini file processing FAILED for "${path.basename(clipPath)}" (${name}).`);
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for Gemini file "${name}" to reach ACTIVE state.`);
      }
      await sleep(this.filePollIntervalMs);
      current = await this.client.files.get({ name });
    }
    return current;
  }

  private async cleanupUploadedFiles(files: CarbonUploadedFile[]): Promise<void> {
    for (const file of files) {
      if (!file.name) continue;
      try {
        await this.client.files.delete({ name: file.name });
      } catch {
        // Best-effort cleanup; never hide the primary result or error.
      }
    }
  }

  private buildFilmstripInputs(preps: ClipMediaPrep[]): Array<Record<string, unknown>> {
    const blocks: Array<Record<string, unknown>> = [];
    for (const prep of preps) {
      if (!prep.filmstripPath || !fs.existsSync(prep.filmstripPath)) {
        continue;
      }
      const data = fs.readFileSync(prep.filmstripPath).toString("base64");
      blocks.push({
        type: "text",
        text: `Clip ${prep.clipId} 5-frame filmstrip (start | action_start | mid | peak | action_end) — ${prep.rmsEnvelopeSummary}`,
      });
      blocks.push({
        type: "image",
        data,
        mime_type: guessImageMimeType(prep.filmstripPath),
      });
    }
    return blocks;
  }

  public async planEdit(input: DirectorPlanInput): Promise<EditBlueprint> {
    const uploadedFiles: CarbonUploadedFile[] = [];
    try {
      const topClips = selectVarietyBalancedClips(
        input.manifest.clips,
        Math.max(1, input.maxClips),
      );
      const topClipIds = new Set(topClips.map((c) => c.clip_id));
      const relevantPreps = input.clipPreps.filter((p) => topClipIds.has(p.clipId));

      const contentBlocks: Array<Record<string, unknown>> = [
        {
          type: "text",
          text: buildPlanEditPrompt(input, this.modelId),
        },
        ...this.buildFilmstripInputs(relevantPreps),
      ];

      if (this.uploadClips) {
        const videoCandidates = topClips.slice(0, this.maxUploadedClips);
        for (const clip of videoCandidates) {
          const clipPath = input.resolvedClipPaths[clip.clip_id];
          if (!clipPath || !fs.existsSync(clipPath)) continue;
          const fileObj = await this.uploadAndAwaitActive(clipPath);
          uploadedFiles.push(fileObj);
          if (fileObj.uri) {
            contentBlocks.push({
              type: "text",
              text: `Full video clip for ${clip.clip_id} (${clip.headline}):`,
            });
            contentBlocks.push({
              type: "video",
              uri: fileObj.uri,
              mime_type: "video/mp4",
            });
          }
        }
      }

      // IMPORTANT: gemini-4-carbon max thinking_level is "high" (never pass "xhigh").
      const response = await this.client.interactions.create({
        model: CARBON_API_MODEL,
        system_instruction: buildDirectorSystemPrompt(this.modelId),
        input: contentBlocks,
        generation_config: {
          thinking_level: "high",
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: EDIT_BLUEPRINT_JSON_SCHEMA,
        },
      });

      this.lastInteractionId = response.id;
      const text = extractInteractionText(response);
      const parsedJson = extractJsonObject(text);
      return sanitizeAndValidateBlueprint(parsedJson, input, this.modelId);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`CarbonStudioDirector.planEdit failed: ${msg}`);
    } finally {
      await this.cleanupUploadedFiles(uploadedFiles);
    }
  }

  public async diagnoseAndPatch(input: DiagnoseAndPatchInput): Promise<BlueprintPatch> {
    try {
      const contentBlocks: Array<Record<string, unknown>> = [
        {
          type: "text",
          text: buildDiagnoseAndPatchPrompt(input),
        },
      ];

      for (const imgPath of input.snapshotImagePaths) {
        if (!imgPath || !fs.existsSync(imgPath)) continue;
        const data = fs.readFileSync(imgPath).toString("base64");
        contentBlocks.push({
          type: "text",
          text: `Rendered QA snapshot (${input.format}, iter ${input.iteration}): ${path.basename(imgPath)}`,
        });
        contentBlocks.push({
          type: "image",
          data,
          mime_type: guessImageMimeType(imgPath),
        });
      }

      const params: Record<string, unknown> = {
        model: CARBON_API_MODEL,
        system_instruction: buildDirectorSystemPrompt(this.modelId),
        input: contentBlocks,
        generation_config: {
          thinking_level: "high",
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: BLUEPRINT_PATCH_JSON_SCHEMA,
        },
      };

      if (this.lastInteractionId) {
        params.previous_interaction_id = this.lastInteractionId;
      }

      const response = await this.client.interactions.create(params);
      if (response.id) {
        this.lastInteractionId = response.id;
      }

      const text = extractInteractionText(response);
      const parsedJson = extractJsonObject(text);
      return validateBlueprintPatch(parsedJson, input.blueprint);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`CarbonStudioDirector.diagnoseAndPatch failed: ${msg}`);
    }
  }

  public async suggestEdit(system: string, prompt: string, schema: Record<string, unknown>): Promise<unknown> {
    const response = await this.client.interactions.create({
      model: CARBON_API_MODEL, system_instruction: system, input: [{ type: "text", text: prompt }],
      response_format: { type: "text", mime_type: "application/json", schema },
    });
    return extractJsonObject(extractInteractionText(response));
  }

  public async generatePublishCopy(input: GeneratePublishCopyInput): Promise<PublishCopy> {
    try {
      const response = await this.client.interactions.create({
        model: CARBON_API_MODEL,
        system_instruction: buildDirectorSystemPrompt(this.modelId),
        input: [
          {
            type: "text",
            text: buildPublishCopyPrompt(input),
          },
        ],
        generation_config: {
          thinking_level: "high",
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: PUBLISH_COPY_JSON_SCHEMA,
        },
      });

      const text = extractInteractionText(response);
      const parsedJson = extractJsonObject(text);
      return validatePublishCopy(parsedJson);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`CarbonStudioDirector.generatePublishCopy failed: ${msg}`);
    }
  }

  public async evaluateSnapshots(
    input: EvaluateSnapshotsDirectorInput,
  ): Promise<CriticEvaluation> {
    try {
      const contentBlocks: Array<Record<string, unknown>> = [
        {
          type: "text",
          text: buildCriticEvaluationPrompt(input),
        },
      ];

      for (const imgPath of selectCriticSnapshotImagePaths(input.snapshot)) {
        if (!imgPath || !fs.existsSync(imgPath)) continue;
        const data = fs.readFileSync(imgPath).toString("base64");
        contentBlocks.push({
          type: "text",
          text: `Rendered snapshot (${input.format}): ${path.basename(imgPath)}`,
        });
        contentBlocks.push({
          type: "image",
          data,
          mime_type: guessImageMimeType(imgPath),
        });
      }

      // Stateless evaluation turn (does not overwrite lastInteractionId used by diagnoseAndPatch).
      const response = await this.client.interactions.create({
        model: CARBON_API_MODEL,
        system_instruction: buildDirectorSystemPrompt(this.modelId),
        input: contentBlocks,
        generation_config: {
          thinking_level: "high",
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: CRITIC_EVALUATION_JSON_SCHEMA,
        },
      });

      const text = extractInteractionText(response);
      const parsedJson = extractJsonObject(text);
      return validateDirectorCriticEvaluation(parsedJson, input);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`CarbonStudioDirector.evaluateSnapshots failed: ${msg}`);
    }
  }
}
