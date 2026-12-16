import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { GoogleGenAI, type Decisions } from "@google/genai";
import type {
  AspectFormat,
  CompiledProjectInfo,
  CriticEvaluation,
  CriticRubricScore,
  EditBlueprint,
  SnapshotCaptureResult,
  StudioConfig,
  StudioDirector,
} from "../types/core.js";

export const DECISION_CRITIC_MODEL = "gemini-decision-1";
export const DECISION_API_VERSION = "v1beta";

export const CRITIC_CRITERION_KEYS = [
  "hook_visual_impact",
  "typography_legibility_and_contrast",
  "safe_zone_compliance",
  "focal_framing_accuracy",
  "visual_aesthetic_cohesion",
  "artifact_and_clipping_free",
] as const;

export type CriticCriterionKey = (typeof CRITIC_CRITERION_KEYS)[number];

export const CRITIC_CRITERION_WEIGHTS: Record<CriticCriterionKey, number> = {
  hook_visual_impact: 0.2,
  typography_legibility_and_contrast: 0.2,
  safe_zone_compliance: 0.18,
  focal_framing_accuracy: 0.16,
  visual_aesthetic_cohesion: 0.13,
  artifact_and_clipping_free: 0.13,
};

export interface DecisionClientLike {
  decisions: {
    create(params: {
      model: string;
      input: Decisions.DecisionInputContent | Array<Decisions.DecisionInputContent> | string;
      questions: Record<string, Decisions.ScoreQuestion>;
    }): Promise<Decisions.CreateDecisionResponse>;
  };
}

export interface EvaluateSnapshotsInput {
  format: AspectFormat;
  project: CompiledProjectInfo;
  blueprint: EditBlueprint;
  snapshot: SnapshotCaptureResult;
  config: StudioConfig;
  decisionClient?: DecisionClientLike;
  director?: StudioDirector;
}

export function isDecisionFallbackEligibleError(err: unknown): boolean {
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    const status = Number(rec.status ?? rec.statusCode ?? rec.code);
    if (status === 402 || status === 403 || status === 429) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(?:402|403|429)\b|billing|quota|payment|forbidden|permission[_ ]denied|resource[_ ]exhausted|not\s+enabled|not\s+authorized/i.test(
    msg,
  );
}

