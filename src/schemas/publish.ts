import { z } from "zod";
import type { PublishArtifacts, PublishCopy } from "../types/core.js";
import { QaCertificateSchema } from "./critic.js";

export const PublishChapterSchema = z.object({
  timestampSec: z.number().min(0),
  label: z.string().min(1).max(100),
});

export const PublishCopySchema: z.ZodType<PublishCopy> = z.object({
  youtubeTitle: z.string().min(1).max(100),
  shortsTitle: z.string().min(1).max(100),
  tiktokCaption: z.string().min(1).max(300),
  description: z.string().min(1).max(5000),
  hashtags: z.array(z.string().min(1).max(60)).min(1).max(20),
  chapters: z.array(PublishChapterSchema),
  thumbnailHeadline: z.string().min(1).max(60),
});

export const PublishArtifactsSchema: z.ZodType<PublishArtifacts> = z.object({
  publishDir: z.string().min(1),
  final9x16Path: z.string().min(1),
  final16x9Path: z.string().min(1),
  thumb9x16Path: z.string().min(1),
  thumb16x9Path: z.string().min(1),
  subtitlesSrtPath: z.string().min(1).optional(),
  subtitles16x9SrtPath: z.string().min(1).optional(),
  subtitles9x16SrtPath: z.string().min(1).optional(),
  subtitlesVttPath: z.string().min(1).optional(),
  publishMarkdownPath: z.string().min(1),
  publishMetadataPath: z.string().min(1),
  qaCertificatePath: z.string().min(1),
  copy: PublishCopySchema,
  qaCertificate: QaCertificateSchema,
});
