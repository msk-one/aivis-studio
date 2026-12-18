import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import OpenAI from "openai";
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

export const ASTRA_API_MODEL = "gpt-6.3-astra" as const;
const execFileAsync = promisify(execFile);
const ASTRA_PROXY_SIZE_THRESHOLD_BYTES = 15 * 1024 * 1024;

/**
 * For large CQ-18 master clips (> 15 MB), transcodes a fast lightweight 480p@15fps analysis proxy
 * before uploading to OpenAI Files API so video_read stays fast while HyperFrames still renders
 * from the untouched full-resolution Stage 1 masters.
 */
async function prepareAstraUploadVideoPath(
  clipPath: string,
  clipId: string,
  workDir: string,
): Promise<string> {
  try {
    const stat = fs.statSync(clipPath);
    if (stat.size <= ASTRA_PROXY_SIZE_THRESHOLD_BYTES) {
      return clipPath;
    }

    const prepDir = path.join(workDir, "media_prep");
    fs.mkdirSync(prepDir, { recursive: true });
    const safeId = clipId.replace(/[^a-zA-Z0-9_-]+/g, "_") || "clip";
    const proxyPath = path.join(prepDir, `${safeId}_astra_proxy.mp4`);
    if (fs.existsSync(proxyPath) && fs.statSync(proxyPath).size > 0) {
      return proxyPath;
    }

    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-i",
        clipPath,
        "-vf",
        "scale=-2:480",
        "-r",
        "15",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "30",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        "-movflags",
        "+faststart",
        proxyPath,
      ],
      { timeout: 90_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
    );

    if (fs.existsSync(proxyPath) && fs.statSync(proxyPath).size > 0) {
      return proxyPath;
    }
    return clipPath;
  } catch {
    return clipPath;
  }
}

export interface AstraResponseOutputItem {
  type?: string;
  content?: Array<{ type?: string; text?: string }>;
}

export interface AstraResponseLike {
  id?: string;
  output_text?: string;
  output?: AstraResponseOutputItem[];
}

export interface AstraUploadedFile {
  id: string;
}

export interface AstraClientLike {
  responses: {
    create(params: Record<string, unknown>): Promise<AstraResponseLike>;
  };
  files: {
    create(params: { file: unknown; purpose: string }): Promise<AstraUploadedFile>;
    delete(fileId: string): Promise<unknown>;
  };
}

export interface AstraDirectorOptions {
  apiKey?: string;
  client?: AstraClientLike;
  /** Upload top clip MP4 files via Files API for server-side `video_read`. Default: true. */
  uploadClips?: boolean;
  /** Max clip MP4s to upload per planning pass. Default: 4. */
  maxUploadedClips?: number;
}

function toImageDataUri(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const mime =
    ext === ".jpg" || ext === ".jpeg"
      ? "image/jpeg"
      : ext === ".webp"
        ? "image/webp"
        : "image/png";
  const b64 = fs.readFileSync(filePath).toString("base64");
  return `data:${mime};base64,${b64}`;
}

function extractResponseText(response: AstraResponseLike): string {
  if (typeof response.output_text === "string" && response.output_text.trim()) {
    return response.output_text.trim();
  }
  const parts: string[] = [];
  for (const item of response.output ?? []) {
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const block of item.content) {
        if (block.type === "output_text" && typeof block.text === "string" && block.text.trim()) {
          parts.push(block.text);
        }
      }
    }
  }
  if (parts.length === 0) {
    throw new Error("OpenAI Astra response contained no output_text.");
  }
  return parts.join("\n").trim();
}

export class AstraStudioDirector implements StudioDirector {
  public readonly modelId: DirectorModelId = "astra-6.3";
  private readonly client: AstraClientLike;
  private readonly apiKey?: string;
  private readonly uploadClips: boolean;
  private readonly maxUploadedClips: number;
  private lastResponseId: string | undefined;

  public constructor(options: AstraDirectorOptions) {
    this.apiKey = options.apiKey;
    if (options.client) {
      this.client = options.client;
    } else {
      if (!options.apiKey) {
        throw new Error('AstraStudioDirector requires OPENAI_API_KEY when no custom client is provided.');
      }
      this.client = new OpenAI({ apiKey: options.apiKey }) as unknown as AstraClientLike;
    }
    this.uploadClips = options.uploadClips ?? true;
    this.maxUploadedClips = Math.max(1, options.maxUploadedClips ?? 4);
  }