export function buildCriticRubricQuestions(
  format: AspectFormat,
): Record<CriticCriterionKey, Decisions.ScoreQuestion> {
  const formatGuidance =
    format === "9x16"
      ? "vertical 9:16 short-form video (Shorts/TikTok/Reels: top 140px status bar, bottom 340px caption/CTA area, right 140px engagement rail must stay clear of critical text)"
      : "landscape 16:9 widescreen video (YouTube: 5% title-safe perimeter, bottom 12% lower-third area kept unobstructed by player scrubber)";

  return {
    hook_visual_impact: {
      type: "score",
      instructions: `Evaluate the opening hook frames and overall thumb-stopping visual impact of this ${formatGuidance}. Focus on immediate energy, clear subject focus, compelling opening overlay, and scroll-stopping clarity in the first 1.5 seconds.`,
      criteria: [
        "0 - Broken or blank opening: black/frozen frame, unreadable clutter, or zero visual hook.",
        "1 - Weak hook: generic or murky frame, slow/flat framing, unclear what the clip is about.",
        "2 - Passable hook: subject is visible and readable, but visual punch or opening title hierarchy feels ordinary.",
        "3 - Strong hook: immediate high-contrast subject and punchy editorial framing that grabs attention quickly.",
        "4 - Viral broadcast-grade hook: electric opening frame, unmistakable focal action, crisp bold headline, zero wasted space.",
      ],
    },
    typography_legibility_and_contrast: {
      type: "score",
      instructions: `Evaluate the legibility, contrast, sizing, and visual hierarchy of all on-screen text (karaoke captions, hero overlays, eyebrows, badges, and outro CTA) across the ${formatGuidance} snapshots.`,
      criteria: [
        "0 - Unreadable typography: text blends into background, tiny font, clipped off-screen, or overlapping text layers.",
        "1 - Poor legibility: weak contrast against bright/busy gameplay, awkward line breaks, or cluttered pills.",
        "2 - Acceptable legibility: mostly readable, but contrast scrims/strokes or typographic scale need refinement.",
        "3 - Crisp legibility: strong contrast against gameplay, clean line wrapping, clear active-word highlight and hierarchy.",
        "4 - Studio-grade typography: effortless instant scanability at mobile size, razor-sharp contrast scrims/strokes, polished display/body pairing.",
      ],
    },
    safe_zone_compliance: {
      type: "score",
      instructions: `Evaluate UI safe-zone compliance for ${formatGuidance}. Check that captions, headlines, badges, and CTA cards stay inside platform-safe margins and never collide with right-rail icons, bottom descriptions, or frame edges.`,
      criteria: [
        "0 - Severe safe-zone violations: captions or headlines clipped by frame edges or buried under platform UI rails.",
        "1 - Major crowding: multiple overlays sit dangerously close to edges or overlap each other.",
        "2 - Minor margin drift: elements are visible but slightly too low, too high, or close to edge safe zones.",
        "3 - Clean safe-zone placement: all captions, badges, and headlines comfortably respect platform-safe margins.",
        "4 - Exemplary safe-zone engineering: balanced breathing room, zero overlap between overlays/captions/HUD, rock-solid platform framing.",
      ],
    },
    focal_framing_accuracy: {
      type: "score",
      instructions: `Evaluate how accurately the gameplay subject, crosshair/action climax, and facecam (if present) are framed inside the ${formatGuidance} viewport.`,
      criteria: [
        "0 - Misframed: main action or subject is cropped out, stretched/distorted, or awkwardly cut off.",
        "1 - Poor crop: subject sits near frame edge or key gameplay context is lost in the crop.",
        "2 - Adequate framing: action is mostly centered, though crop balance or facecam/HUD composition feels slightly off.",
        "3 - Accurate focal framing: main gameplay action is well-centered with clean composition and purposeful zoom punch.",
        "4 - Precision framing: dynamic focal composition locks onto peak action with balanced proportions and zero distortion.",
      ],
    },
    visual_aesthetic_cohesion: {
      type: "score",
      instructions: `Evaluate overall aesthetic cohesion across scenes, transitions, color palette, badges, vignette/grain texture, and outro card in this ${formatGuidance} cut.`,
      criteria: [
        "0 - Disjointed / broken styling: clashing fonts, raw unstyled HTML boxes, or mismatched colors.",
        "1 - Inconsistent polish: overlays feel generic or pasted-on rather than part of one unified design system.",
        "2 - Cohesive baseline: consistent palette and typography, though visual flair and polish are modest.",
        "3 - Polished design system: harmonious colors, intentional motion-graphics styling, cohesive transition feel and outro.",
        "4 - Cinema/editorial studio grade: unmistakable signature visual identity across every frame, transition, caption, and end card.",
      ],
    },
    artifact_and_clipping_free: {
      type: "score",
      instructions: `Inspect every snapshot frame for visual defects: unintended black frames, broken image icons, unrendered CSS/HTML artifacts, WebGL shader corruption, z-index collisions, or clipped text/containers.`,
      criteria: [
        "0 - Severe defects: blank/black frames, broken images, raw HTML/CSS bugs, or major visual corruption.",
        "1 - Noticeable artifacts: clipped containers, z-index overlap bugs, or glitchy transition residue.",
        "2 - Minor blemishes: small alignment or edge imperfections that do not ruin comprehension.",
        "3 - Clean render: no broken assets, no z-index collisions, clean transitions and crisp rendering.",
        "4 - Flawless technical render: spotless compositing across every sampled timestamp with zero clipping or artifacts.",
      ],
    },
  };
}

