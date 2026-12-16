import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import type { HyperFramesRunner } from "../hyperframes/index.js";
import type {
  DualCompiledProjects,
  EditBlueprint,
  GraphicBadgeRequest,
  PublishCopy,
  SolvedTimelineScene,
  StudioConfig,
} from "../types/core.js";
import { extractClipKeyframePng } from "./music.js";
import { runFfmpeg, sanitizeFilename } from "./voice.js";

export const IMAGE_MODEL = "gemini-nano-banana-3" as const;
export const IMAGE_API_VERSION = "v1beta" as const;
export const IMAGE_TIMEOUT_MS = 300_000;

export interface ImageInteractionResponseLike {
  id?: string;
  output_image?: {
    data?: string;
    mime_type?: string;
  } | null;
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      data?: string;
      mime_type?: string;
    }>;
  }>;
}

export interface GraphicsClientLike {
  interactions: {
    create(params: Record<string, unknown>): Promise<ImageInteractionResponseLike>;
  };
}

export interface GenerateGraphicBadgeInput {
  badge: GraphicBadgeRequest;
  outputDir: string;
  accentHex?: string;
  apiKey?: string;
  client?: GraphicsClientLike;
}

export interface SynthesizeGraphicBadgesInput {
  badges: GraphicBadgeRequest[];
  outputDir: string;
  config: StudioConfig;
  accentHex?: string;
  client?: GraphicsClientLike;
}

export interface GenerateThumbnailsInput {
  blueprint: EditBlueprint;
  solvedScenes: SolvedTimelineScene[];
  copy: PublishCopy;
  outputDir: string;
  config: StudioConfig;
  compiledProjects?: DualCompiledProjects;
  renderedVideos?: {
    final9x16Path?: string;
    final16x9Path?: string;
  };
  runner?: HyperFramesRunner;
  client?: GraphicsClientLike;
}

/**
 * Create a v1beta GoogleGenAI client with 300s timeout for Nano Banana 3 (`gemini-nano-banana-3`).
 */
export function createGraphicsClient(apiKey?: string): GoogleGenAI {
  const resolvedKey = apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  return new GoogleGenAI({
    apiKey: resolvedKey,
    httpOptions: {
      apiVersion: IMAGE_API_VERSION,
      timeout: IMAGE_TIMEOUT_MS,
    },
  });
}

/** Extract generated image bytes from `output_image` or trailing `model_output` steps. */
export function extractImageFromInteraction(
  interaction: ImageInteractionResponseLike | null | undefined,
): { data: Buffer; mimeType: string } | null {
  if (!interaction) return null;

  if (interaction.output_image?.data) {
    return {
      data: Buffer.from(interaction.output_image.data, "base64"),
      mimeType: interaction.output_image.mime_type ?? "image/png",
    };
  }

  const steps = interaction.steps ?? [];
  for (let s = steps.length - 1; s >= 0; s--) {
    const step = steps[s];
    if (!step || step.type !== "model_output") continue;
    const content = step.content ?? [];
    for (let c = content.length - 1; c >= 0; c--) {
      const part = content[c];
      if (part && part.type === "image" && typeof part.data === "string" && part.data.length > 0) {
        return {
          data: Buffer.from(part.data, "base64"),
          mimeType: typeof part.mime_type === "string" ? part.mime_type : "image/png",
        };
      }
    }
  }

  return null;
}

/**
 * Generate a native-alpha transparent RGBA 2K PNG callout badge using `gemini-nano-banana-3` (`v1beta`).
 * Enforces `thinking_level: "medium"` and strictly omits `max_output_tokens`.
 */
