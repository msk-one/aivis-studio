import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import type {
  EditBlueprint,
  HyperFramesMode,
  MasteringMetrics,
  PostVerifyReport,
  PublishArtifacts,
  PublishCopy,
  QaCertificate,
  RepairIterationRecord,
  HyperFramesCheckResult,
  HyperFramesLintResult,
  CriticEvaluation,
} from "../types/core.js";
import type { SubtitleSidecarPaths } from "./subtitles.js";

export interface FormatPublishBundleInput {
  finalVideoPath: string;
  thumbnailPath: string;
  lint: HyperFramesLintResult;
  check: HyperFramesCheckResult;
  critic: CriticEvaluation;
  repairHistory: RepairIterationRecord[];
  mastering: MasteringMetrics;
  postVerify: PostVerifyReport;
}

export interface AssemblePublishBundleInput {
  runId: string;
  runDir: string;
  blueprint: EditBlueprint;
  copy: PublishCopy;
  hyperframesMode?: HyperFramesMode;
  subtitles?: SubtitleSidecarPaths;
  vertical: FormatPublishBundleInput;
  landscape: FormatPublishBundleInput;
}

function formatChapterTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

async function copyIfDistinct(src: string, dst: string): Promise<void> {
  if (!existsSync(src)) {
    throw new Error(`Expected publish asset does not exist: ${src}`);
  }
  const resolvedSrc = path.resolve(src);
  const resolvedDst = path.resolve(dst);
  if (resolvedSrc === resolvedDst) return;
  await copyFile(resolvedSrc, resolvedDst);
}

/**
 * Formats the creator-ready `PUBLISH.md` document containing copy-paste metadata
 * for YouTube, YouTube Shorts, TikTok, and Instagram Reels plus the full QA summary.
 */
