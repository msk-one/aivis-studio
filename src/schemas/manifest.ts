import { z } from "zod";
import type {
  AudioStemExport,
  CalibratedClipScores,
  CatalogClip,
  FocalRegion9x16,
  Stage1Manifest,
  TranscriptSegment,
} from "../types/core.js";

export const FocalRegion9x16Schema: z.ZodType<FocalRegion9x16> = z.object({
  center_x_norm: z.number().min(0).max(1),
  center_y_norm: z.number().min(0).max(1),
  recommended_crop_width_norm: z.number().positive().max(1),
  has_facecam: z.boolean(),
  facecam_box_norm: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable(),
  critical_hud_notes: z.string(),
  reframing_advice: z.string(),
});

export const TranscriptSegmentSchema: z.ZodType<TranscriptSegment> = z.object({
  start_in_clip_sec: z.number().min(0),
  end_in_clip_sec: z.number().min(0),
  speaker_or_source: z.string(),
  text: z.string(),
  tone_or_emotion: z.string(),
});

export const AudioStemExportSchema: z.ZodType<AudioStemExport> = z.object({
  track_order: z.number().int().min(0),
  inferred_role: z.string(),
  codec: z.string(),
  channels: z.number().int().min(0),
  stem_relpath: z.string().nullable(),
});

export const CalibratedClipScoresSchema: z.ZodType<CalibratedClipScores> = z.object({
  composite_score: z.number().min(0).max(100),
  scenario_relevance: z.number().min(0).max(100),
  virality_potential: z.number().min(0).max(100),
  hook_strength_first_2s: z.number().min(0).max(100),
  visual_clarity: z.number().min(0).max(100),
  audio_reaction_energy: z.number().min(0).max(100),
  mean_confidence: z.number().min(0).max(1),
});

export const CatalogClipSchema: z.ZodType<CatalogClip> = z.object({
  clip_id: z.string().min(1),
  rank: z.number().int().min(1),
  source_file_id: z.string(),
  source_filename: z.string().min(1),
  source_subfolder: z.string(),
  source_relative_path: z.string(),
  detected_game_title: z.string(),
  clip_relpath: z.string().min(1),
  source_cut_start_sec: z.number().min(0),
  source_action_start_sec: z.number().min(0),
  source_peak_sec: z.number().min(0),
  source_action_end_sec: z.number().min(0),
  source_cut_end_sec: z.number().min(0),
  clip_duration_sec: z.number().positive(),
  handle_pre_sec: z.number().min(0),
  handle_post_sec: z.number().min(0),
  in_clip_action_start_sec: z.number().min(0),
  in_clip_peak_sec: z.number().min(0),
  in_clip_action_end_sec: z.number().min(0),
  headline: z.string(),
  visual_description: z.string(),
  scenario_fit_rationale: z.string(),
  editorial_hook_tags: z.array(z.string()),
  pacing_curve: z.string(),
  transcript: z.array(TranscriptSegmentSchema),
  notable_sound_cues: z.array(z.string()),
  continuity_tags: z.record(z.string(), z.string()),
  focal_region_9x16: FocalRegion9x16Schema,
  audio_tracks: z.array(AudioStemExportSchema),
  scores: CalibratedClipScoresSchema,
  source_verified_complete: z.boolean(),
});

export const Stage1ManifestSchema: z.ZodType<Stage1Manifest> = z.object({
  schema_version: z.string().min(1),
  run_id: z.string().min(1),
  created_at_utc: z.string().min(1),
  drive_root_folder_id: z.string(),
  scenario_prompt: z.string(),
  deep_scan_used: z.boolean(),
  total_source_videos: z.number().int().min(0),
  all_videos_verified_100_percent: z.boolean(),
  source_certificates: z.array(z.unknown()).optional(),
  clips: z.array(CatalogClipSchema).min(1),
});