function inferMimeType(filePath: string): "image/png" | "image/jpeg" | "image/webp" {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

function normalizeScoreAnswerTo100(answer: Decisions.ScoreAnswer | undefined): {
  score100: number;
  confidence: number;
  modalLevel: string | null;
  modalDescription: string | null;
} {
  if (!answer || answer.type !== "score") {
    return { score100: 0, confidence: 0, modalLevel: null, modalDescription: null };
  }

  let expectedLevel: number | null =
    typeof answer.score === "number" && Number.isFinite(answer.score) ? answer.score : null;

  let modalLevel: string | null = null;
  let maxProb = -1;

  if (answer.probabilities && typeof answer.probabilities === "object") {
    let probSum = 0;
    let weightedSum = 0;
    for (const [levelKey, prob] of Object.entries(answer.probabilities)) {
      const numericLevel = Number(levelKey);
      if (Number.isFinite(numericLevel) && Number.isFinite(prob)) {
        weightedSum += numericLevel * prob;
        probSum += prob;
      }
      if (Number.isFinite(prob) && prob > maxProb) {
        maxProb = prob;
        modalLevel = levelKey;
      }
    }
    if (expectedLevel === null && probSum > 0) {
      expectedLevel = weightedSum / probSum;
    }
  }

  const maxLevelIndex = 4;
  const clampedLevel = Math.max(0, Math.min(maxLevelIndex, expectedLevel ?? 0));
  const score100 = Math.round((clampedLevel / maxLevelIndex) * 1000) / 10;

  const rawConfidence =
    typeof answer.confidence === "number" && Number.isFinite(answer.confidence)
      ? answer.confidence
      : maxProb >= 0
        ? maxProb
        : 0;
  const confidence = Math.round(Math.max(0, Math.min(1, rawConfidence)) * 1000) / 1000;

  const modalDescription =
    modalLevel !== null && answer.legend && typeof answer.legend[modalLevel] === "string"
      ? answer.legend[modalLevel] ?? null
      : null;

  return { score100, confidence, modalLevel, modalDescription };
}

async function buildMultimodalDecisionInput(
  input: EvaluateSnapshotsInput,
): Promise<Array<Decisions.DecisionInputContent>> {
  const { format, project, blueprint, snapshot } = input;
  const sceneSummary = project.solvedScenes
    .map(
      (s) =>
        `- Scene ${s.sceneIndex + 1} (${s.scene.sceneId}): "${s.scene.beatLabel}" [${s.timelineStartSec.toFixed(2)}s-${s.timelineEndSec.toFixed(2)}s], peak=${s.masterPeakSec.toFixed(2)}s, mode=${s.scene.verticalMode}, transition=${s.scene.transitionOut.shader}`,
    )
    .join("\n");

  const contextText = [
    `AIVIS Studio Visual Critic Inspection`,
    `Format: ${format} (${project.width}x${project.height} @ ${project.fps}fps, duration=${project.totalDurationSec.toFixed(2)}s)`,
    `Title: ${blueprint.title}`,
    `Hook: ${blueprint.hookOneLiner}`,
    `Caption Style: ${blueprint.theme.captionStyle} | Display Font: ${blueprint.theme.displayFont} | Accent: ${blueprint.theme.accentHex}`,
    `Sampled Timestamps (sec): ${snapshot.timestampsSec.map((t) => t.toFixed(2)).join(", ")}`,
    `Scenes:\n${sceneSummary}`,
    `Images below include the full contact sheet followed by key sampled frame snapshots in chronological order.`,
  ].join("\n");

  const blocks: Array<Decisions.DecisionInputContent> = [
    {
      type: "text",
      text: contextText,
    },
  ];

  // Attach contact sheet first if present
  if (snapshot.contactSheetPath && existsSync(snapshot.contactSheetPath)) {
    const buf = await readFile(snapshot.contactSheetPath);
    blocks.push({
      type: "image",
      mime_type: inferMimeType(snapshot.contactSheetPath),
      data: buf.toString("base64"),
    });
  }

  // Attach up to 6 key frame PNGs (hook, captions, peak, transitions, outro)
  const maxFrames = 6;
  const selectedFramePaths: string[] = [];
  if (snapshot.framePaths.length <= maxFrames) {
    selectedFramePaths.push(...snapshot.framePaths);
  } else {
    for (let i = 0; i < maxFrames; i++) {
      const idx = Math.round((i * (snapshot.framePaths.length - 1)) / (maxFrames - 1));
      const framePath = snapshot.framePaths[idx];
      if (framePath && !selectedFramePaths.includes(framePath)) {
        selectedFramePaths.push(framePath);
      }
    }
  }

  for (const framePath of selectedFramePaths) {
    if (!existsSync(framePath)) continue;
    const buf = await readFile(framePath);
    blocks.push({
      type: "image",
      mime_type: inferMimeType(framePath),
      data: buf.toString("base64"),
    });
  }

  return blocks;
}

export function createDecisionClient(apiKey: string): DecisionClientLike {
  return new GoogleGenAI({
    apiKey,
    apiVersion: DECISION_API_VERSION,
    httpOptions: {
      apiVersion: DECISION_API_VERSION,
      timeout: 120_000,
    },
  });
}

/**
 * Evaluates rendered HyperFrames snapshots using `gemini-decision-1` on `v1beta`.
 *
 * When `GEMINI_API_KEY` is unset (e.g., OpenAI/Anthropic-only runs) or `gemini-decision-1` fails
 * with a `402`/`403`/billing/quota error, seamlessly falls back to `director.evaluateSnapshots`.
 * Maps 6 calibrated 5-level `score` rubric questions to 0..100 scores and enforces
 * both the composite pass threshold (default 82) and per-criterion minimum floor (default 75).
 */
export async function evaluateSnapshotsWithDecision1(
  input: EvaluateSnapshotsInput,
): Promise<CriticEvaluation> {
  const { format, project, blueprint, snapshot, config, director } = input;

  if (!input.decisionClient && !config.geminiApiKey) {
    if (director?.evaluateSnapshots) {
      return director.evaluateSnapshots({
        format,
        project,
        blueprint,
        snapshot,
        config,
      });
    }
    throw new Error(
      "GEMINI_API_KEY is required to run the gemini-decision-1 Visual Critic (or pass a director supporting evaluateSnapshots).",
    );
  }

  const client: DecisionClientLike =
    input.decisionClient ?? createDecisionClient(config.geminiApiKey!);

  const multimodalInput = await buildMultimodalDecisionInput(input);
  const questions = buildCriticRubricQuestions(format);

  let response: Decisions.CreateDecisionResponse;
  try {
    response = await client.decisions.create({
      model: DECISION_CRITIC_MODEL,
      input: multimodalInput,
      questions,
    });
  } catch (err) {
    if (isDecisionFallbackEligibleError(err) && director?.evaluateSnapshots) {
      return director.evaluateSnapshots({
        format,
        project,
        blueprint,
        snapshot,
        config,
      });
    }
    throw err;
  }

  const answers = response.answers ?? {};
  const perKeyResults: Record<
    CriticCriterionKey,
    ReturnType<typeof normalizeScoreAnswerTo100>
  > = {
    hook_visual_impact: normalizeScoreAnswerTo100(
      answers.hook_visual_impact as Decisions.ScoreAnswer | undefined,
    ),
    typography_legibility_and_contrast: normalizeScoreAnswerTo100(
      answers.typography_legibility_and_contrast as Decisions.ScoreAnswer | undefined,
    ),
    safe_zone_compliance: normalizeScoreAnswerTo100(
      answers.safe_zone_compliance as Decisions.ScoreAnswer | undefined,
    ),
    focal_framing_accuracy: normalizeScoreAnswerTo100(
      answers.focal_framing_accuracy as Decisions.ScoreAnswer | undefined,
    ),
    visual_aesthetic_cohesion: normalizeScoreAnswerTo100(
      answers.visual_aesthetic_cohesion as Decisions.ScoreAnswer | undefined,
    ),
    artifact_and_clipping_free: normalizeScoreAnswerTo100(
      answers.artifact_and_clipping_free as Decisions.ScoreAnswer | undefined,
    ),
  };

  let weightedComposite = 0;
  let confidenceSum = 0;
  const failingCriteria: string[] = [];
  const notes: string[] = [];

  for (const key of CRITIC_CRITERION_KEYS) {
    const res = perKeyResults[key];
    weightedComposite += res.score100 * CRITIC_CRITERION_WEIGHTS[key];
    confidenceSum += res.confidence;

    if (res.score100 < config.criticMinCriterionThreshold) {
      failingCriteria.push(key);
    }

    const levelSummary = res.modalDescription
      ? ` — modal level ${res.modalLevel}: ${res.modalDescription}`
      : "";
    notes.push(
      `${key}: ${res.score100.toFixed(1)}/100 (conf=${res.confidence.toFixed(2)})${levelSummary}`,
    );
  }

  const compositeScore = Math.round(weightedComposite * 10) / 10;
  const meanConfidence =
    Math.round((confidenceSum / CRITIC_CRITERION_KEYS.length) * 1000) / 1000;

  const passed =
    compositeScore >= config.criticPassCompositeThreshold &&
    failingCriteria.length === 0;

  if (!passed) {
    if (compositeScore < config.criticPassCompositeThreshold) {
      notes.push(
        `Composite score ${compositeScore.toFixed(1)} is below threshold ${config.criticPassCompositeThreshold}.`,
      );
    }
    if (failingCriteria.length > 0) {
      notes.push(
        `Criteria below floor (${config.criticMinCriterionThreshold}): ${failingCriteria.join(", ")}.`,
      );
    }
  } else {
    notes.push(
      `PASSED visual critic (${format}): composite ${compositeScore.toFixed(1)} >= ${config.criticPassCompositeThreshold}, all 6 criteria >= ${config.criticMinCriterionThreshold}.`,
    );
  }

  const scores: CriticRubricScore = {
    hookVisualImpact: perKeyResults.hook_visual_impact.score100,
    typographyLegibilityAndContrast:
      perKeyResults.typography_legibility_and_contrast.score100,
    safeZoneCompliance: perKeyResults.safe_zone_compliance.score100,
    focalFramingAccuracy: perKeyResults.focal_framing_accuracy.score100,
    visualAestheticCohesion: perKeyResults.visual_aesthetic_cohesion.score100,
    artifactAndClippingFree: perKeyResults.artifact_and_clipping_free.score100,
    compositeScore,
    meanConfidence,
  };

  return {
    format,
    passed,
    scores,
    failingCriteria,
    notes,
    contactSheetPath: snapshot.contactSheetPath,
    framePaths: snapshot.framePaths,
  };
}