export function formatPublishMarkdown(params: {
  runId: string;
  blueprint: EditBlueprint;
  copy: PublishCopy;
  qaCertificate: QaCertificate;
  subtitles?: SubtitleSidecarPaths;
}): string {
  const { runId, blueprint, copy, qaCertificate, subtitles } = params;
  const hashtagsLine = copy.hashtags
    .map((h) => (h.startsWith("#") ? h : `#${h}`))
    .join(" ");

  const chaptersLines =
    copy.chapters.length > 0
      ? copy.chapters
          .map((ch) => `${formatChapterTimestamp(ch.timestampSec)} ${ch.label}`)
          .join("\n")
      : "00:00 Hook & Intro";

  const v = qaCertificate.vertical;
  const l = qaCertificate.landscape;

  const hasSubtitles = Boolean(
    subtitles?.subtitles16x9SrtPath ||
      subtitles?.subtitlesSrtPath ||
      subtitles?.subtitles9x16SrtPath ||
      subtitles?.subtitlesVttPath,
  );
  const subtitleUploadFiles = [
    subtitles?.subtitles16x9SrtPath ? `\`${path.basename(subtitles.subtitles16x9SrtPath)}\`` : null,
    subtitles?.subtitlesSrtPath ? `\`${path.basename(subtitles.subtitlesSrtPath)}\`` : null,
    subtitles?.subtitlesVttPath ? `\`${path.basename(subtitles.subtitlesVttPath)}\`` : null,
  ].filter(Boolean);
  const youtubeSubtitlesNote = hasSubtitles
    ? [
        "",
        "### Closed Captions / Subtitles Sidecars (YouTube & Reddit 16:9)",
        `Landscape \`final_16x9.mp4\` keeps the gameplay frame clean without burned-in subtitles. Upload ${subtitleUploadFiles.join(" / ")} directly as closed-caption sidecars in YouTube Studio or Reddit.`,
      ]
    : [
        "",
        "### Closed Captions / Subtitles Sidecars (YouTube & Reddit 16:9)",
        "Landscape `final_16x9.mp4` keeps the frame clean; attach `subtitles_16x9.srt` / `subtitles.srt` sidecar files when narration/transcript cues are present.",
      ];

  const shortsSubtitlesNote = subtitles?.subtitles9x16SrtPath
    ? [
        "",
        `- **Optional 9:16 SRT Sidecar:** \`${path.basename(subtitles.subtitles9x16SrtPath)}\``,
      ]
    : [];

  return [
    `# Publish Package — ${blueprint.title}`,
    "",
    `- **Run ID:** \`${runId}\``,
    `- **Director Model:** \`${qaCertificate.directorModel}\``,
    `- **Generated (UTC):** ${qaCertificate.createdAtUtc}`,
    `- **Overall QA Verdict:** ${qaCertificate.overallPassed ? "PASSED" : "REVIEW REQUIRED"}`,
    `- **HyperFrames Mode:** \`${qaCertificate.hyperframesMode}\``,
    "",
    "---",
    "",
    "## YouTube / Reddit (16:9 — `final_16x9.mp4` + `thumb_16x9.png`)",
    "",
    "### Title",
    "```text",
    copy.youtubeTitle,
    "```",
    "",
    "### Thumbnail Headline",
    "```text",
    copy.thumbnailHeadline,
    "```",
    "",
    "### Description & Chapters",
    "```text",
    copy.description,
    "",
    "Chapters:",
    chaptersLines,
    "",
    hashtagsLine,
    "```",
    ...youtubeSubtitlesNote,
    "",
    "---",
    "",
    "## YouTube Shorts / TikTok / Instagram Reels (9:16 — `final_9x16.mp4` + `thumb_9x16.png`)",
    "",
    "### Shorts Title",
    "```text",
    copy.shortsTitle,
    "```",
    "",
    "### TikTok / Reels Caption",
    "```text",
    `${copy.tiktokCaption}\n\n${hashtagsLine}`,
    "```",
    ...shortsSubtitlesNote,
    "",
    "---",
    "",
    "## Automated QA & Mastering Certificate Summary",
    "",
    "| Check | Vertical (`9x16`) | Landscape (`16x9`) |",
    "| :--- | :---: | :---: |",
    `| Dimensions & FPS | ${v.postVerify.width}x${v.postVerify.height} @ ${v.postVerify.fps}fps | ${l.postVerify.width}x${l.postVerify.height} @ ${l.postVerify.fps}fps |`,
    `| Duration | ${v.postVerify.durationSec.toFixed(2)}s | ${l.postVerify.durationSec.toFixed(2)}s |`,
    `| HyperFrames Lint Errors | ${v.lint.errorCount} (${v.lint.passed ? "PASS" : "FAIL"}) | ${l.lint.errorCount} (${l.lint.passed ? "PASS" : "FAIL"}) |`,
    `| HyperFrames Check Errors | ${v.check.errorCount} (${v.check.passed ? "PASS" : "FAIL"}) | ${l.check.errorCount} (${l.check.passed ? "PASS" : "FAIL"}) |`,
    `| Visual Critic | ${v.critic.scores.compositeScore.toFixed(1)}/100 (${v.critic.passed ? "PASS" : "FAIL"}) | ${l.critic.scores.compositeScore.toFixed(1)}/100 (${l.critic.passed ? "PASS" : "FAIL"}) |`,
    `| Repair Loop Iterations | ${v.repairHistory.length} | ${l.repairHistory.length} |`,
    `| Mastering Encoder | \`${v.mastering.encoderUsed}\` + \`${v.mastering.audioCodec}\` | \`${l.mastering.encoderUsed}\` + \`${l.mastering.audioCodec}\` |`,
    `| Output Loudness (EBU R128) | ${v.postVerify.measuredIntegratedLufs.toFixed(2)} LUFS (TP ${v.postVerify.measuredTruePeakDbtp.toFixed(2)} dBTP) | ${l.postVerify.measuredIntegratedLufs.toFixed(2)} LUFS (TP ${l.postVerify.measuredTruePeakDbtp.toFixed(2)} dBTP) |`,
    `| Black Frame Ratio | ${(v.postVerify.blackFrameRatio * 100).toFixed(2)}% | ${(l.postVerify.blackFrameRatio * 100).toFixed(2)}% |`,
    `| Post-Render Verify | ${v.postVerify.passed ? "PASS" : "FAIL"} | ${l.postVerify.passed ? "PASS" : "FAIL"} |`,
    "",
    "### Visual Critic Rubric Breakdown (0–100)",
    "",
    "| Criterion | 9x16 | 16x9 |",
    "| :--- | :---: | :---: |",
    `| Hook Visual Impact | ${v.critic.scores.hookVisualImpact.toFixed(1)} | ${l.critic.scores.hookVisualImpact.toFixed(1)} |`,
    `| Typography Legibility & Contrast | ${v.critic.scores.typographyLegibilityAndContrast.toFixed(1)} | ${l.critic.scores.typographyLegibilityAndContrast.toFixed(1)} |`,
    `| Safe-Zone Compliance | ${v.critic.scores.safeZoneCompliance.toFixed(1)} | ${l.critic.scores.safeZoneCompliance.toFixed(1)} |`,
    `| Focal Framing Accuracy | ${v.critic.scores.focalFramingAccuracy.toFixed(1)} | ${l.critic.scores.focalFramingAccuracy.toFixed(1)} |`,
    `| Visual Aesthetic Cohesion | ${v.critic.scores.visualAestheticCohesion.toFixed(1)} | ${l.critic.scores.visualAestheticCohesion.toFixed(1)} |`,
    `| Artifact & Clipping Free | ${v.critic.scores.artifactAndClippingFree.toFixed(1)} | ${l.critic.scores.artifactAndClippingFree.toFixed(1)} |`,
    "",
  ].join("\n");
}