  private async cleanupUploadedFiles(fileIds: string[]): Promise<void> {
    for (const fileId of fileIds) {
      try {
        await this.client.files.delete(fileId);
      } catch {
        // Best-effort cleanup
      }
    }
  }

  private buildFilmstripBlocks(preps: ClipMediaPrep[]): Array<Record<string, unknown>> {
    const blocks: Array<Record<string, unknown>> = [];
    for (const prep of preps) {
      if (!prep.filmstripPath || !fs.existsSync(prep.filmstripPath)) continue;
      blocks.push({
        type: "input_text",
        text: `Clip ${prep.clipId} 5-frame filmstrip (${prep.rmsEnvelopeSummary}):`,
      });
      blocks.push({
        type: "input_image",
        image_url: toImageDataUri(prep.filmstripPath),
        detail: "high",
      });
    }
    return blocks;
  }

  public async planEdit(input: DirectorPlanInput): Promise<EditBlueprint> {
    const uploadedFileIds: string[] = [];
    try {
      const topClips = selectVarietyBalancedClips(
        input.manifest.clips,
        Math.max(1, input.maxClips),
      );
      const topClipIds = new Set(topClips.map((c) => c.clip_id));
      const relevantPreps = input.clipPreps.filter((p) => topClipIds.has(p.clipId));

      const userContent: Array<Record<string, unknown>> = [
        {
          type: "input_text",
          text: buildPlanEditPrompt(input, this.modelId),
        },
        ...this.buildFilmstripBlocks(relevantPreps),
      ];

      if (this.uploadClips) {
        const videoCandidates = topClips
          .slice(0, this.maxUploadedClips)
          .filter((clip) => {
            const clipPath = input.resolvedClipPaths[clip.clip_id];
            return Boolean(clipPath && fs.existsSync(clipPath));
          });

        const uploadedEntries = await Promise.all(
          videoCandidates.map(async (clip) => {
            const clipPath = input.resolvedClipPaths[clip.clip_id]!;
            const uploadPath = await prepareAstraUploadVideoPath(
              clipPath,
              clip.clip_id,
              input.workDir,
            );
            const fileStream = fs.createReadStream(uploadPath);
            fileStream.on("error", () => {
              // Prevent unhandled 'error' events if the stream is destroyed early.
            });
            try {
              const uploaded = await this.client.files.create({
                file: fileStream,
                purpose: "user_data",
              });
              uploadedFileIds.push(uploaded.id);
              return { clip, fileId: uploaded.id };
            } finally {
              if (!fileStream.destroyed) {
                fileStream.destroy();
              }
            }
          }),
        );

        for (const { clip, fileId } of uploadedEntries) {
          userContent.push({
            type: "input_text",
            text: `Uploaded video for ${clip.clip_id} (${clip.headline}):`,
          });
          // OpenAI SDK ResponseHostedVideoReference paired with server video_read tool
          userContent.push({
            type: "input_video_reference",
            execution: "server",
            file_id: fileId,
          });
        }
      }

      const response = await this.client.responses.create({
        model: ASTRA_API_MODEL,
        instructions: buildDirectorSystemPrompt(this.modelId),
        tools: [{ type: "video_read", execution: "server" }],
        reasoning: { effort: "medium" },
        input: [
          {
            role: "user",
            type: "message",
            content: userContent,
          },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "edit_blueprint",
            strict: false,
            schema: EDIT_BLUEPRINT_JSON_SCHEMA,
          },
        },
      });

      this.lastResponseId = response.id;
      const text = extractResponseText(response);
      const parsedJson = extractJsonObject(text);
      return sanitizeAndValidateBlueprint(parsedJson, input, this.modelId);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`AstraStudioDirector.planEdit failed: ${msg}`);
    } finally {
      await this.cleanupUploadedFiles(uploadedFileIds);
    }
  }

  public async diagnoseAndPatch(input: DiagnoseAndPatchInput): Promise<BlueprintPatch> {
    try {
      const userContent: Array<Record<string, unknown>> = [
        {
          type: "input_text",
          text: buildDiagnoseAndPatchPrompt(input),
        },
      ];

      for (const imgPath of input.snapshotImagePaths) {
        if (!imgPath || !fs.existsSync(imgPath)) continue;
        userContent.push({
          type: "input_text",
          text: `Rendered QA snapshot (${input.format}, iter ${input.iteration}): ${path.basename(imgPath)}`,
        });
        userContent.push({
          type: "input_image",
          image_url: toImageDataUri(imgPath),
          detail: "high",
        });
      }

      const params: Record<string, unknown> = {
        model: ASTRA_API_MODEL,
        instructions: buildDirectorSystemPrompt(this.modelId),
        reasoning: { effort: "medium" },
        input: [
          {
            role: "user",
            type: "message",
            content: userContent,
          },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "blueprint_patch",
            strict: false,
            schema: BLUEPRINT_PATCH_JSON_SCHEMA,
          },
        },
      };

      if (this.lastResponseId) {
        params.previous_response_id = this.lastResponseId;
      }

      const response = await this.client.responses.create(params);
      if (response.id) {
        this.lastResponseId = response.id;
      }

      const text = extractResponseText(response);
      const parsedJson = extractJsonObject(text);
      return validateBlueprintPatch(parsedJson, input.blueprint);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`AstraStudioDirector.diagnoseAndPatch failed: ${msg}`);
    }
  }

  public async suggestEdit(system: string, prompt: string, schema: Record<string, unknown>): Promise<unknown> {
    const response = await this.client.responses.create({
      model: ASTRA_API_MODEL, instructions: system, input: prompt,
      text: { format: { type: "json_schema", name: "editor", strict: true, schema } },
    });
    return extractJsonObject(extractResponseText(response));
  }

  public async generatePublishCopy(input: GeneratePublishCopyInput): Promise<PublishCopy> {
    try {
      const response = await this.client.responses.create({
        model: ASTRA_API_MODEL,
        instructions: buildDirectorSystemPrompt(this.modelId),
        reasoning: { effort: "low" },
        input: [
          {
            role: "user",
            type: "message",
            content: [
              {
                type: "input_text",
                text: buildPublishCopyPrompt(input),
              },
            ],
          },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "publish_copy",
            strict: false,
            schema: PUBLISH_COPY_JSON_SCHEMA,
          },
        },
      });

      const text = extractResponseText(response);
      const parsedJson = extractJsonObject(text);
      return validatePublishCopy(parsedJson);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`AstraStudioDirector.generatePublishCopy failed: ${msg}`);
    }
  }

  public async evaluateSnapshots(
    input: EvaluateSnapshotsDirectorInput,
  ): Promise<CriticEvaluation> {
    try {
      const userContent: Array<Record<string, unknown>> = [
        {
          type: "input_text",
          text: buildCriticEvaluationPrompt(input),
        },
      ];

      for (const imgPath of selectCriticSnapshotImagePaths(input.snapshot)) {
        if (!imgPath || !fs.existsSync(imgPath)) continue;
        userContent.push({
          type: "input_text",
          text: `Rendered snapshot (${input.format}): ${path.basename(imgPath)}`,
        });
        userContent.push({
          type: "input_image",
          image_url: toImageDataUri(imgPath),
          detail: "high",
        });
      }

      // Stateless evaluation turn (does not overwrite lastResponseId used by diagnoseAndPatch).
      const response = await this.client.responses.create({
        model: ASTRA_API_MODEL,
        instructions: buildDirectorSystemPrompt(this.modelId),
        reasoning: { effort: "low" },
        input: [
          {
            role: "user",
            type: "message",
            content: userContent,
          },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "critic_evaluation",
            strict: false,
            schema: CRITIC_EVALUATION_JSON_SCHEMA,
          },
        },
      });

      const text = extractResponseText(response);
      const parsedJson = extractJsonObject(text);
      return validateDirectorCriticEvaluation(parsedJson, input);
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.apiKey ? [this.apiKey] : undefined,
      );
      throw new Error(`AstraStudioDirector.evaluateSnapshots failed: ${msg}`);
    }
  }
}
