import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CRITIC_CRITERION_KEYS,
  DECISION_CRITIC_MODEL,
  buildSnapshotTimestamps,
  evaluateSnapshotsWithDecision1,
  runCriticRepairLoop,
  type CriticOssRunnerLike,
  type DecisionClientLike,
} from "../src/critic/index.js";
import {
  assemblePublishBundle,
  formatPublishMarkdown,
  masterVideoWithLoudnorm,
  parseLoudnormJson,
  verifyRenderedVideo,
} from "../src/publish/index.js";
import type {
  BlueprintPatch,
  CatalogClip,
  CompiledProjectInfo,
  CriticEvaluation,
  DualCompiledProjects,
  EditBlueprint,
  HyperFramesCheckResult,
  HyperFramesLintResult,
  PublishCopy,
  SnapshotCaptureResult,
  StudioConfig,
  StudioDirector,
} from "../src/types/core.js";

const execFileAsync = promisify(execFile);

// Minimal valid 1x1 PNG buffer for mock snapshot / thumbnail fixtures
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

function makeMockClip(id: string, compositeScore: number): CatalogClip {
  return {
    clip_id: id,
    rank: 1,
    source_file_id: `src-${id}`,
    source_filename: `${id}.mp4`,
    source_subfolder: "",
    source_relative_path: `clips/${id}.mp4`,
    detected_game_title: "Arena Tactics",
    clip_relpath: `clips/${id}.mp4`,
    source_cut_start_sec: 10,
    source_action_start_sec: 11,
    source_peak_sec: 15,
    source_action_end_sec: 19,
    source_cut_end_sec: 20,
    clip_duration_sec: 10,
    handle_pre_sec: 1,
    handle_post_sec: 1,
    in_clip_action_start_sec: 1,
    in_clip_peak_sec: 5,
    in_clip_action_end_sec: 9,
    headline: `Clutch Play ${id}`,
    visual_description: "Fast paced clutch action",
    scenario_fit_rationale: "High energy climax",
    editorial_hook_tags: ["clutch", "ace"],
    pacing_curve: "escalating",
    transcript: [],
    notable_sound_cues: ["triple elimination"],
    continuity_tags: {},
    focal_region_9x16: {
      center_x_norm: 0.5,
      center_y_norm: 0.5,
      recommended_crop_width_norm: 0.45,
      has_facecam: false,
      facecam_box_norm: null,
      critical_hud_notes: "Killfeed top-right",
      reframing_advice: "Keep crosshair centered",
    },
    audio_tracks: [],
    scores: {
      composite_score: compositeScore,
      scenario_relevance: 90,
      virality_potential: 88,
      hook_strength_first_2s: 92,
      visual_clarity: 89,
      audio_reaction_energy: 86,
      mean_confidence: 0.91,
    },
    source_verified_complete: true,
  };
}