export async function generateGraphicBadge(
  input: GenerateGraphicBadgeInput,
): Promise<{ id: string; assetPath: string }> {
  const { badge, outputDir, accentHex, apiKey } = input;
  mkdirSync(outputDir, { recursive: true });

  const client: GraphicsClientLike =
    input.client ?? (createGraphicsClient(apiKey) as unknown as GraphicsClientLike);

  const prompt = [
    badge.prompt.trim(),
    accentHex ? `Incorporate clean ${accentHex} editorial accent highlights.` : "",
    "Isolated floating gaming broadcast graphic badge with crisp vector-clean edges, zero background fill, no rectangular box backdrop, and no drop shadow clipping.",
  ]
    .filter(Boolean)
    .join(" ");

  const interaction = await client.interactions.create({
    model: IMAGE_MODEL,
    input: prompt,
    response_modalities: ["text", "image"],
    generation_config: {
      thinking_level: "medium",
    },
    response_format: {
      type: "image",
      background: "transparent",
      mime_type: "image/png",
      aspect_ratio: badge.aspectRatio,
      image_size: "2K",
    },
  });

  const extracted = extractImageFromInteraction(interaction);
  if (!extracted || extracted.data.length === 0) {
    throw new Error(`Nano Banana 3 did not return an image for badge "${badge.id}"`);
  }

  const safeId = sanitizeFilename(badge.id, "badge");
  const assetPath = path.join(outputDir, `${safeId}.png`);
  writeFileSync(assetPath, extracted.data);
  return { id: badge.id, assetPath };
}

/** Generate all requested transparent RGBA callout badges; individual failures are skipped gracefully. */
export async function generateGraphicBadges(input: {
  badges: GraphicBadgeRequest[];
  outputDir: string;
  accentHex?: string;
  apiKey?: string;
  client?: GraphicsClientLike;
}): Promise<Record<string, string>> {
  const assetPaths: Record<string, string> = {};
  for (const badge of input.badges) {
    if (!badge.prompt.trim()) continue;
    try {
      const generated = await generateGraphicBadge({
        badge,
        outputDir: input.outputDir,
        accentHex: input.accentHex,
        apiKey: input.apiKey,
        client: input.client,
      });
      assetPaths[generated.id] = generated.assetPath;
    } catch {
      // Non-fatal: missing optional badges do not fail compilation
    }
  }
  return assetPaths;
}

/**
 * Config-gated graphic badge synthesizer:
 * Only calls `gemini-nano-banana-3` when `config.generativeGraphics === true` AND
 * `config.geminiApiKey` is set. Catches all errors (including HTTP 402/403/quota) gracefully
 * so runs continue cleanly with HTML/SVG overlays.
 */
export async function synthesizeGraphicBadges(
  input: SynthesizeGraphicBadgesInput,
): Promise<Record<string, string>> {
  const { badges, outputDir, config, accentHex, client } = input;
  if (!config.generativeGraphics) {
    return {};
  }
  if (!config.geminiApiKey?.trim()) {
    return {};
  }
  if (badges.length === 0) {
    return {};
  }

  return generateGraphicBadges({
    badges,
    outputDir,
    accentHex,
    apiKey: config.geminiApiKey,
    client,
  });
}

/**
 * Render a clean FFmpeg frame-poster fallback thumbnail PNG (`1080x1920` for 9:16 or
 * `1920x1080` for 16:9) from a reference keyframe (or solid themed canvas if unavailable).
 */