/**
 * Emits the complete `publish/` directory bundle:
 * - `final_9x16.mp4`
 * - `final_16x9.mp4`
 * - `thumb_9x16.png`
 * - `thumb_16x9.png`
 * - `PUBLISH.md`
 * - `publish_metadata.json`
 * - `qa_certificate.json`
 */
export async function assemblePublishBundle(
  input: AssemblePublishBundleInput,
): Promise<PublishArtifacts> {
  const publishDir = path.join(input.runDir, "publish");
  await mkdir(publishDir, { recursive: true });

  const final9x16Path = path.join(publishDir, "final_9x16.mp4");
  const final16x9Path = path.join(publishDir, "final_16x9.mp4");
  const thumb9x16Path = path.join(publishDir, "thumb_9x16.png");
  const thumb16x9Path = path.join(publishDir, "thumb_16x9.png");
  const publishMarkdownPath = path.join(publishDir, "PUBLISH.md");
  const publishMetadataPath = path.join(publishDir, "publish_metadata.json");
  const qaCertificatePath = path.join(publishDir, "qa_certificate.json");

  await Promise.all([
    copyIfDistinct(input.vertical.finalVideoPath, final9x16Path),
    copyIfDistinct(input.landscape.finalVideoPath, final16x9Path),
    copyIfDistinct(input.vertical.thumbnailPath, thumb9x16Path),
    copyIfDistinct(input.landscape.thumbnailPath, thumb16x9Path),
  ]);

  const resolvedSubtitles: SubtitleSidecarPaths = {};
  const subtitleEntries: Array<{
    key: keyof SubtitleSidecarPaths;
    src?: string;
    destName: string;
  }> = [
    { key: "subtitlesSrtPath", src: input.subtitles?.subtitlesSrtPath, destName: "subtitles.srt" },
    {
      key: "subtitles16x9SrtPath",
      src: input.subtitles?.subtitles16x9SrtPath,
      destName: "subtitles_16x9.srt",
    },
    {
      key: "subtitles9x16SrtPath",
      src: input.subtitles?.subtitles9x16SrtPath,
      destName: "subtitles_9x16.srt",
    },
    { key: "subtitlesVttPath", src: input.subtitles?.subtitlesVttPath, destName: "subtitles.vtt" },
  ];

  await Promise.all(
    subtitleEntries.map(async ({ key, src, destName }) => {
      if (!src || !existsSync(src)) return;
      const dst = path.join(publishDir, destName);
      await copyIfDistinct(src, dst);
      resolvedSubtitles[key] = dst;
    }),
  );

  const verticalPassed =
    input.vertical.lint.errorCount === 0 &&
    input.vertical.check.errorCount === 0 &&
    input.vertical.critic.passed &&
    input.vertical.postVerify.passed;

  const landscapePassed =
    input.landscape.lint.errorCount === 0 &&
    input.landscape.check.errorCount === 0 &&
    input.landscape.critic.passed &&
    input.landscape.postVerify.passed;

  const createdAtUtc = new Date().toISOString();

  const hyperframesMode: HyperFramesMode = input.hyperframesMode ?? "local";

  const qaCertificate: QaCertificate = {
    schemaVersion: "1.0.0",
    runId: input.runId,
    createdAtUtc,
    directorModel: input.blueprint.directorModel,
    hyperframesMode,
    overallPassed: verticalPassed && landscapePassed,
    vertical: {
      lint: input.vertical.lint,
      check: input.vertical.check,
      critic: input.vertical.critic,
      repairHistory: input.vertical.repairHistory,
      mastering: input.vertical.mastering,
      postVerify: {
        ...input.vertical.postVerify,
        videoPath: final9x16Path,
      },
    },
    landscape: {
      lint: input.landscape.lint,
      check: input.landscape.check,
      critic: input.landscape.critic,
      repairHistory: input.landscape.repairHistory,
      mastering: input.landscape.mastering,
      postVerify: {
        ...input.landscape.postVerify,
        videoPath: final16x9Path,
      },
    },
  };

  const publishMetadata = {
    schemaVersion: "1.0.0",
    runId: input.runId,
    createdAtUtc,
    directorModel: input.blueprint.directorModel,
    hyperframesMode,
    title: input.blueprint.title,
    hookOneLiner: input.blueprint.hookOneLiner,
    narrativeGoal: input.blueprint.narrativeGoal,
    fps: input.blueprint.fps,
    copy: input.copy,
    files: {
      final9x16: "final_9x16.mp4",
      final16x9: "final_16x9.mp4",
      thumb9x16: "thumb_9x16.png",
      thumb16x9: "thumb_16x9.png",
      ...(resolvedSubtitles.subtitlesSrtPath
        ? { subtitlesSrt: path.basename(resolvedSubtitles.subtitlesSrtPath) }
        : {}),
      ...(resolvedSubtitles.subtitles16x9SrtPath
        ? { subtitles16x9Srt: path.basename(resolvedSubtitles.subtitles16x9SrtPath) }
        : {}),
      ...(resolvedSubtitles.subtitles9x16SrtPath
        ? { subtitles9x16Srt: path.basename(resolvedSubtitles.subtitles9x16SrtPath) }
        : {}),
      ...(resolvedSubtitles.subtitlesVttPath
        ? { subtitlesVtt: path.basename(resolvedSubtitles.subtitlesVttPath) }
        : {}),
      publishMarkdown: "PUBLISH.md",
      qaCertificate: "qa_certificate.json",
    },
    overallQaPassed: qaCertificate.overallPassed,
  };

  const publishMarkdown = formatPublishMarkdown({
    runId: input.runId,
    blueprint: input.blueprint,
    copy: input.copy,
    qaCertificate,
    subtitles: resolvedSubtitles,
  });

  await Promise.all([
    writeFile(publishMarkdownPath, publishMarkdown, "utf8"),
    writeFile(
      publishMetadataPath,
      JSON.stringify(publishMetadata, null, 2),
      "utf8",
    ),
    writeFile(
      qaCertificatePath,
      JSON.stringify(qaCertificate, null, 2),
      "utf8",
    ),
  ]);

  return {
    publishDir,
    final9x16Path,
    final16x9Path,
    thumb9x16Path,
    thumb16x9Path,
    ...(resolvedSubtitles.subtitlesSrtPath
      ? { subtitlesSrtPath: resolvedSubtitles.subtitlesSrtPath }
      : {}),
    ...(resolvedSubtitles.subtitles16x9SrtPath
      ? { subtitles16x9SrtPath: resolvedSubtitles.subtitles16x9SrtPath }
      : {}),
    ...(resolvedSubtitles.subtitles9x16SrtPath
      ? { subtitles9x16SrtPath: resolvedSubtitles.subtitles9x16SrtPath }
      : {}),
    ...(resolvedSubtitles.subtitlesVttPath
      ? { subtitlesVttPath: resolvedSubtitles.subtitlesVttPath }
      : {}),
    publishMarkdownPath,
    publishMetadataPath,
    qaCertificatePath,
    copy: input.copy,
    qaCertificate,
  };
}