function makeMockBlueprint(): EditBlueprint {
  return {
    schemaVersion: "1.0.0",
    title: "Zero-Second Ranked Clutch",
    hookOneLiner: "Watch how one smoke turned a 1v4 around.",
    narrativeGoal: "Build tension into the final clutch elimination.",
    directorModel: "gemini-4-carbon",
    fps: 60,
    targetDurationSec: 20,
    theme: {
      groundHex: "#0B0E14",
      surfaceHex: "#151A24",
      inkHex: "#F8FAFC",
      accentHex: "#FF4D4F",
      accentBrightHex: "#FFD166",
      displayFont: "Anton",
      bodyFont: "Inter",
      captionStyle: "pill_karaoke",
      vignetteOpacity: 0.35,
      grainOpacity: 0.06,
    },
    useVoiceover: true,
    voiceName: "Kore",
    useBgm: true,
    bgmPrompt: "High-energy cyber synthwave percussion",
    bgmTargetBpm: 128,
    bgmBaseVolume: 0.22,
    useGraphicOverlays: true,
    scenes: [
      {
        sceneId: "scene-1",
        clipId: "clip-1",
        trimStartSec: 1,
        durationSec: 7.5,
        playbackRate: 1,
        peakOffsetInSceneSec: 3.2,
        beatLabel: "Opening Ambush",
        verticalMode: "focal_crop",
        focalCenterXNorm: 0.5,
        focalCenterYNorm: 0.48,
        peakPunchZoom: 1.08,
        gameplayVolume: 0.85,
        transitionOut: {
          shader: "whip-pan",
          durationSec: 0.4,
          sfx: "whoosh_fast",
        },
        peakSfx: "impact_sub_drop",
      },
      {
        sceneId: "scene-2",
        clipId: "clip-2",
        trimStartSec: 1,
        durationSec: 8.5,
        playbackRate: 1,
        peakOffsetInSceneSec: 4.5,
        beatLabel: "Final 1v4 Clutch",
        verticalMode: "focal_crop",
        focalCenterXNorm: 0.52,
        focalCenterYNorm: 0.5,
        peakPunchZoom: 1.12,
        gameplayVolume: 0.9,
        transitionOut: {
          shader: "none",
          durationSec: 0,
          sfx: "none",
        },
        peakSfx: "impact_sub_drop",
      },
    ],
    voiceoverSegments: [],
    heroOverlays: [],
    graphicBadges: [],
    outroCta: {
      headline: "FOLLOW FOR MORE CLUTCHES",
      subtext: "Drop your rank below",
      durationSec: 2.0,
    },
    briefMarkdown: "# Brief\n",
    storyboardMarkdown: "# Storyboard\n",
    scriptMarkdown: "# Script\n",
  };
}

function makeMockProject(
  format: "9x16" | "16x9",
  rootDir: string,
  blueprint: EditBlueprint,
): CompiledProjectInfo {
  const clip1 = makeMockClip("clip-1", 84);
  const clip2 = makeMockClip("clip-2", 95);
  return {
    format,
    projectDir: path.join(rootDir, "projects", format),
    indexHtmlPath: path.join(rootDir, "projects", format, "index.html"),
    hyperframesJsonPath: path.join(rootDir, "projects", format, "hyperframes.json"),
    width: format === "9x16" ? 1080 : 1920,
    height: format === "9x16" ? 1920 : 1080,
    fps: 60,
    totalDurationSec: 18.0,
    solvedScenes: [
      {
        sceneIndex: 0,
        scene: blueprint.scenes[0]!,
        clip: clip1,
        clipPath: path.join(rootDir, "clip-1.mp4"),
        timelineStartSec: 0,
        timelineEndSec: 7.5,
        mediaStartSec: 1,
        elementDurationSec: 7.5,
        masterPeakSec: 3.2,
        transitionOut: {
          fromSceneId: "scene-1",
          toSceneId: "scene-2",
          shader: "whip-pan",
          startSec: 7.1,
          durationSec: 0.4,
          sfx: "whoosh_fast",
        },
      },
      {
        sceneIndex: 1,
        scene: blueprint.scenes[1]!,
        clip: clip2,
        clipPath: path.join(rootDir, "clip-2.mp4"),
        timelineStartSec: 7.1,
        timelineEndSec: 15.6,
        mediaStartSec: 1,
        elementDurationSec: 8.5,
        masterPeakSec: 11.6,
        transitionOut: null,
      },
    ],
    captionPages: [
      {
        id: "cap-1",
        startSec: 1.0,
        endSec: 2.6,
        text: "Watch how one smoke turned it around",
        tokens: [],
      },
      {
        id: "cap-2",
        startSec: 8.2,
        endSec: 10.4,
        text: "Four left on the clock",
        tokens: [],
      },
      {
        id: "cap-3",
        startSec: 13.0,
        endSec: 15.0,
        text: "Unbelievable final shot",
        tokens: [],
      },
    ],
  };
}