export async function renderFallbackThumbnailPoster(input: {
  referenceFramePath: string | null;
  outputPngPath: string;
  aspectRatio: "9:16" | "16:9";
  focalCenterXNorm?: number;
  groundHex?: string;
}): Promise<string> {
  const {
    referenceFramePath,
    outputPngPath,
    aspectRatio,
    focalCenterXNorm = 0.5,
    groundHex = "#0B0F17",
  } = input;

  mkdirSync(path.dirname(outputPngPath), { recursive: true });
  const targetW = aspectRatio === "9:16" ? 1080 : 1920;
  const targetH = aspectRatio === "9:16" ? 1920 : 1080;

  if (referenceFramePath && existsSync(referenceFramePath)) {
    const clampedX = Math.max(0.1, Math.min(0.9, focalCenterXNorm));
    // Scale to cover target dimensions, then crop around focalCenterXNorm and boost showcase punch
    const vf =
      aspectRatio === "9:16"
        ? `scale=-2:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}:x='max(0,min(iw-${targetW},iw*${clampedX.toFixed(3)}-${targetW}/2))':y='(ih-${targetH})/2',eq=contrast=1.08:saturation=1.18,vignette=angle=PI/5`
        : `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}:x='(iw-${targetW})/2':y='(ih-${targetH})/2',eq=contrast=1.08:saturation=1.18,vignette=angle=PI/5`;

    await runFfmpeg(
      ["-y", "-i", referenceFramePath, "-vf", vf, "-frames:v", "1", outputPngPath],
      30_000,
    );
    return outputPngPath;
  }

  // Ultimate fallback if no clip frame could be extracted: clean solid themed PNG
  const color = groundHex.startsWith("#") ? `0x${groundHex.slice(1)}` : "0x0B0F17";
  await runFfmpeg(
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=${targetW}x${targetH}:d=1`,
      "-frames:v",
      "1",
      outputPngPath,
    ],
    20_000,
  );
  return outputPngPath;
}

/**
 * Extract the styled hook-frame PNG (`t = 0.6s`) directly from an already-rendered MP4
 * via FFmpeg (~0.2s, zero Chrome launch) and normalize to exact `1080x1920` or `1920x1080` PNG.
 */
async function extractRenderedVideoThumbnail(input: {
  videoPath: string;
  totalDurationSec: number;
  aspectRatio: "9:16" | "16:9";
  outputPngPath: string;
}): Promise<string | null> {
  const { videoPath, totalDurationSec, aspectRatio, outputPngPath } = input;
  if (!videoPath || !existsSync(videoPath)) {
    return null;
  }

  const targetW = aspectRatio === "9:16" ? 1080 : 1920;
  const targetH = aspectRatio === "9:16" ? 1920 : 1080;
  const hookTimeSec =
    totalDurationSec > 0.7 ? 0.6 : Math.max(0, Math.min(0.6, totalDurationSec * 0.5));

  try {
    mkdirSync(path.dirname(outputPngPath), { recursive: true });
    await runFfmpeg(
      [
        "-y",
        "-ss",
        hookTimeSec.toFixed(3),
        "-i",
        videoPath,
        "-frames:v",
        "1",
        "-vf",
        `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}`,
        outputPngPath,
      ],
      30_000,
    );
    return existsSync(outputPngPath) ? outputPngPath : null;
  } catch {
    return null;
  }
}

/**
 * Capture a real styled hook-frame PNG (`t = 0.6s`) directly from a compiled HyperFrames
 * composition via `runner.snapshot(...)` and normalize to exact `1080x1920` or `1920x1080` PNG.
 */
async function captureHyperFramesThumbnail(input: {
  projectDir: string;
  totalDurationSec: number;
  aspectRatio: "9:16" | "16:9";
  outputPngPath: string;
  runner: HyperFramesRunner;
}): Promise<string | null> {
  const { projectDir, totalDurationSec, aspectRatio, outputPngPath, runner } = input;
  const targetW = aspectRatio === "9:16" ? 1080 : 1920;
  const targetH = aspectRatio === "9:16" ? 1920 : 1080;
  const hookTimeSec =
    totalDurationSec > 0.7 ? 0.6 : Math.max(0, Math.min(0.6, totalDurationSec * 0.5));

  const snapDir = path.join(
    path.dirname(outputPngPath),
    `_hf_thumb_${aspectRatio === "9:16" ? "9x16" : "16x9"}`,
  );

  try {
    const snap = await runner.snapshot(projectDir, {
      timestampsSec: [hookTimeSec],
      outputDir: snapDir,
    });
    const capturedPath = snap.framePaths[0];
    if (!capturedPath || !existsSync(capturedPath)) {
      return null;
    }

    mkdirSync(path.dirname(outputPngPath), { recursive: true });
    await runFfmpeg(
      [
        "-y",
        "-i",
        capturedPath,
        "-vf",
        `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}`,
        "-frames:v",
        "1",
        outputPngPath,
      ],
      30_000,
    );
    return existsSync(outputPngPath) ? outputPngPath : null;
  } catch {
    return null;
  } finally {
    try {
      rmSync(snapDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failures on Windows
    }
  }
}

function selectTopPeakScene(solvedScenes: SolvedTimelineScene[]): SolvedTimelineScene | null {
  if (solvedScenes.length === 0) return null;
  let best = solvedScenes[0] ?? null;
  for (const scene of solvedScenes) {
    if (!best) {
      best = scene;
      continue;
    }
    if (scene.clip.scores.composite_score > best.clip.scores.composite_score) {
      best = scene;
    }
  }
  return best;
}

async function generateSingleNanoBananaThumbnail(input: {
  aspectRatio: "9:16" | "16:9";
  outputPngPath: string;
  referenceFramePath: string | null;
  headline: string;
  gameTitle: string;
  accentHex: string;
  client?: GraphicsClientLike;
  apiKey?: string;
}): Promise<string | null> {
  const {
    aspectRatio,
    outputPngPath,
    referenceFramePath,
    headline,
    gameTitle,
    accentHex,
    apiKey,
  } = input;

  try {
    const client: GraphicsClientLike =
      input.client ?? (createGraphicsClient(apiKey) as unknown as GraphicsClientLike);

    const promptText = [
      `Create a bold, high-CTR ${aspectRatio} gaming showcase thumbnail inspired by this exact gameplay frame from ${gameTitle || "the game"}.`,
      `Feature punchy cinematic lighting, sharp focal subject separation, and high-contrast ${accentHex} editorial accents.`,
      headline
        ? `Render ultra-legible bold impact display typography reading "${headline}" in the safe center-upper area without covering the main action focal point.`
        : "Keep composition clean and dramatic with zero cluttered HUD noise.",
      "Crisp 2K broadcast quality, no watermarks, no borders.",
    ].join(" ");

    const inputPayload: string | Array<Record<string, unknown>> =
      referenceFramePath && existsSync(referenceFramePath)
        ? [
            {
              type: "image",
              mime_type: "image/png",
              data: readFileSync(referenceFramePath).toString("base64"),
            },
            {
              type: "text",
              text: promptText,
            },
          ]
        : promptText;

    const interaction = await client.interactions.create({
      model: IMAGE_MODEL,
      input: inputPayload,
      response_modalities: ["text", "image"],
      generation_config: {
        thinking_level: "medium",
      },
      response_format: {
        type: "image",
        background: "opaque",
        mime_type: "image/png",
        aspect_ratio: aspectRatio,
        image_size: "2K",
      },
    });

    const extracted = extractImageFromInteraction(interaction);
    if (extracted && extracted.data.length > 0) {
      mkdirSync(path.dirname(outputPngPath), { recursive: true });
      writeFileSync(outputPngPath, extracted.data);
      return outputPngPath;
    }
  } catch {
    // Gracefully fall through on HTTP 402/403/quota or API errors
  }

  return null;
}

/**
 * Generate dual-format publish thumbnails (`thumb_9x16.png` and `thumb_16x9.png`):
 * - When `config.generativeGraphics && config.geminiApiKey`: attempts `gemini-nano-banana-3`
 *   seeded with the top clip's peak keyframe PNG, falling back cleanly on error.
 * - When `!config.generativeGraphics` (default) and `renderedVideos` exist on disk:
 *   extracts the `t = 0.6s` styled hook-frame PNG directly from each rendered MP4 via FFmpeg
 *   (~0.2s, zero Chrome launch).
 * - Otherwise, when `compiledProjects` + `runner` are provided: captures real `1080x1920` and
 *   `1920x1080` hook-frame PNGs (`t = 0.6s`) directly from the compiled HyperFrames compositions
 *   via `runner.snapshot(...)` (including styled title overlays).
 * - Always falls back to crisp FFmpeg frame posters if snapshot/generative capture isn't available or fails.
 */
export async function generateThumbnails(
  input: GenerateThumbnailsInput,
): Promise<{ thumb9x16Path: string; thumb16x9Path: string }> {
  const {
    blueprint,
    solvedScenes,
    copy,
    outputDir,
    config,
    compiledProjects,
    renderedVideos,
    runner,
    client,
  } = input;
  mkdirSync(outputDir, { recursive: true });

  const out9x16 = path.join(outputDir, "thumb_9x16.png");
  const out16x9 = path.join(outputDir, "thumb_16x9.png");

  const topScene = selectTopPeakScene(solvedScenes);
  let refFramePath: string | null = null;
  let refFrameExtracted = false;

  const ensureRefFrame = async (): Promise<string | null> => {
    if (refFrameExtracted) return refFramePath;
    refFrameExtracted = true;
    if (topScene && existsSync(topScene.clipPath)) {
      const peakTs = Math.max(
        0,
        Math.min(
          Math.max(0, topScene.clip.clip_duration_sec - 0.1),
          topScene.mediaStartSec + topScene.scene.peakOffsetInSceneSec,
        ),
      );
      refFramePath = await extractClipKeyframePng(
        topScene.clipPath,
        peakTs,
        path.join(outputDir, "_peak_reference_frame.png"),
        1920,
      );
    }
    return refFramePath;
  };

  const headline = (copy.thumbnailHeadline || blueprint.title || "").trim();
  const gameTitle = topScene?.clip.detected_game_title ?? "";
  const focalCenterXNorm = topScene?.scene.focalCenterXNorm ?? 0.5;
  const allowGenerative = Boolean(config.generativeGraphics && config.geminiApiKey?.trim());

  const resolveForFormat = async (
    aspectRatio: "9:16" | "16:9",
    outputPngPath: string,
  ): Promise<string> => {
    // 1. Generative Nano Banana 3 (only when explicitly enabled + GEMINI_API_KEY present)
    if (allowGenerative) {
      const ref = await ensureRefFrame();
      const generated = await generateSingleNanoBananaThumbnail({
        aspectRatio,
        outputPngPath,
        referenceFramePath: ref,
        headline,
        gameTitle,
        accentHex: blueprint.theme.accentHex,
        client,
        apiKey: config.geminiApiKey,
      });
      if (generated) return generated;
    }

    // 2. Fast FFmpeg hook-frame extraction directly from rendered MP4 (~0.2s, zero Chrome launch)
    if (!config.generativeGraphics) {
      const renderedPath =
        aspectRatio === "9:16"
          ? renderedVideos?.final9x16Path
          : renderedVideos?.final16x9Path;
      if (renderedPath && existsSync(renderedPath)) {
        const totalDurationSec = compiledProjects
          ? aspectRatio === "9:16"
            ? compiledProjects.vertical.totalDurationSec
            : compiledProjects.landscape.totalDurationSec
          : solvedScenes.length > 0
            ? Math.max(...solvedScenes.map((s) => s.timelineEndSec))
            : blueprint.targetDurationSec;
        const extracted = await extractRenderedVideoThumbnail({
          videoPath: renderedPath,
          totalDurationSec,
          aspectRatio,
          outputPngPath,
        });
        if (extracted) return extracted;
      }
    }

    // 3. Real HyperFrames composition hook-frame snapshot (`t = 0.6s`, styled title overlay included)
    if (compiledProjects && runner) {
      const proj = aspectRatio === "9:16" ? compiledProjects.vertical : compiledProjects.landscape;
      const snapped = await captureHyperFramesThumbnail({
        projectDir: proj.projectDir,
        totalDurationSec: proj.totalDurationSec,
        aspectRatio,
        outputPngPath,
        runner,
      });
      if (snapped) return snapped;
    }

    // 4. FFmpeg frame-poster fallback
    const ref = await ensureRefFrame();
    return renderFallbackThumbnailPoster({
      referenceFramePath: ref,
      outputPngPath,
      aspectRatio,
      focalCenterXNorm,
      groundHex: blueprint.theme.groundHex,
    });
  };

  const thumb9x16Path = await resolveForFormat("9:16", out9x16);
  const thumb16x9Path = await resolveForFormat("16:9", out16x9);

  return { thumb9x16Path, thumb16x9Path };
}
