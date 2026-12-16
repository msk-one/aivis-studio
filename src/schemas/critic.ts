import { z } from "zod";
import type {
  AspectFormat,
  CriticEvaluation,
  CriticRubricScore,
  HyperFramesCheckFinding,
  HyperFramesCheckResult,
  HyperFramesLintFinding,
  HyperFramesLintResult,
  MasteringMetrics,
  PostVerifyReport,
  QaCertificate,
  RepairIterationRecord,
} from "../types/core.js";
import { BlueprintPatchSchema, DirectorModelIdSchema } from "./blueprint.js";

export const AspectFormatSchema: z.ZodType<AspectFormat> = z.enum(["9x16", "16x9"]);

export const CriticRubricScoreSchema: z.ZodType<CriticRubricScore> = z.object({
  hookVisualImpact: z.number().min(0).max(100),
  typographyLegibilityAndContrast: z.number().min(0).max(100),
  safeZoneCompliance: z.number().min(0).max(100),
  focalFramingAccuracy: z.number().min(0).max(100),
  visualAestheticCohesion: z.number().min(0).max(100),
  artifactAndClippingFree: z.number().min(0).max(100),
  compositeScore: z.number().min(0).max(100),
  meanConfidence: z.number().min(0).max(1),
});

export const CriticEvaluationSchema: z.ZodType<CriticEvaluation> = z.object({
  format: AspectFormatSchema,
  passed: z.boolean(),
  scores: CriticRubricScoreSchema,
  failingCriteria: z.array(z.string()),
  notes: z.array(z.string()),
  contactSheetPath: z.string(),
  framePaths: z.array(z.string()),
});

export const HyperFramesLintFindingSchema: z.ZodType<HyperFramesLintFinding> = z.object({
  rule: z.string(),
  severity: z.enum(["error", "warning", "info"]),
  message: z.string(),
  file: z.string().optional(),
  line: z.number().int().optional(),
});

export const HyperFramesLintResultSchema: z.ZodType<HyperFramesLintResult> = z.object({
  passed: z.boolean(),
  errorCount: z.number().int().min(0),
  warningCount: z.number().int().min(0),
  infoCount: z.number().int().min(0),
  findings: z.array(HyperFramesLintFindingSchema),
  rawOutput: z.string(),
});

export const HyperFramesCheckFindingSchema: z.ZodType<HyperFramesCheckFinding> = z.object({
  code: z.string(),
  severity: z.enum(["error", "warning", "info"]),
  message: z.string(),
  timeSec: z.number().min(0).optional(),
});

export const HyperFramesCheckResultSchema: z.ZodType<HyperFramesCheckResult> = z.object({
  passed: z.boolean(),
  errorCount: z.number().int().min(0),
  warningCount: z.number().int().min(0),
  findings: z.array(HyperFramesCheckFindingSchema),
  rawOutput: z.string(),
});

export const RepairIterationRecordSchema: z.ZodType<RepairIterationRecord> = z.object({
  iteration: z.number().int().min(0),
  format: AspectFormatSchema,
  lintErrorCount: z.number().int().min(0),
  checkErrorCount: z.number().int().min(0),
  checkWarningCount: z.number().int().min(0),
  criticCompositeScore: z.number().min(0).max(100),
  passed: z.boolean(),
  patchApplied: BlueprintPatchSchema.nullable(),
});

export const MasteringMetricsSchema: z.ZodType<MasteringMetrics> = z.object({
  inputIntegratedLufs: z.number(),
  outputIntegratedLufs: z.number(),
  outputTruePeakDbtp: z.number(),
  outputLraLu: z.number(),
  videoCodec: z.string(),
  audioCodec: z.string(),
  encoderUsed: z.string(),
});

export const PostVerifyReportSchema: z.ZodType<PostVerifyReport> = z.object({
  format: AspectFormatSchema,
  videoPath: z.string(),
  passed: z.boolean(),
  width: z.number().int().min(0),
  height: z.number().int().min(0),
  fps: z.number().min(0),
  durationSec: z.number().min(0),
  fileSizeBytes: z.number().int().min(0),
  hasVideoStream: z.boolean(),
  hasAudioStream: z.boolean(),
  measuredIntegratedLufs: z.number(),
  measuredTruePeakDbtp: z.number(),
  blackFrameRatio: z.number().min(0).max(1),
  silentDurationRatio: z.number().min(0).max(1),
  issues: z.array(z.string()),
});

const FormatQaBundleSchema = z.object({
  lint: HyperFramesLintResultSchema,
  check: HyperFramesCheckResultSchema,
  critic: CriticEvaluationSchema,
  repairHistory: z.array(RepairIterationRecordSchema),
  mastering: MasteringMetricsSchema,
  postVerify: PostVerifyReportSchema,
});

export const HyperFramesModeSchema = z.enum(["local", "heygen"]);

export const QaCertificateSchema: z.ZodType<QaCertificate> = z.object({
  schemaVersion: z.literal("1.0.0"),
  runId: z.string().min(1),
  createdAtUtc: z.string().min(1),
  directorModel: DirectorModelIdSchema,
  hyperframesMode: HyperFramesModeSchema,
  overallPassed: z.boolean(),
  vertical: FormatQaBundleSchema,
  landscape: FormatQaBundleSchema,
});