function makeMockConfig(rootDir: string): StudioConfig {
  return {
    repoRoot: rootDir,
    aivisSubmoduleDir: path.join(rootDir, "submodules", "aivis"),
    hyperframesSubmoduleDir: path.join(rootDir, "submodules", "hyperframes"),
    hyperframesCliBin: path.join(rootDir, "hyperframes.mjs"),
    vendorAssetsDir: path.join(rootDir, "assets", "vendor"),
    sfxAssetsDir: path.join(rootDir, "assets", "sfx"),
    directorModel: "gemini-4-carbon",
    hyperframesMode: "local",
    ttsProvider: "auto",
    elevenlabsVoiceId: "SAz9YHcvj6GT2YYXdXww",
    elevenlabsModelId: "eleven_multilingual_v2",
    generativeGraphics: false,
    geminiApiKey: "test-placeholder-key",
    defaultFps: 60,
    criticPassCompositeThreshold: 82,
    criticMinCriterionThreshold: 75,
    maxRepairIterations: 3,
  };
}

function makeScoreAnswer(scoreOutOf4: number, confidence = 0.88) {
  return {
    type: "score" as const,
    score: scoreOutOf4,
    confidence,
    probabilities: {
      "0": 0.01,
      "1": 0.02,
      "2": 0.07,
      "3": 0.45,
      "4": 0.45,
    },
    legend: {
      "0": "Broken",
      "1": "Weak",
      "2": "Passable",
      "3": "Strong",
      "4": "Studio-grade",
    },
  };
}

