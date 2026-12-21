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
  source_verified_complete: z.literal(true),
});

// AIVIS stores timestamps to milliseconds. A failed attempt can be superseded
// by several passing windows, but every source second still needs evidence.
const SourceCertificate = z.object({
  file_id: z.string().min(1),
  duration_sec: z.number().positive(),
  verified_complete: z.literal(true),
  covered_ratio: z.number().min(0).max(1),
  max_internal_gap_sec: z.number().min(0).max(0.001),
  window_audits: z.array(z.object({
    window_start_sec: z.number().nonnegative(),
    window_end_sec: z.number().positive(),
    gate_a_passed: z.boolean(),
    gate_b_passed: z.boolean(),
    overall_passed: z.boolean(),
    canary_results: z.array(z.object({
      passed: z.boolean(),
      timestamp_sec: z.number().nonnegative(),
      match_probability: z.number().min(0).max(1),
    }).passthrough()),
  }).passthrough()).min(1),
}).passthrough().refine((cert) => {
  if ((1 - cert.covered_ratio) * cert.duration_sec > 0.001) return false;
  let end = 0;
  for (const audit of [...cert.window_audits].sort((a, b) => a.window_start_sec - b.window_start_sec)) {
    if (!audit.overall_passed || !audit.gate_a_passed || !audit.gate_b_passed) continue;
    const samples = audit.canary_results;
    if (audit.window_start_sec >= audit.window_end_sec || audit.window_end_sec > cert.duration_sec + 0.001 ||
        !samples.length || samples.some((s) => s.timestamp_sec < audit.window_start_sec - 0.001 ||
          s.timestamp_sec > audit.window_end_sec + 0.001 ||
          s.match_probability < 0.5 || (s.passed && s.match_probability < 0.75)) ||
        samples.filter((s) => !s.passed).length > (samples.length > 2 ? 1 : 0)) return false;
    if (audit.window_start_sec > end + 0.001) return false;
    end = Math.max(end, audit.window_end_sec);
  }
  return end > 0 && end >= cert.duration_sec - 0.001;
}, "Incomplete Stage 1 watch coverage. Reindex this recording.");

export const ReviewAuditSchema = z.object({
  run_id: z.string().min(1),
  total_source_videos: z.number().int().positive(),
  all_videos_verified_100_percent: z.literal(true),
  certificates: z.array(SourceCertificate).min(1),
}).refine((audit) => audit.certificates.length === audit.total_source_videos &&
  new Set(audit.certificates.map((c) => c.file_id)).size === audit.total_source_videos,
  "Stage 1 needs a distinct watch certificate for every recording.");

export const ReviewIndexSchema = z.object({
  asset: z.object({ file_id: z.string().min(1) }),
  probe: z.object({ duration_sec: z.number().positive() }),
  certificate: SourceCertificate,
  beats: z.array(z.object({
    start_sec: z.number().nonnegative(),
    end_sec: z.number().positive(),
    summary: z.string().trim().min(1),
  })).min(1),
}).refine(({ asset, probe, certificate, beats }) => {
  if (asset.file_id !== certificate.file_id ||
      Math.abs(certificate.duration_sec - probe.duration_sec) > 0.001) return false;
  let end = 0;
  for (const beat of beats) {
    if (beat.end_sec <= beat.start_sec || Math.abs(beat.start_sec - end) > 0.001) return false;
    end = beat.end_sec;
  }
  return Math.abs(end - probe.duration_sec) <= 0.001;
}, "Incomplete Stage 1 observation timeline.");

export const ReviewRankingSchema = z.object({
  run_id: z.string().min(1),
  backend: z.enum(["api", "antigravity"]),
  scoring_model: z.string().min(1),
  moments: z.array(z.object({
    rank: z.number().int().positive(),
    source_file_id: z.string().min(1),
    analysis: z.object({
      action_start_sec: z.number().nonnegative(),
      peak_sec: z.number().nonnegative(),
      action_end_sec: z.number().positive(),
      reject_clip: z.literal(false),
    }),
    scores: CalibratedClipScoresSchema,
  })),
});

export const Stage1ManifestSchema: z.ZodType<Stage1Manifest> = z.object({
  schema_version: z.string().min(1),
  run_id: z.string().min(1),
  created_at_utc: z.string().min(1),
  drive_root_folder_id: z.string(),
  scenario_prompt: z.string(),
  deep_scan_used: z.boolean(),
  total_source_videos: z.number().int().positive(),
  all_videos_verified_100_percent: z.literal(true),
  source_certificates: z.array(SourceCertificate).min(1),
  clips: z.array(CatalogClipSchema).min(1),
}).refine((manifest) => {
  const durations = new Map(manifest.source_certificates.map((c) => [c.file_id, c.duration_sec]));
  return durations.size === manifest.total_source_videos &&
    durations.size === manifest.source_certificates.length &&
    manifest.clips.every((clip) => {
      const duration = durations.get(clip.source_file_id);
      return duration !== undefined && clip.source_cut_start_sec <= clip.source_action_start_sec &&
        clip.source_action_start_sec <= clip.source_peak_sec && clip.source_peak_sec <= clip.source_action_end_sec &&
        clip.source_action_end_sec <= clip.source_cut_end_sec && clip.source_cut_end_sec <= duration + 0.001;
    });
}, "Stage 1 needs a distinct verified certificate for every recording and clip source.");