describe("Critic Snapshot Plan, Rubric & Repair Loop", () => {
  let tmpDir: string;
  let pngPath: string;
  let sheetPath: string;

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "aivis-critic-test-"));
    pngPath = path.join(tmpDir, "frame_0.png");
    sheetPath = path.join(tmpDir, "contact_sheet.png");
    const pngBuf = Buffer.from(TINY_PNG_BASE64, "base64");
    await writeFile(pngPath, pngBuf);
    await writeFile(sheetPath, pngBuf);
  });

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("buildSnapshotTimestamps defaults to 4 sorted clamped critical timestamps (hook, mid-scene, climax peak, outro) and supports maxFrames", () => {
    const bp = makeMockBlueprint();
    const project = makeMockProject("9x16", tmpDir, bp);
    const ts = buildSnapshotTimestamps(project);

    expect(ts).toHaveLength(4);
    // Clamped inside [0.25, totalDurationSec - 0.25]
    for (const t of ts) {
      expect(t).toBeGreaterThanOrEqual(0.25);
      expect(t).toBeLessThanOrEqual(project.totalDurationSec - 0.25);
    }
    // Strictly sorted ascending
    for (let i = 1; i < ts.length; i++) {
      expect(ts[i]!).toBeGreaterThan(ts[i - 1]!);
    }
    // Includes hook (0.6s) and climax scene masterPeakSec (11.6s)
    expect(ts).toContain(0.6);
    expect(ts).toContain(11.6);

    // Explicitly requesting more frames expands cleanly while keeping bounds and ordering
    const expanded = buildSnapshotTimestamps(project, { maxFrames: 6 });
    expect(expanded).toHaveLength(6);
    expect(expanded).toContain(0.6);
    expect(expanded).toContain(11.6);
    for (let i = 1; i < expanded.length; i++) {
      expect(expanded[i]!).toBeGreaterThan(expanded[i - 1]!);
    }
  });

  it("evaluateSnapshotsWithDecision1 maps 6 calibrated score questions and enforces both composite and per-criterion thresholds", async () => {
    const bp = makeMockBlueprint();
    const project = makeMockProject("9x16", tmpDir, bp);
    const config = makeMockConfig(tmpDir);
    const snapshot: SnapshotCaptureResult = {
      timestampsSec: [0.5, 1.8, 7.3, 11.6, 14.0, 17.35],
      framePaths: [pngPath],
      contactSheetPath: sheetPath,
    };

    const createSpy = vi.fn().mockResolvedValue({
      answers: {
        hook_visual_impact: makeScoreAnswer(3.6, 0.91),
        typography_legibility_and_contrast: makeScoreAnswer(3.5, 0.89),
        safe_zone_compliance: makeScoreAnswer(3.4, 0.87),
        focal_framing_accuracy: makeScoreAnswer(3.5, 0.9),
        visual_aesthetic_cohesion: makeScoreAnswer(3.4, 0.86),
        artifact_and_clipping_free: makeScoreAnswer(3.8, 0.94),
      },
    });

    const mockClient: DecisionClientLike = {
      decisions: { create: createSpy },
    };

    const passEval = await evaluateSnapshotsWithDecision1({
      format: "9x16",
      project,
      blueprint: bp,
      snapshot,
      config,
      decisionClient: mockClient,
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    const callArg = createSpy.mock.calls[0]![0];
    expect(callArg.model).toBe(DECISION_CRITIC_MODEL);
    expect(Object.keys(callArg.questions).sort()).toEqual([...CRITIC_CRITERION_KEYS].sort());
    expect(Array.isArray(callArg.input)).toBe(true);
    expect(passEval.passed).toBe(true);
    expect(passEval.failingCriteria).toEqual([]);
    expect(passEval.scores.compositeScore).toBeGreaterThanOrEqual(82);
    expect(passEval.scores.hookVisualImpact).toBe(90);

    // Now test single criterion floor failure even when composite is high
    const floorFailClient: DecisionClientLike = {
      decisions: {
        create: vi.fn().mockResolvedValue({
          answers: {
            hook_visual_impact: makeScoreAnswer(3.9),
            typography_legibility_and_contrast: makeScoreAnswer(3.8),
            safe_zone_compliance: makeScoreAnswer(2.4), // 60 < 75 floor
            focal_framing_accuracy: makeScoreAnswer(3.8),
            visual_aesthetic_cohesion: makeScoreAnswer(3.7),
            artifact_and_clipping_free: makeScoreAnswer(3.9),
          },
        }),
      },
    };

    const failEval = await evaluateSnapshotsWithDecision1({
      format: "9x16",
      project,
      blueprint: bp,
      snapshot,
      config,
      decisionClient: floorFailClient,
    });

    expect(failEval.scores.compositeScore).toBeGreaterThanOrEqual(82);
    expect(failEval.passed).toBe(false);
    expect(failEval.failingCriteria).toEqual(["safe_zone_compliance"]);
  });

  it("evaluateSnapshotsWithDecision1 falls back seamlessly to director.evaluateSnapshots when GEMINI_API_KEY is missing or Decision API returns HTTP 402", async () => {
    const bp = makeMockBlueprint();
    const project = makeMockProject("9x16", tmpDir, bp);
    const snapshot: SnapshotCaptureResult = {
      timestampsSec: [0.5, 3.2, 11.6],
      framePaths: [pngPath],
      contactSheetPath: sheetPath,
    };

    const fallbackEval: CriticEvaluation = {
      format: "9x16",
      passed: true,
      scores: {
        hookVisualImpact: 88,
        typographyLegibilityAndContrast: 86,
        safeZoneCompliance: 90,
        focalFramingAccuracy: 87,
        visualAestheticCohesion: 85,
        artifactAndClippingFree: 92,
        compositeScore: 88,
        meanConfidence: 0.85,
      },
      failingCriteria: [],
      notes: ["Evaluated via active Director fallback."],
      contactSheetPath: sheetPath,
      framePaths: [pngPath],
    };

    const evaluateSnapshotsSpy = vi.fn().mockResolvedValue(fallbackEval);
    const director: StudioDirector = {
      modelId: "astra-6.3",
      planEdit: vi.fn(),
      diagnoseAndPatch: vi.fn(),
      generatePublishCopy: vi.fn(),
      evaluateSnapshots: evaluateSnapshotsSpy,
    };

    // Case 1: Missing GEMINI_API_KEY
    const noGeminiConfig: StudioConfig = {
      ...makeMockConfig(tmpDir),
      directorModel: "astra-6.3",
      geminiApiKey: undefined,
      openaiApiKey: "sk-test-placeholder",
    };

    const evalNoKey = await evaluateSnapshotsWithDecision1({
      format: "9x16",
      project,
      blueprint: bp,
      snapshot,
      config: noGeminiConfig,
      director,
    } as Parameters<typeof evaluateSnapshotsWithDecision1>[0] & {
      director?: StudioDirector;
    });

    expect(evaluateSnapshotsSpy).toHaveBeenCalledTimes(1);
    expect(evalNoKey.passed).toBe(true);
    expect(evalNoKey.scores.compositeScore).toBe(88);

    // Case 2: Decision API rejects with HTTP 402 Payment Required / billing error
    const err402 = Object.assign(new Error("402 Payment Required: billing quota exhausted"), {
      status: 402,
    });
    const failingDecisionClient: DecisionClientLike = {
      decisions: {
        create: vi.fn().mockRejectedValue(err402),
      },
    };

    const eval402 = await evaluateSnapshotsWithDecision1({
      format: "9x16",
      project,
      blueprint: bp,
      snapshot,
      config: makeMockConfig(tmpDir),
      decisionClient: failingDecisionClient,
      director,
    } as Parameters<typeof evaluateSnapshotsWithDecision1>[0] & {
      director?: StudioDirector;
    });

    expect(evaluateSnapshotsSpy).toHaveBeenCalledTimes(2);
    expect(eval402.passed).toBe(true);
    expect(eval402.scores.compositeScore).toBe(88);
  });

  it("runCriticRepairLoop patches failing 9x16 layout, recompiles, and passes on iteration 1", async () => {
    const bp = makeMockBlueprint();
    const config = makeMockConfig(tmpDir);
    const initialProjects: DualCompiledProjects = {
      runDir: tmpDir,
      briefPath: path.join(tmpDir, "BRIEF.md"),
      storyboardPath: path.join(tmpDir, "STORYBOARD.md"),
      scriptPath: path.join(tmpDir, "SCRIPT.md"),
      edlPath: path.join(tmpDir, "edl.json"),
      vertical: makeMockProject("9x16", tmpDir, bp),
      landscape: makeMockProject("16x9", tmpDir, bp),
    };

    const cleanLint: HyperFramesLintResult = {
      passed: true,
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      findings: [],
      rawOutput: "ok",
    };
    const cleanCheck: HyperFramesCheckResult = {
      passed: true,
      errorCount: 0,
      warningCount: 0,
      findings: [],
      rawOutput: "ok",
    };

    const ossRunner: CriticOssRunnerLike = {
      lint: vi.fn().mockResolvedValue(cleanLint),
      check: vi.fn().mockResolvedValue(cleanCheck),
      snapshot: vi.fn().mockImplementation(async (_dir, opts) => ({
        timestampsSec: opts.timestampsSec ?? [],
        framePaths: [pngPath],
        contactSheetPath: sheetPath,
      })),
    };

    let verticalDecisionCalls = 0;
    const mockClient: DecisionClientLike = {
      decisions: {
        create: vi.fn().mockImplementation(async (params: { input?: unknown }) => {
          const firstBlock = Array.isArray(params?.input) ? params.input[0] : null;
          const isVertical =
            typeof firstBlock === "object" &&
            firstBlock !== null &&
            "text" in firstBlock &&
            typeof (firstBlock as { text?: unknown }).text === "string" &&
            (firstBlock as { text: string }).text.includes("Format: 9x16");
          // First 9x16 call (iter-0) fails safe_zone_compliance; 16x9 and patched 9x16 pass
          if (isVertical) {
            verticalDecisionCalls += 1;
            if (verticalDecisionCalls === 1) {
              return {
                answers: {
                  hook_visual_impact: makeScoreAnswer(3.5),
                  typography_legibility_and_contrast: makeScoreAnswer(3.4),
                  safe_zone_compliance: makeScoreAnswer(2.2),
                  focal_framing_accuracy: makeScoreAnswer(3.5),
                  visual_aesthetic_cohesion: makeScoreAnswer(3.4),
                  artifact_and_clipping_free: makeScoreAnswer(3.6),
                },
              };
            }
          }
          return {
            answers: {
              hook_visual_impact: makeScoreAnswer(3.6),
              typography_legibility_and_contrast: makeScoreAnswer(3.6),
              safe_zone_compliance: makeScoreAnswer(3.5),
              focal_framing_accuracy: makeScoreAnswer(3.6),
              visual_aesthetic_cohesion: makeScoreAnswer(3.5),
              artifact_and_clipping_free: makeScoreAnswer(3.8),
            },
          };
        }),
      },
    };

    const patch: BlueprintPatch = {
      rationale: "Raise caption safe-zone margin by 60px for 9x16 mobile UI rail.",
      captionBottomOffsetDeltaPx: 60,
      overlayScrimOpacity: 0.72,
    };

    const director: StudioDirector = {
      modelId: "gemini-4-carbon",
      planEdit: vi.fn(),
      diagnoseAndPatch: vi.fn().mockResolvedValue(patch),
      generatePublishCopy: vi.fn(),
    };

    const recompileSpy = vi.fn().mockImplementation(async (updatedBp: EditBlueprint) => ({
      ...initialProjects,
      vertical: makeMockProject("9x16", tmpDir, updatedBp),
      landscape: makeMockProject("16x9", tmpDir, updatedBp),
    }));

    const applyPatchSpy = vi.fn().mockImplementation((orig: EditBlueprint, p: BlueprintPatch) => ({
      ...orig,
      narrativeGoal: `${orig.narrativeGoal} [patched: ${p.rationale}]`,
    }));

    const result = await runCriticRepairLoop({
      config,
      director,
      blueprint: bp,
      projects: initialProjects,
      ossRunner,
      recompile: recompileSpy,
      applyPatch: applyPatchSpy,
      decisionClient: mockClient,
    });

    expect(result.passed).toBe(true);
    expect(result.iterationsRun).toBe(2);
    expect(director.diagnoseAndPatch).toHaveBeenCalledTimes(1);
    expect(applyPatchSpy).toHaveBeenCalledTimes(1);
    expect(recompileSpy).toHaveBeenCalledTimes(1);
    // 16x9 passed on iter-0 so iter-1 only re-evaluated 9x16 (3 total evaluations, not 4)
    expect(ossRunner.lint).toHaveBeenCalledTimes(3);
    expect(ossRunner.check).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ safeZone: "standard", samples: 5 }),
    );
    expect(result.vertical.repairHistory).toHaveLength(2);
    expect(result.vertical.repairHistory[0]?.passed).toBe(false);
    expect(result.vertical.repairHistory[0]?.patchApplied?.rationale).toBe(patch.rationale);
    expect(result.vertical.repairHistory[1]?.passed).toBe(true);
    expect(result.landscape.repairHistory).toHaveLength(1);
    expect(result.landscape.repairHistory[0]?.passed).toBe(true);
  });
});

describe("Real FFmpeg 2-Pass -14 LUFS Mastering, Post-Verify & Publish Bundle", () => {
  let tmpDir: string;
  let rawVideoPath: string;
  let blackVideoPath: string;
  let thumb9x16Src: string;
  let thumb16x9Src: string;

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "aivis-publish-test-"));
    rawVideoPath = path.join(tmpDir, "synthetic_raw.mp4");
    blackVideoPath = path.join(tmpDir, "synthetic_black.mp4");
    thumb9x16Src = path.join(tmpDir, "thumb_9x16_src.png");
    thumb16x9Src = path.join(tmpDir, "thumb_16x9_src.png");

    const pngBuf = Buffer.from(TINY_PNG_BASE64, "base64");
    await writeFile(thumb9x16Src, pngBuf);
    await writeFile(thumb16x9Src, pngBuf);

    // Synthesize a 4s 640x360 colorful test video with quiet (-26 dB) 440Hz audio
    await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=640x360:rate=30:duration=4",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=4",
        "-af",
        "volume=-26dB",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        rawVideoPath,
      ],
      { windowsHide: true },
    );

    // Synthesize a 3s solid-black video to confirm blackdetect catches failures
    await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:size=640x360:rate=30:duration=3",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=3",
        "-af",
        "volume=-14dB",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        blackVideoPath,
      ],
      { windowsHide: true },
    );
  });

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("parseLoudnormJson extracts measurements from FFmpeg stderr", () => {
    const sampleStderr = `[Parsed_loudnorm_0 @ 0x1] {\n  "input_i" : "-24.50",\n  "input_tp" : "-12.10",\n  "input_lra" : "3.40",\n  "input_thresh" : "-35.00",\n  "output_i" : "-14.02",\n  "output_tp" : "-1.05",\n  "output_lra" : "3.20",\n  "output_thresh" : "-24.50",\n  "target_offset" : "0.12"\n}`;
    const parsed = parseLoudnormJson(sampleStderr);
    expect(parsed).not.toBeNull();
    expect(parsed?.inputI).toBe(-24.5);
    expect(parsed?.outputI).toBe(-14.02);
    expect(parsed?.targetOffset).toBe(0.12);
  });

  it("masters synthetic MP4 with 2-pass EBU R128 loudnorm to ~-14 LUFS and passes verifyRenderedVideo", async () => {
    const masteredPath = path.join(tmpDir, "mastered_16x9.mp4");
    const metrics = await masterVideoWithLoudnorm(rawVideoPath, masteredPath, {
      preferNvenc: false,
    });

    expect(existsSync(masteredPath)).toBe(true);
    expect(metrics.videoCodec).toBe("h264");
    expect(metrics.audioCodec).toBe("aac");
    expect(metrics.encoderUsed).toBe("libx264");
    expect(metrics.inputIntegratedLufs).toBeLessThan(-20);
    expect(metrics.outputIntegratedLufs).toBeGreaterThanOrEqual(-16.5);
    expect(metrics.outputIntegratedLufs).toBeLessThanOrEqual(-12.0);

    const report = await verifyRenderedVideo(masteredPath, {
      format: "16x9",
      width: 640,
      height: 360,
      minDurationSec: 3.5,
    });

    expect(report.passed).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.width).toBe(640);
    expect(report.height).toBe(360);
    expect(report.hasVideoStream).toBe(true);
    expect(report.hasAudioStream).toBe(true);
    expect(report.blackFrameRatio).toBeLessThan(0.08);
    expect(report.measuredIntegratedLufs).toBeGreaterThanOrEqual(-16.5);
    expect(report.measuredIntegratedLufs).toBeLessThanOrEqual(-12.0);

    // Verify all-black video fails post-verify
    const blackReport = await verifyRenderedVideo(blackVideoPath, {
      format: "16x9",
      width: 640,
      height: 360,
      minDurationSec: 2.5,
    });
    expect(blackReport.passed).toBe(false);
    expect(blackReport.blackFrameRatio).toBeGreaterThan(0.5);
    expect(blackReport.issues.some((i) => i.includes("Black frame ratio"))).toBe(true);

    // Assemble complete publish/ bundle
    const bp = makeMockBlueprint();
    const copy: PublishCopy = {
      youtubeTitle: "Zero-Second 1v4 Clutch — Ranked Highlight",
      shortsTitle: "One Smoke Turned This 1v4 Around #Shorts",
      tiktokCaption: "Would you have pushed through this smoke?",
      description: "Full breakdown of the final-round ranked clutch.",
      hashtags: ["gaming", "clutch", "#shorts"],
      chapters: [
        { timestampSec: 0, label: "Opening Ambush" },
        { timestampSec: 7, label: "Final 1v4 Clutch" },
      ],
      thumbnailHeadline: "1v4 IMPOSSIBLE CLUTCH",
    };

    const cleanLint: HyperFramesLintResult = {
      passed: true,
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      findings: [],
      rawOutput: "",
    };
    const cleanCheck: HyperFramesCheckResult = {
      passed: true,
      errorCount: 0,
      warningCount: 0,
      findings: [],
      rawOutput: "",
    };
    const passCritic = {
      format: "16x9" as const,
      passed: true,
      scores: {
        hookVisualImpact: 90,
        typographyLegibilityAndContrast: 88,
        safeZoneCompliance: 92,
        focalFramingAccuracy: 89,
        visualAestheticCohesion: 87,
        artifactAndClippingFree: 95,
        compositeScore: 90.1,
        meanConfidence: 0.9,
      },
      failingCriteria: [],
      notes: ["PASSED"],
      contactSheetPath: thumb16x9Src,
      framePaths: [thumb16x9Src],
    };

    const artifacts = await assemblePublishBundle({
      runId: "run-test-001",
      runDir: tmpDir,
      blueprint: bp,
      copy,
      hyperframesMode: "local",
      vertical: {
        finalVideoPath: masteredPath,
        thumbnailPath: thumb9x16Src,
        lint: cleanLint,
        check: cleanCheck,
        critic: { ...passCritic, format: "9x16" },
        repairHistory: [],
        mastering: metrics,
        postVerify: { ...report, format: "9x16" },
      },
      landscape: {
        finalVideoPath: masteredPath,
        thumbnailPath: thumb16x9Src,
        lint: cleanLint,
        check: cleanCheck,
        critic: passCritic,
        repairHistory: [],
        mastering: metrics,
        postVerify: report,
      },
    });

    expect(existsSync(artifacts.final9x16Path)).toBe(true);
    expect(existsSync(artifacts.final16x9Path)).toBe(true);
    expect(existsSync(artifacts.thumb9x16Path)).toBe(true);
    expect(existsSync(artifacts.thumb16x9Path)).toBe(true);
    expect(existsSync(artifacts.publishMarkdownPath)).toBe(true);
    expect(existsSync(artifacts.publishMetadataPath)).toBe(true);
    expect(existsSync(artifacts.qaCertificatePath)).toBe(true);

    const publishMd = await readFile(artifacts.publishMarkdownPath, "utf8");
    expect(publishMd).toContain("Zero-Second 1v4 Clutch");
    expect(publishMd).toContain("00:07 Final 1v4 Clutch");
    expect(publishMd).toContain("#gaming #clutch #shorts");
    expect(publishMd).toContain("HyperFrames Mode:");
    expect(publishMd).toContain("`local`");

    const qaCert = JSON.parse(await readFile(artifacts.qaCertificatePath, "utf8"));
    expect(qaCert.hyperframesMode).toBe("local");
    expect(qaCert.overallPassed).toBe(true);
    for (const subtitlesSrtPath of [undefined, "subtitles.srt"]) {
      const verticalOnly = formatPublishMarkdown({
        runId: "run-test-001",
        blueprint: bp,
        copy,
        qaCertificate: qaCert,
        subtitles: { subtitles9x16SrtPath: "subtitles_9x16.srt", subtitlesSrtPath },
      });
      expect(verticalOnly).toContain("subtitles_9x16.srt");
      expect(verticalOnly).not.toContain("Upload ");
    }
  });

  it("masters synthetic MP4 with streamCopyVideo=true using -c:v copy, normalizes audio to ~-14 LUFS, and passes verifyRenderedVideo", async () => {
    const masteredCopyPath = path.join(tmpDir, "mastered_16x9_copy.mp4");
    const metrics = await masterVideoWithLoudnorm(rawVideoPath, masteredCopyPath, {
      streamCopyVideo: true,
      preferNvenc: false,
    });

    expect(existsSync(masteredCopyPath)).toBe(true);
    expect(metrics.videoCodec).toBe("h264");
    expect(metrics.audioCodec).toBe("aac");
    expect(metrics.encoderUsed).toBe("copy");
    expect(metrics.inputIntegratedLufs).toBeLessThan(-20);
    expect(metrics.outputIntegratedLufs).toBeGreaterThanOrEqual(-16.5);
    expect(metrics.outputIntegratedLufs).toBeLessThanOrEqual(-12.0);

    const report = await verifyRenderedVideo(masteredCopyPath, {
      format: "16x9",
      width: 640,
      height: 360,
      minDurationSec: 3.5,
    });

    expect(report.passed).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.width).toBe(640);
    expect(report.height).toBe(360);
    expect(report.hasVideoStream).toBe(true);
    expect(report.hasAudioStream).toBe(true);
    expect(report.blackFrameRatio).toBeLessThan(0.08);
    expect(report.measuredIntegratedLufs).toBeGreaterThanOrEqual(-16.5);
    expect(report.measuredIntegratedLufs).toBeLessThanOrEqual(-12.0);
  });
});
