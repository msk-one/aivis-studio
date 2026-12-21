import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadValidatedManifestBundle } from "../src/aivis/bridge.js";
import { selectVarietyBalancedClips } from "../src/aivis/variety.js";
import { loadStudioConfig } from "../src/config.js";
import {
  evaluateSnapshotsWithDecision1,
  type DecisionClientLike,
} from "../src/critic/index.js";
import {
  ASTRA_API_MODEL,
  CARBON_API_MODEL,
  CRITIC_EVALUATION_JSON_SCHEMA,
  FABLE_API_MODEL,
  AstraStudioDirector,
  CarbonStudioDirector,
  ClaudeSubscriptionDirector,
  CodexSubscriptionDirector,
  FableStudioDirector,
  buildPlanEditPrompt,
  buildPublishCopyPrompt,
  createStudioDirector,
  prepareClipMediaPreps,
  probeClaudeSubscription,
  probeCodexSubscription,
  sanitizeAndValidateBlueprint,
  type AstraClientLike,
  type CarbonClientLike,
  type FableClientLike,
  type SubscriptionSubprocessRequest,
  type SubscriptionSubprocessRunner,
} from "../src/directors/index.js";
import {
  discoverHighPerformingYouTubeVideos,
  measureReferenceVideoGrammar,
  parseViewCountText,
} from "../src/research/index.js";
import type {
  BrandStyleKit,
  CatalogClip,
  CompiledProjectInfo,
  CriticEvaluation,
  DirectorPlanInput,
  EditBlueprint,
  HyperFramesCheckResult,
  HyperFramesLintResult,
  SnapshotCaptureResult,
  Stage1Manifest,
  TopicViralPlaybook,
} from "../src/types/core.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

// 1x1 transparent PNG bytes for fixture filmstrips and QA snapshots
const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createFixturePlanInput(): { input: DirectorPlanInput; snapshotPath: string } {
  const workDir = makeTempDir("aivis-director-test-");
  const clip1Path = path.join(workDir, "clip_001.mp4");
  const clip2Path = path.join(workDir, "clip_002.mp4");
  const strip1Path = path.join(workDir, "clip_001_filmstrip.png");
  const strip2Path = path.join(workDir, "clip_002_filmstrip.png");
  const snapshotPath = path.join(workDir, "qa_contact_sheet.png");

  fs.writeFileSync(clip1Path, Buffer.from("fake-mp4-clip-1"));
  fs.writeFileSync(clip2Path, Buffer.from("fake-mp4-clip-2"));
  fs.writeFileSync(strip1Path, TINY_PNG_BYTES);
  fs.writeFileSync(strip2Path, TINY_PNG_BYTES);
  fs.writeFileSync(snapshotPath, TINY_PNG_BYTES);

  const manifest: Stage1Manifest = {
    schema_version: "1.0.0",
    run_id: "run_fixture",
    created_at_utc: "2026-12-16T00:00:00Z",
    drive_root_folder_id: "folder_123",
    scenario_prompt: "High-retention viral gaming showcase",
    deep_scan_used: false,
    total_source_videos: 2,
    all_videos_verified_100_percent: true,
    clips: [
      {
        clip_id: "clip_001",
        rank: 1,
        source_file_id: "file_1",
        source_filename: "sandbox_1.mp4",
        source_subfolder: "creator_alpha",
        source_relative_path: "creator_alpha/sandbox_1.mp4",
        detected_game_title: "Sandbox Horizons",
        clip_relpath: "clip_001.mp4",
        source_cut_start_sec: 10,
        source_action_start_sec: 10.5,
        source_peak_sec: 13.5,
        source_action_end_sec: 17.5,
        source_cut_end_sec: 18,
        clip_duration_sec: 8.0,
        handle_pre_sec: 0.5,
        handle_post_sec: 0.5,
        in_clip_action_start_sec: 0.5,
        in_clip_peak_sec: 3.5,
        in_clip_action_end_sec: 7.5,
        headline: "Box-Selecting an Entire Castle",
        visual_description: "Aerial reveal of moving a 29-piece castle",
        scenario_fit_rationale: "Instant visual hook",
        editorial_hook_tags: ["creative_build", "dramatic_reveal"],
        pacing_curve: "Fast ascent into big reveal",
        transcript: [],
        notable_sound_cues: ["Keyboard taps"],
        continuity_tags: { game_title: "Sandbox Horizons" },
        focal_region_9x16: {
          center_x_norm: 0.62,
          center_y_norm: 0.5,
          recommended_crop_width_norm: 0.54,
          has_facecam: false,
          facecam_box_norm: null,
          critical_hud_notes: "Left sidebar visible",
          reframing_advice: "Crop right-of-center",
        },
        audio_tracks: [
          { track_order: 0, inferred_role: "mixed", codec: "aac", channels: 2, stem_relpath: null },
        ],
        scores: {
          composite_score: 84,
          scenario_relevance: 88,
          virality_potential: 82,
          hook_strength_first_2s: 85,
          visual_clarity: 86,
          audio_reaction_energy: 40,
          mean_confidence: 0.85,
        },
        source_verified_complete: true,
      },
      {
        clip_id: "clip_002",
        rank: 2,
        source_file_id: "file_2",
        source_filename: "sandbox_2.mp4",
        source_subfolder: "creator_beta",
        source_relative_path: "creator_beta/sandbox_2.mp4",
        detected_game_title: "Sandbox Horizons",
        clip_relpath: "clip_002.mp4",
        source_cut_start_sec: 1,
        source_action_start_sec: 1.5,
        source_peak_sec: 7.0,
        source_action_end_sec: 11.5,
        source_cut_end_sec: 12.0,
        clip_duration_sec: 11.0,
        handle_pre_sec: 0.5,
        handle_post_sec: 0.5,
        in_clip_action_start_sec: 0.5,
        in_clip_peak_sec: 6.0,
        in_clip_action_end_sec: 10.5,
        headline: "Volcanic Spire Ignition",
        visual_description: "Magma spire ignites in twilight",
        scenario_fit_rationale: "Dramatic payoff",
        editorial_hook_tags: ["cinematic_moment"],
        pacing_curve: "Smooth buildup to ignition",
        transcript: [],
        notable_sound_cues: ["Orchestral swell"],
        continuity_tags: { game_title: "Sandbox Horizons" },
        focal_region_9x16: {
          center_x_norm: 0.53,
          center_y_norm: 0.48,
          recommended_crop_width_norm: 0.35,
          has_facecam: false,
          facecam_box_norm: null,
          critical_hud_notes: "Top compass",
          reframing_advice: "Center crop",
        },
        audio_tracks: [
          { track_order: 0, inferred_role: "mixed", codec: "aac", channels: 2, stem_relpath: null },
        ],
        scores: {
          composite_score: 79,
          scenario_relevance: 85,
          virality_potential: 76,
          hook_strength_first_2s: 78,
          visual_clarity: 84,
          audio_reaction_energy: 35,
          mean_confidence: 0.82,
        },
        source_verified_complete: true,
      },
    ],
  };

  const input: DirectorPlanInput = {
    scenarioPrompt: "High-retention viral gaming showcase",
    manifest,
    resolvedClipPaths: {
      clip_001: clip1Path,
      clip_002: clip2Path,
    },
    clipPreps: [
      {
        clipId: "clip_001",
        clipPath: clip1Path,
        durationSec: 8.0,
        width: 1920,
        height: 1080,
        fps: 60,
        hasAudio: true,
        filmstripPath: strip1Path,
        rmsEnvelopeSummary: "audio=present mean=-21.0dB peak=-3.2dB active_windows=0.0-7.8s",
      },
      {
        clipId: "clip_002",
        clipPath: clip2Path,
        durationSec: 11.0,
        width: 1920,
        height: 1080,
        fps: 60,
        hasAudio: true,
        filmstripPath: strip2Path,
        rmsEnvelopeSummary: "audio=present mean=-19.4dB peak=-2.0dB active_windows=0.2-10.8s",
      },
    ],
    maxClips: 6,
    targetDurationSec: 32,
    fps: 60,
    workDir,
  };

  return { input, snapshotPath };
}

function createSampleRawBlueprintJson(overrides: Partial<EditBlueprint> = {}): Record<string, unknown> {
  return {
    schemaVersion: "1.0.0",
    title: "Castle Lift to Magma Spire",
    hookOneLiner: "Watch an entire fortress move across the sky.",
    narrativeGoal: "Fast-paced viral sandbox showcase.",
    directorModel: "gemini-4-carbon",
    fps: 60,
    targetDurationSec: 32,
    theme: {
      groundHex: "#0b0d13",
      surfaceHex: "#151a26",
      inkHex: "#f8fafc",
      accentHex: "#ff4d2e",
      accentBrightHex: "#ffb703",
      displayFont: "Anton",
      bodyFont: "Inter",
      captionStyle: "pill_karaoke",
      vignetteOpacity: 0.25,
      grainOpacity: 0.05,
    },
    useVoiceover: true,
    voiceName: "Kore",
    useBgm: true,
    bgmPrompt: "Cinematic synth trap with punchy sub bass",
    bgmTargetBpm: 136,
    bgmBaseVolume: 0.22,
    useGraphicOverlays: false,
    scenes: [
      {
        sceneId: "scene_01",
        clipId: "clip_001",
        trimStartSec: 0.5,
        // Intentionally overlong (20s > 7.5s available) to verify clamping!
        durationSec: 20.0,
        playbackRate: 1.0,
        peakOffsetInSceneSec: 12.0,
        beatLabel: "Castle Slide Hook",
        // Intentionally invalid facecam_split on non-facecam clip to verify fallback to focal_crop!
        verticalMode: "facecam_split",
        focalCenterXNorm: 0.62,
        focalCenterYNorm: 0.5,
        peakPunchZoom: 1.12,
        gameplayVolume: 0.85,
        transitionOut: {
          shader: "whip-pan",
          durationSec: 0.45,
          sfx: "whoosh_fast",
        },
        peakSfx: "impact_sub_drop",
      },
      {
        sceneId: "scene_02",
        clipId: "clip_002",
        trimStartSec: 0.5,
        durationSec: 6.0,
        playbackRate: 1.0,
        peakOffsetInSceneSec: 4.0,
        beatLabel: "Volcanic Spire Payoff",
        verticalMode: "focal_crop",
        focalCenterXNorm: 0.53,
        focalCenterYNorm: 0.48,
        peakPunchZoom: 1.1,
        gameplayVolume: 0.9,
        // Final scene intentionally set to non-"none" to verify sanitizer forces "none"!
        transitionOut: {
          shader: "glitch",
          durationSec: 0.5,
          sfx: "glitch_burst",
        },
        peakSfx: "ui_pop",
      },
    ],
    voiceoverSegments: [
      {
        id: "vo_01",
        sceneIndex: 0,
        offsetInSceneSec: 0.1,
        text: "He just moved an entire castle in one drag.",
        stylePrompt: "Hype creator narration",
        voiceName: "Kore",
      },
    ],
    heroOverlays: [
      {
        id: "ov_01",
        sceneIndex: 0,
        startInSceneSec: 0.0,
        durationSec: 2.5,
        position: "top_safe",
        eyebrow: "SANDBOX",
        headline: "29-PIECE CASTLE MOVED",
        entranceAnimation: "slam",
      },
    ],
    graphicBadges: [],
    outroCta: {
      headline: "FOLLOW FOR MORE",
      subtext: "Drop your wildest build below",
      durationSec: 2.0,
    },
    briefMarkdown: "# Brief\nHook fast with the castle drag.",
    storyboardMarkdown: "# Storyboard\n1. Castle drag 2. Spire ignition.",
    scriptMarkdown: "# Script\nHe just moved an entire castle.",
    ...overrides,
  };
}

function createFixtureQaInputs(): {
  lintResult: HyperFramesLintResult;
  checkResult: HyperFramesCheckResult;
  criticEval: CriticEvaluation;
} {
  return {
    lintResult: {
      passed: true,
      errorCount: 0,
      warningCount: 1,
      infoCount: 0,
      findings: [{ rule: "headline-contrast", severity: "warning", message: "Add scrim behind top text" }],
      rawOutput: "1 warning",
    },
    checkResult: {
      passed: true,
      errorCount: 0,
      warningCount: 0,
      findings: [],
      rawOutput: "ok",
    },
    criticEval: {
      format: "9x16",
      passed: false,
      scores: {
        hookVisualImpact: 86,
        typographyLegibilityAndContrast: 70,
        safeZoneCompliance: 72,
        focalFramingAccuracy: 84,
        visualAestheticCohesion: 85,
        artifactAndClippingFree: 90,
        compositeScore: 80.2,
        meanConfidence: 0.88,
      },
      failingCriteria: ["typographyLegibilityAndContrast", "safeZoneCompliance"],
      notes: ["Headline collides near top rail; add darker scrim."],
      contactSheetPath: "sheet.png",
      framePaths: ["f0.png"],
    },
  };
}

describe("CarbonStudioDirector (gemini-4-carbon)", () => {
  it("uses interactions.create with thinking_level=high, polls/cleans uploaded files, clamps timings, and patches", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const calls: Array<Record<string, unknown>> = [];

    const mockClient: CarbonClientLike = {
      interactions: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          calls.push(params);
          if (calls.length === 1) {
            return {
              id: "int_001",
              outputs: [{ type: "text", text: JSON.stringify(createSampleRawBlueprintJson()) }],
            };
          }
          if (calls.length === 2) {
            return {
              id: "int_002",
              outputs: [
                {
                  type: "text",
                  text: JSON.stringify({
                    rationale: "Increase scrim and move headline cleanly into center_safe.",
                    overlayScrimOpacity: 0.55,
                    sceneOverrides: [
                      { sceneId: "scene_01", verticalMode: "cinema_hud_card" },
                      { sceneId: "nonexistent_scene", verticalMode: "focal_crop" },
                    ],
                    overlayOverrides: [{ id: "ov_01", position: "center_safe" }],
                  }),
                },
              ],
            };
          }
          return {
            id: "int_003",
            outputs: [
              {
                type: "text",
                text: JSON.stringify({
                  youtubeTitle: "He Moved an Entire Castle in One Click!",
                  shortsTitle: "Wait For The Castle Drag",
                  tiktokCaption: "Would you build this fortress?",
                  description: "Full sandbox highlight edit.",
                  hashtags: ["gaming", "#sandbox"],
                  chapters: [{ timestampSec: 0, label: "Castle Hook" }],
                  thumbnailHeadline: "MOVED A CASTLE",
                }),
              },
            ],
          };
        }),
      },
      files: {
        upload: vi.fn(async () => ({
          name: "files/clip_001",
          uri: "https://generativelanguage.googleapis.com/v1beta/files/clip_001",
          state: "PROCESSING",
        })),
        get: vi.fn(async () => ({
          name: "files/clip_001",
          uri: "https://generativelanguage.googleapis.com/v1beta/files/clip_001",
          state: "ACTIVE",
        })),
        delete: vi.fn(async () => ({})),
      },
    };

    const config = loadStudioConfig({ directorModel: "gemini-4-carbon" });
    const director = createStudioDirector(config, {
      carbonClient: mockClient,
      uploadClips: true,
      maxUploadedClips: 1,
      filePollIntervalMs: 10,
    });

    const bp = await director.planEdit(input);

    expect(director.modelId).toBe("gemini-4-carbon");
    expect(calls[0]?.model).toBe(CARBON_API_MODEL);
    expect((calls[0]?.generation_config as Record<string, unknown>)?.thinking_level).toBe("high");
    expect((calls[0]?.generation_config as Record<string, unknown>)?.thinking_level).not.toBe("xhigh");
    expect((calls[0]?.response_format as Record<string, unknown>)?.mime_type).toBe("application/json");
    expect(mockClient.files.upload).toHaveBeenCalledTimes(1);
    expect(mockClient.files.get).toHaveBeenCalledTimes(1);
    expect(mockClient.files.delete).toHaveBeenCalledTimes(1);

    // Timing & framing sanitization verified!
    expect(bp.scenes[0]?.durationSec).toBeLessThanOrEqual(7.5);
    expect(bp.scenes[0]?.peakOffsetInSceneSec).toBeLessThan(bp.scenes[0]!.durationSec);
    expect(bp.scenes[0]?.verticalMode).toBe("focal_crop");
    expect(bp.scenes[1]?.transitionOut.shader).toBe("none");
    expect(bp.scenes[1]?.transitionOut.durationSec).toBe(0);

    const qa = createFixtureQaInputs();
    const patch = await director.diagnoseAndPatch({
      blueprint: bp,
      format: "9x16",
      ...qa,
      snapshotImagePaths: [snapshotPath],
      iteration: 1,
    });
    expect(calls[1]?.previous_interaction_id).toBe("int_001");
    expect(patch.sceneOverrides).toHaveLength(1);
    expect(patch.sceneOverrides?.[0]?.sceneId).toBe("scene_01");

    const copy = await director.generatePublishCopy({ blueprint: bp, manifest: input.manifest });
    expect(copy.hashtags).toEqual(["#gaming", "#sandbox"]);
  });
});

describe("AstraStudioDirector (gpt-6.3-astra)", () => {
  it("uses responses.create with server video_read tool, uploads user_data videos, attaches input_video_reference & cleans up", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const calls: Array<Record<string, unknown>> = [];

    const mockClient: AstraClientLike = {
      responses: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          calls.push(params);
          if (calls.length === 1) {
            return {
              id: "resp_001",
              output_text: JSON.stringify(createSampleRawBlueprintJson({ directorModel: "astra-6.3" })),
            };
          }
          if (calls.length === 2) {
            return {
              id: "resp_002",
              output_text: JSON.stringify({
                rationale: "Tighten caption scale and raise bottom margin.",
                captionScaleMultiplier: 0.92,
                captionBottomOffsetDeltaPx: -36,
              }),
            };
          }
          return {
            id: "resp_003",
            output_text: JSON.stringify({
              youtubeTitle: "Castle Moving Glitch or Genius?",
              shortsTitle: "Castle Moved Instantly",
              tiktokCaption: "Watch till the spire ignites!",
              description: "Sandbox Horizons highlights.",
              hashtags: ["#sandbox", "#shorts"],
              chapters: [{ timestampSec: 0, label: "Opening Hook" }],
              thumbnailHeadline: "CASTLE MOVED",
            }),
          };
        }),
      },
      files: {
        create: vi.fn(async () => ({ id: "file_astra_001" })),
        delete: vi.fn(async () => ({ deleted: true })),
      },
    };

    const config = loadStudioConfig({ directorModel: "astra-6.3" });
    const director = createStudioDirector(config, {
      astraClient: mockClient,
      uploadClips: true,
      maxUploadedClips: 1,
    });

    const bp = await director.planEdit(input);

    expect(director.modelId).toBe("astra-6.3");
    expect(bp.directorModel).toBe("astra-6.3");
    expect(calls[0]?.model).toBe(ASTRA_API_MODEL);
    expect(calls[0]?.tools).toEqual([{ type: "video_read", execution: "server" }]);
    expect(calls[0]?.reasoning).toEqual({ effort: "medium" });
    expect(calls[0]?.service_tier).toBeUndefined();
    expect(mockClient.files.create).toHaveBeenCalledTimes(1);
    expect(mockClient.files.delete).toHaveBeenCalledWith("file_astra_001");

    const userMsg = (calls[0]?.input as Array<{ content: Array<Record<string, unknown>> }>)[0]!;
    expect(
      userMsg.content.some(
        (b) => b.type === "input_video_reference" && b.execution === "server" && b.file_id === "file_astra_001",
      ),
    ).toBe(true);
    expect(userMsg.content.some((b) => b.type === "input_image")).toBe(true);

    const qa = createFixtureQaInputs();
    const patch = await director.diagnoseAndPatch({
      blueprint: bp,
      format: "9x16",
      ...qa,
      snapshotImagePaths: [snapshotPath],
      iteration: 1,
    });
    expect(calls[1]?.previous_response_id).toBe("resp_001");
    expect(calls[1]?.reasoning).toEqual({ effort: "medium" });
    expect(patch.captionScaleMultiplier).toBe(0.92);

    const copy = await director.generatePublishCopy({ blueprint: bp, manifest: input.manifest });
    expect(calls[2]?.reasoning).toEqual({ effort: "low" });
    expect(copy.youtubeTitle).toContain("Castle");
  });
});

describe("FableStudioDirector (claude-fable-5-2)", () => {
  it("omits temperature/top_p/top_k, uses adaptive thinking + xhigh effort, and preserves thinking blocks verbatim across 2 repair turns", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const capturedRequests: Array<Record<string, unknown>> = [];

    const turn1Thinking = {
      type: "thinking",
      thinking: "Analyzing 5-frame filmstrips and RMS audio envelopes for scene ordering...",
      signature: "sig_turn_1_opaque_abc123",
    };
    const turn1Redacted = {
      type: "redacted_thinking",
      data: "opaque_encrypted_blob_turn_1",
    };

    const turn2Thinking = {
      type: "thinking",
      thinking: "Inspecting QA contact sheet iter 1: top headline needs contrast scrim...",
      signature: "sig_turn_2_opaque_def456",
    };

    const turn3Thinking = {
      type: "thinking",
      thinking: "Inspecting QA contact sheet iter 2: shifting caption offset safely...",
      signature: "sig_turn_3_opaque_ghi789",
    };

    const mockClient: FableClientLike = {
      messages: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          // Deep snapshot request at call time to prove zero mutation
          capturedRequests.push(JSON.parse(JSON.stringify(params)));

          if (capturedRequests.length === 1) {
            return {
              id: "msg_1",
              content: [
                turn1Thinking,
                turn1Redacted,
                {
                  type: "text",
                  text: JSON.stringify(createSampleRawBlueprintJson({ directorModel: "fable-5.2" })),
                },
              ],
            };
          }
          if (capturedRequests.length === 2) {
            return {
              id: "msg_2",
              content: [
                turn2Thinking,
                {
                  type: "text",
                  text: JSON.stringify({
                    rationale: "Iter 1: add scrim behind top headline.",
                    overlayScrimOpacity: 0.52,
                  }),
                },
              ],
            };
          }
          if (capturedRequests.length === 3) {
            return {
              id: "msg_3",
              content: [
                turn3Thinking,
                {
                  type: "text",
                  text: JSON.stringify({
                    rationale: "Iter 2: shift caption higher out of TikTok bottom bar.",
                    captionBottomOffsetDeltaPx: -48,
                  }),
                },
              ],
            };
          }
          return {
            id: "msg_4",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  youtubeTitle: "He Dragged an Entire Castle!",
                  shortsTitle: "Watch This Castle Move",
                  tiktokCaption: "Best sandbox edit ever.",
                  description: "Sandbox Horizons montage.",
                  hashtags: ["#gaming", "#sandboxhorizons"],
                  chapters: [{ timestampSec: 0, label: "Hook" }],
                  thumbnailHeadline: "CASTLE DRAG",
                }),
              },
            ],
          };
        }),
      },
    };

    const config = loadStudioConfig({ directorModel: "fable-5.2" });
    const director = createStudioDirector(config, { fableClient: mockClient });
    expect(director).toBeInstanceOf(FableStudioDirector);

    // Turn 1: planEdit
    const bp = await director.planEdit(input);
    expect(bp.directorModel).toBe("fable-5.2");

    const req1 = capturedRequests[0]!;
    expect(req1.model).toBe(FABLE_API_MODEL);
    expect(req1.max_tokens).toBe(16384);
    expect(req1.thinking).toEqual({ type: "adaptive" });
    expect((req1.output_config as Record<string, unknown>)?.effort).toBe("high");
    expect((req1.output_config as Record<string, unknown>)?.format).toBeUndefined();
    // CRITICAL: temperature, top_p, top_k MUST be omitted!
    expect(req1.temperature).toBeUndefined();
    expect(req1.top_p).toBeUndefined();
    expect(req1.top_k).toBeUndefined();

    const req1Msgs = req1.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(req1Msgs).toHaveLength(1);
    expect(req1Msgs[0]?.content.some((b) => b.type === "image")).toBe(true);

    const qa = createFixtureQaInputs();

    // Turn 2: Repair iteration 1
    const patch1 = await director.diagnoseAndPatch({
      blueprint: bp,
      format: "9x16",
      ...qa,
      snapshotImagePaths: [snapshotPath],
      iteration: 1,
    });
    expect(patch1.overlayScrimOpacity).toBe(0.52);

    const req2Msgs = capturedRequests[1]!.messages as Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }>;
    expect(req2Msgs).toHaveLength(3); // [user_0, assistant_0, user_1]
    expect(req2Msgs[1]?.role).toBe("assistant");
    // Exact verbatim preservation of thinking & redacted_thinking blocks!
    expect(req2Msgs[1]?.content[0]).toEqual(turn1Thinking);
    expect(req2Msgs[1]?.content[1]).toEqual(turn1Redacted);

    // Turn 3: Repair iteration 2
    const patch2 = await director.diagnoseAndPatch({
      blueprint: bp,
      format: "9x16",
      ...qa,
      snapshotImagePaths: [snapshotPath],
      iteration: 2,
    });
    expect(patch2.captionBottomOffsetDeltaPx).toBe(-48);

    const req3Msgs = capturedRequests[2]!.messages as Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }>;
    expect(req3Msgs).toHaveLength(5); // [user_0, assistant_0, user_1, assistant_1, user_2]
    // Prefix [0..2] MUST remain byte-identical to req2Msgs!
    expect(req3Msgs.slice(0, 3)).toEqual(req2Msgs);
    // Assistant turn 1 thinking block preserved verbatim!
    expect(req3Msgs[3]?.role).toBe("assistant");
    expect(req3Msgs[3]?.content[0]).toEqual(turn2Thinking);

    // Final history contains 6 immutable messages (3 turns * 2)
    expect((director as FableStudioDirector).getConversationHistory()).toHaveLength(6);

    const copy = await director.generatePublishCopy({ blueprint: bp, manifest: input.manifest });
    expect(copy.thumbnailHeadline).toBe("CASTLE DRAG");
  });

  it("redacts API keys if an underlying SDK call throws an error containing the secret", async () => {
    const { input } = createFixturePlanInput();
    const leakedSecret = "sk-ant-secretkey1234567890abcdef";
    const failingClient: FableClientLike = {
      messages: {
        create: vi.fn(async () => {
          throw new Error(`HTTP 401 unauthorized for key ${leakedSecret}`);
        }),
      },
    };

    const director = new FableStudioDirector({
      apiKey: leakedSecret,
      client: failingClient,
    });

    await expect(director.planEdit(input)).rejects.toThrow(/REDACTED/);
    try {
      await director.planEdit(input);
    } catch (err) {
      expect(String(err)).not.toContain(leakedSecret);
    }
  });

  it("normalizes null/empty optional fields and out-of-range numeric values before Zod parsing", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const messyRaw = createSampleRawBlueprintJson({
      directorModel: "fable-5.2",
      voiceName: "",
      bgmTargetBpm: 0,
      bgmBaseVolume: 1.8,
      theme: {
        groundHex: "0b0",
        surfaceHex: "bad",
        inkHex: "#fff",
        accentHex: "#ff4d2e",
        accentBrightHex: "#ffb703",
        displayFont: "Anton",
        bodyFont: "Inter",
        captionStyle: "pill_karaoke",
        vignetteOpacity: 0.99,
        grainOpacity: 0.9,
      },
      heroOverlays: [
        {
          id: "ov_01",
          sceneIndex: 0,
          startInSceneSec: 0,
          durationSec: 2.5,
          position: "top_safe",
          eyebrow: null as unknown as string,
          headline: "CASTLE DRAG",
          subtext: "",
          badgeAssetId: "",
          customHtmlFragment: null as unknown as string,
          customCss: "",
          entranceAnimation: "slam",
        },
      ],
    });

    const mockClient: FableClientLike = {
      messages: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          const msgs = params.messages as Array<{ role: string }>;
          if (msgs.length === 1) {
            return {
              id: "msg_norm_1",
              content: [{ type: "text", text: JSON.stringify(messyRaw) }],
            };
          }
          return {
            id: "msg_norm_2",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  rationale: "Tighten scrim only.",
                  captionScaleMultiplier: null,
                  captionBottomOffsetDeltaPx: null,
                  overlayScrimOpacity: 0.99,
                  sceneOverrides: null,
                  overlayOverrides: [{ id: "ov_01", headline: "", subtext: null, durationSec: 2.0 }],
                }),
              },
            ],
          };
        }),
      },
    };

    const director = new FableStudioDirector({ client: mockClient });
    const bp = await director.planEdit(input);
    expect(bp.voiceName).toBe("River");
    expect(bp.bgmTargetBpm).toBe(60);
    expect(bp.bgmBaseVolume).toBe(1);
    expect(bp.theme.groundHex).toBe("#00bb00");
    expect(bp.theme.inkHex).toBe("#ffffff");
    expect(bp.theme.vignetteOpacity).toBe(0.85);
    expect(bp.theme.grainOpacity).toBe(0.35);
    expect(bp.heroOverlays[0]?.eyebrow).toBeUndefined();
    expect(bp.heroOverlays[0]?.badgeAssetId).toBeUndefined();

    const patch = await director.diagnoseAndPatch({
      blueprint: bp,
      format: "9x16",
      ...createFixtureQaInputs(),
      snapshotImagePaths: [snapshotPath],
      iteration: 1,
    });
    expect(patch.overlayScrimOpacity).toBe(0.95);
    expect(patch.captionScaleMultiplier).toBeUndefined();
    expect(patch.overlayOverrides?.[0]?.headline).toBeUndefined();
  });
});

function makeCriticFixture(input: DirectorPlanInput, snapshotPath: string): {
  blueprint: EditBlueprint;
  project: CompiledProjectInfo;
  snapshot: SnapshotCaptureResult;
} {
  const bp = createSampleRawBlueprintJson() as unknown as EditBlueprint;
  bp.scenes[0]!.durationSec = 6.0;
  bp.scenes[0]!.peakOffsetInSceneSec = 2.5;
  bp.scenes[0]!.verticalMode = "focal_crop";
  bp.scenes[1]!.transitionOut = { shader: "none", durationSec: 0, sfx: "none" };

  const project: CompiledProjectInfo = {
    format: "9x16",
    projectDir: path.join(input.workDir, "projects", "9x16"),
    indexHtmlPath: path.join(input.workDir, "projects", "9x16", "index.html"),
    hyperframesJsonPath: path.join(input.workDir, "projects", "9x16", "hyperframes.json"),
    width: 1080,
    height: 1920,
    fps: 60,
    totalDurationSec: 14.0,
    solvedScenes: [
      {
        sceneIndex: 0,
        scene: bp.scenes[0]!,
        clip: input.manifest.clips[0]!,
        clipPath: input.resolvedClipPaths.clip_001!,
        timelineStartSec: 0,
        timelineEndSec: 6.0,
        mediaStartSec: 0.5,
        elementDurationSec: 6.0,
        masterPeakSec: 2.5,
        transitionOut: null,
      },
    ],
    captionPages: [],
  };

  const snapshot: SnapshotCaptureResult = {
    timestampsSec: [0.5, 2.5, 5.5],
    framePaths: [snapshotPath],
    contactSheetPath: snapshotPath,
  };

  return { blueprint: bp, project, snapshot };
}

describe("Self-sufficient Visual Critic (evaluateSnapshots) across all 3 Directors & Decision1 fallback", () => {

  it("CarbonStudioDirector.evaluateSnapshots scores snapshots via interactions.create without mutating repair chain", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const { blueprint, project, snapshot } = makeCriticFixture(input, snapshotPath);
    const calls: Array<Record<string, unknown>> = [];

    const mockClient: CarbonClientLike = {
      interactions: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          calls.push(params);
          return {
            id: "int_eval_1",
            outputs: [
              {
                type: "text",
                text: JSON.stringify({
                  hookVisualImpact: 90,
                  typographyLegibilityAndContrast: 86,
                  safeZoneCompliance: 88,
                  focalFramingAccuracy: 84,
                  visualAestheticCohesion: 85,
                  artifactAndClippingFree: 92,
                  meanConfidence: 0.91,
                  notes: ["Frame 0 opens on bright aerial movement.", "Captions sit inside safe band."],
                }),
              },
            ],
          };
        }),
      },
      files: {
        upload: vi.fn(),
        get: vi.fn(),
        delete: vi.fn(),
      },
    };

    const config = loadStudioConfig({
      directorModel: "gemini-4-carbon",
      criticPassCompositeThreshold: 82,
      criticMinCriterionThreshold: 75,
    });
    const director = new CarbonStudioDirector({ client: mockClient });
    const evalRes = await director.evaluateSnapshots({
      format: "9x16",
      project,
      blueprint,
      snapshot,
      config,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.model).toBe(CARBON_API_MODEL);
    expect((calls[0]?.response_format as Record<string, unknown>)?.schema).toEqual(
      CRITIC_EVALUATION_JSON_SCHEMA,
    );
    const inputBlocks = calls[0]?.input as Array<Record<string, unknown>>;
    expect(inputBlocks.some((b) => b.type === "image" && b.mime_type === "image/png")).toBe(true);
    // Weighted composite = 90*0.2 + 86*0.2 + 88*0.18 + 84*0.16 + 85*0.13 + 92*0.13 = 87.5
    expect(evalRes.scores.compositeScore).toBe(87.5);
    expect(evalRes.passed).toBe(true);
    expect(evalRes.failingCriteria).toEqual([]);
  });

  it("AstraStudioDirector.evaluateSnapshots scores snapshots via responses.create with input_image data URLs and flags floor failures", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const { blueprint, project, snapshot } = makeCriticFixture(input, snapshotPath);
    const calls: Array<Record<string, unknown>> = [];

    const mockClient: AstraClientLike = {
      responses: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          calls.push(params);
          return {
            id: "resp_eval_1",
            output_text: JSON.stringify({
              hookVisualImpact: 92,
              typographyLegibilityAndContrast: 88,
              safeZoneCompliance: 68, // below 75 floor -> failingCriteria
              focalFramingAccuracy: 86,
              visualAestheticCohesion: 85,
              artifactAndClippingFree: 91,
              meanConfidence: 0.87,
              notes: ["Caption overlaps bottom engagement rail at 2.5s."],
            }),
          };
        }),
      },
      files: {
        create: vi.fn(),
        delete: vi.fn(),
      },
    };

    const config = loadStudioConfig({
      directorModel: "astra-6.3",
      criticPassCompositeThreshold: 82,
      criticMinCriterionThreshold: 75,
    });
    const director = new AstraStudioDirector({ client: mockClient });
    const evalRes = await director.evaluateSnapshots({
      format: "9x16",
      project,
      blueprint,
      snapshot,
      config,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.model).toBe(ASTRA_API_MODEL);
    expect(calls[0]?.reasoning).toEqual({ effort: "low" });
    expect(calls[0]?.service_tier).toBeUndefined();
    const userMsg = (calls[0]?.input as Array<{ content: Array<Record<string, unknown>> }>)[0]!;
    expect(
      userMsg.content.some(
        (b) =>
          b.type === "input_image" &&
          typeof b.image_url === "string" &&
          b.image_url.startsWith("data:image/png;base64,"),
      ),
    ).toBe(true);
    expect(evalRes.scores.compositeScore).toBeGreaterThanOrEqual(82);
    expect(evalRes.passed).toBe(false);
    expect(evalRes.failingCriteria).toEqual(["safe_zone_compliance"]);
  });

  it("FableStudioDirector.evaluateSnapshots runs stateless single-turn without mutating thinking history", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const { blueprint, project, snapshot } = makeCriticFixture(input, snapshotPath);
    const calls: Array<Record<string, unknown>> = [];

    const mockClient: FableClientLike = {
      messages: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          calls.push(JSON.parse(JSON.stringify(params)));
          return {
            id: "msg_eval_1",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  hookVisualImpact: 88,
                  typographyLegibilityAndContrast: 84,
                  safeZoneCompliance: 90,
                  focalFramingAccuracy: 85,
                  visualAestheticCohesion: 86,
                  artifactAndClippingFree: 92,
                  meanConfidence: 0.89,
                  notes: ["Balanced framing and clean typography."],
                }),
              },
            ],
          };
        }),
      },
    };

    const config = loadStudioConfig({
      directorModel: "fable-5.2",
      criticPassCompositeThreshold: 82,
      criticMinCriterionThreshold: 75,
    });
    const director = new FableStudioDirector({ client: mockClient });
    expect(director.getConversationHistory()).toHaveLength(0);

    const evalRes = await director.evaluateSnapshots({
      format: "9x16",
      project,
      blueprint,
      snapshot,
      config,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.model).toBe(FABLE_API_MODEL);
    expect(calls[0]?.temperature).toBeUndefined();
    expect(calls[0]?.top_p).toBeUndefined();
    expect(calls[0]?.top_k).toBeUndefined();
    const msgs = calls[0]?.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.content.some((b) => b.type === "image")).toBe(true);
    // Stateless: conversation history stays untouched!
    expect(director.getConversationHistory()).toHaveLength(0);
    expect(evalRes.passed).toBe(true);
    expect(evalRes.scores.compositeScore).toBe(87.3);
  });

  it("evaluateSnapshotsWithDecision1 falls back to director.evaluateSnapshots when geminiApiKey is unset or Decision1 returns 402/403", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const { blueprint, project, snapshot } = makeCriticFixture(input, snapshotPath);

    const fableClient: FableClientLike = {
      messages: {
        create: vi.fn(async () => ({
          id: "msg_fallback",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                hookVisualImpact: 90,
                typographyLegibilityAndContrast: 88,
                safeZoneCompliance: 89,
                focalFramingAccuracy: 87,
                visualAestheticCohesion: 86,
                artifactAndClippingFree: 91,
                meanConfidence: 0.9,
                notes: ["Fallback director visual critic passed."],
              }),
            },
          ],
        })),
      },
    };
    const director = new FableStudioDirector({ client: fableClient });

    // Case 1: GEMINI_API_KEY unset -> routes straight to director.evaluateSnapshots
    const configNoGemini = loadStudioConfig({
      directorModel: "fable-5.2",
      geminiApiKey: "",
    });
    const evalNoKey = await evaluateSnapshotsWithDecision1({
      format: "9x16",
      project,
      blueprint,
      snapshot,
      config: configNoGemini,
      director,
    });
    expect(evalNoKey.passed).toBe(true);
    expect(fableClient.messages.create).toHaveBeenCalledTimes(1);

    // Case 2: gemini-decision-1 fails with 403 / billing error -> falls back to director.evaluateSnapshots
    const failingDecisionClient: DecisionClientLike = {
      decisions: {
        create: vi.fn(async () => {
          const err = new Error("HTTP 403 Forbidden: billing quota not enabled for gemini-decision-1");
          (err as unknown as Record<string, unknown>).status = 403;
          throw err;
        }),
      },
    };
    const configWithGemini = loadStudioConfig({
      directorModel: "fable-5.2",
      geminiApiKey: "AIzaSyDummyKey12345678901234567890",
    });
    const evalFallback = await evaluateSnapshotsWithDecision1({
      format: "9x16",
      project,
      blueprint,
      snapshot,
      config: configWithGemini,
      decisionClient: failingDecisionClient,
      director,
    });
    expect(failingDecisionClient.decisions.create).toHaveBeenCalledTimes(1);
    expect(fableClient.messages.create).toHaveBeenCalledTimes(2);
    expect(evalFallback.passed).toBe(true);
  });
});

describe("Factory validation & media-prep integration", () => {
  it("throws when required provider API key is missing in api-key auth mode and no mock client is passed", () => {
    expect(() =>
      createStudioDirector(
        loadStudioConfig({
          directorModel: "gemini-4-carbon",
          directorAuthMode: "api-key",
          geminiApiKey: "",
        }),
      ),
    ).toThrow(/GEMINI_API_KEY/);
    expect(() =>
      createStudioDirector(
        loadStudioConfig({
          directorModel: "astra-6.3",
          directorAuthMode: "api-key",
          openaiApiKey: "",
        }),
      ),
    ).toThrow(/OPENAI_API_KEY/);
    expect(() =>
      createStudioDirector(
        loadStudioConfig({
          directorModel: "fable-5.2",
          directorAuthMode: "api-key",
          anthropicApiKey: "",
        }),
      ),
    ).toThrow(/ANTHROPIC_API_KEY/);
  });

  it("extracts a real 5-frame filmstrip PNG and RMS summary from a real Stage 1 clip when present locally", async () => {
    const manifestPath =
      process.env.AIVIS_TEST_MANIFEST ??
      path.resolve(process.cwd(), "..", "aivis", "runs", "run_20261215_170507_07c596", "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      return;
    }

    const bundle = loadValidatedManifestBundle(manifestPath);
    const firstClip = bundle.manifest.clips[0]!;
    const workDir = makeTempDir("aivis-mediaprep-real-");

    const preps = await prepareClipMediaPreps(bundle, workDir, [firstClip.clip_id]);
    expect(preps).toHaveLength(1);

    const prep = preps[0]!;
    expect(prep.clipId).toBe(firstClip.clip_id);
    expect(prep.width).toBeGreaterThan(0);
    expect(prep.height).toBeGreaterThan(0);
    expect(prep.durationSec).toBeGreaterThan(0);
    expect(fs.existsSync(prep.filmstripPath)).toBe(true);
    // Verify valid PNG magic header
    const header = fs.readFileSync(prep.filmstripPath).subarray(0, 8);
    expect(header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(prep.rmsEnvelopeSummary).toMatch(/^audio=/);
  });
});

describe("Variety-balanced clip selection, research discovery, feature_box & playbook injection", () => {
  function makeSyntheticClip(
    id: string,
    rank: number,
    creator: string,
    fileId: string,
    composite: number,
    hook: number,
    pacing: string,
    tags: string[],
  ): CatalogClip {
    const { input } = createFixturePlanInput();
    const base = input.manifest.clips[0]!;
    return {
      ...base,
      clip_id: id,
      rank,
      source_subfolder: creator,
      source_file_id: fileId,
      source_filename: `${fileId}.mp4`,
      pacing_curve: pacing,
      editorial_hook_tags: tags,
      scores: {
        ...base.scores,
        composite_score: composite,
        hook_strength_first_2s: hook,
      },
    };
  }

  it("selectVarietyBalancedClips anchors on highest composite/hook blend, diversifies creators/VODs via MMR, and never drops clips when count <= limit", () => {
    const clips: CatalogClip[] = [
      makeSyntheticClip("c_a1", 1, "CreatorA", "vod_a1", 92, 90, "fast_cut", ["build", "reveal"]),
      makeSyntheticClip("c_a2", 2, "CreatorA", "vod_a1", 90, 88, "fast_cut", ["build", "reveal"]),
      makeSyntheticClip("c_a3", 3, "CreatorA", "vod_a2", 89, 86, "fast_cut", ["build"]),
      makeSyntheticClip("c_b1", 4, "CreatorB", "vod_b1", 84, 82, "slow_build", ["combat", "ignition"]),
      makeSyntheticClip("c_c1", 5, "CreatorC", "vod_c1", 81, 80, "escalating", ["physics", "chaos"]),
    ];

    const picked3 = selectVarietyBalancedClips(clips, 3);
    expect(picked3).toHaveLength(3);
    // Anchor #1 must be c_a1 (0.55*92 + 0.45*90 = 91.1)
    expect(picked3[0]?.clip_id).toBe("c_a1");
    // Picks 2 & 3 should diversify across CreatorB & CreatorC rather than taking CreatorA duplicates
    expect(new Set(picked3.map((c) => c.source_subfolder))).toEqual(
      new Set(["CreatorA", "CreatorB", "CreatorC"]),
    );

    // Determinism check
    expect(selectVarietyBalancedClips(clips, 3).map((c) => c.clip_id)).toEqual(
      picked3.map((c) => c.clip_id),
    );

    // Never drops clips when clips.length <= limit
    const pickedAll = selectVarietyBalancedClips(clips, 10);
    expect(pickedAll).toHaveLength(clips.length);
    expect(new Set(pickedAll.map((c) => c.clip_id))).toEqual(
      new Set(clips.map((c) => c.clip_id)),
    );
  });

  it("parseViewCountText accurately parses comma-formatted, K, M, and B view count strings", () => {
    expect(parseViewCountText("634,083 views")).toBe(634_083);
    expect(parseViewCountText("1.4M views")).toBe(1_400_000);
    expect(parseViewCountText("312K views")).toBe(312_000);
    expect(parseViewCountText("2.5B views")).toBe(2_500_000_000);
    expect(parseViewCountText("980 views")).toBe(980);
    expect(parseViewCountText("No views")).toBe(0);
    expect(parseViewCountText("")).toBe(0);
  });

  it("discoverHighPerformingYouTubeVideos extracts ytInitialData entries, enforces minViews, deduplicates, and sorts descending", async () => {
    const fakeYtData = {
      contents: {
        twoColumnSearchResultsRenderer: {
          primaryContents: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    contents: [
                      {
                        videoRenderer: {
                          videoId: "vid_low_01",
                          title: { runs: [{ text: "Small Clip" }] },
                          ownerText: { runs: [{ text: "SmallChan" }] },
                          viewCountText: { simpleText: "45,000 views" },
                          lengthText: { simpleText: "4:12" },
                        },
                      },
                      {
                        videoRenderer: {
                          videoId: "vid_hit_01",
                          title: { runs: [{ text: "Huge Mod Showcase" }] },
                          ownerText: { runs: [{ text: "MegaCreator" }] },
                          viewCountText: { simpleText: "634,083 views" },
                          lengthText: { simpleText: "8:20" },
                        },
                      },
                      {
                        reelItemRenderer: {
                          videoId: "vid_short_01",
                          headline: { simpleText: "Insane Castle Physics Short" },
                          viewCountText: { simpleText: "1.4M views" },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    };
    const fakeHtml = `<html><script>var ytInitialData = ${JSON.stringify(fakeYtData)};</script></html>`;
    const mockFetch = vi.fn(async () => ({
      ok: true,
      text: async () => fakeHtml,
      arrayBuffer: async () => new ArrayBuffer(0),
    })) as unknown as typeof fetch;

    const results = await discoverHighPerformingYouTubeVideos({
      topic: "Sandbox Horizons",
      minViews: 250_000,
      maxResults: 10,
      fetchImpl: mockFetch,
    });

    expect(results).toHaveLength(2);
    expect(results[0]?.videoId).toBe("vid_short_01");
    expect(results[0]?.viewCount).toBe(1_400_000);
    expect(results[0]?.isShort).toBe(true);
    expect(results[1]?.videoId).toBe("vid_hit_01");
    expect(results[1]?.viewCount).toBe(634_083);

    // Security regression: reject malicious traversal videoId values
    const evilYtData = {
      contents: {
        twoColumnSearchResultsRenderer: {
          primaryContents: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    contents: [
                      {
                        videoRenderer: {
                          videoId: "../../evil_escape",
                          title: { simpleText: "Traversal Attempt" },
                          viewCountText: { simpleText: "900,000 views" },
                          lengthText: { simpleText: "10:00" },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    };
    const evilFetch = vi.fn(async () => ({
      ok: true,
      text: async () => `<html><script>var ytInitialData = ${JSON.stringify(evilYtData)};</script></html>`,
      arrayBuffer: async () => new ArrayBuffer(0),
    })) as unknown as typeof fetch;
    const evilResults = await discoverHighPerformingYouTubeVideos({
      topic: "Sandbox Horizons",
      minViews: 250_000,
      fetchImpl: evilFetch,
    });
    expect(evilResults).toHaveLength(0);
  });

  it("measureReferenceVideoGrammar extracts probe, cuts, events, and look metrics gracefully", async () => {
    const mockRunner = {
      mode: "local" as const,
      runRaw: vi.fn(async (_cmd: string, args: string[]) => {
        const op = args[0];
        if (op === "probe") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ width: 1080, height: 1920, fps: 60, duration: 30 }),
            stderr: "",
          };
        }
        if (op === "cuts") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              cuts: [{ t: 2.0 }, { t: 5.0 }, { t: 9.0 }],
              shots: [{ seconds: 2.0 }, { seconds: 3.0 }, { seconds: 4.0 }, { seconds: 21.0 }],
            }),
            stderr: "",
          };
        }
        if (op === "events") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              events: [{ type: "cut", t: 0.4 }, { type: "appear", t: 1.2 }, { type: "cut", t: 2.0 }, { type: "cut", t: 5.0 }],
              sound: { bpm: 128 },
            }),
            stderr: "",
          };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ luma: 112.4, contrast: 58.1, saturation: 0.44, warmth: 12.5 }),
          stderr: "",
        };
      }),
      lint: vi.fn(),
      check: vi.fn(),
      snapshot: vi.fn(),
      render: vi.fn(),
      timeline: vi.fn(),
      doctor: vi.fn(),
    };

    const grammar = await measureReferenceVideoGrammar({
      videoPath: "ref_short.mp4",
      runner: mockRunner,
    });
    expect(grammar.width).toBe(1080);
    expect(grammar.height).toBe(1920);
    expect(grammar.cutCount).toBe(3);
    expect(grammar.cutsPerMinute).toBe(6);
    expect(grammar.medianShotDurationSec).toBe(3.5);
    expect(grammar.first3sEventCount).toBe(3);
    expect(grammar.lookSummary?.brightness).toBe(112.4);
    expect(grammar.notes.some((n) => n.includes("128 BPM"))).toBe(true);
  });

  it("normalizes feature_box overlays to top_right by default and preserves expanded overlay positions", () => {
    const { input } = createFixturePlanInput();
    const raw = createSampleRawBlueprintJson({
      heroOverlays: [
        {
          id: "ov_feature",
          sceneIndex: 0,
          startInSceneSec: 0.1,
          durationSec: 2.2,
          kind: "feature_box",
          position: "invalid_pos" as unknown as "top_right",
          eyebrow: "MOD FEATURE",
          headline: "MULTI-SELECT CASTLE DRAG",
          entranceAnimation: "slide_up",
        },
        {
          id: "ov_lower",
          sceneIndex: 1,
          startInSceneSec: 0.2,
          durationSec: 2.0,
          kind: "lower_third",
          position: "lower_left",
          headline: "CREATOR BUILD",
          entranceAnimation: "scale_pop",
        },
      ],
    });

    const bp = sanitizeAndValidateBlueprint(raw, input, "fable-5.2");
    expect(bp.heroOverlays[0]?.kind).toBe("feature_box");
    expect(bp.heroOverlays[0]?.position).toBe("top_right");
    expect(bp.heroOverlays[1]?.kind).toBe("lower_third");
    expect(bp.heroOverlays[1]?.position).toBe("lower_left");
  });

  it("injects BrandStyleKit, TopicViralPlaybook, VFX speed-ramp/shader steering, and titleFormulas into prompts", () => {
    const { input } = createFixturePlanInput();
    const brandKit: BrandStyleKit = {
      brandName: "Studio Dark Official",
      sourcePath: "/tmp/studio-dark",
      themeOverrides: {
        groundHex: "#090D16",
        accentHex: "#E8B931",
        displayFont: "Space Grotesk",
      },
      cssVariables: { "--brand-accent": "#E8B931" },
      customBrandCss: "",
      fonts: [],
      watermarkTag: "STUDIO",
      editorialGuidelines: "Keep warm gold accents crisp and preserve HUD readability.",
    };
    const viralPlaybook: TopicViralPlaybook = {
      schemaVersion: "1.0.0",
      topic: "Sandbox Horizons Multiplayer",
      minViews: 250_000,
      generatedAtUtc: "2026-12-16T00:00:00Z",
      directorModel: "fable-5.2",
      benchmarkVideos: [
        {
          videoId: "abc123",
          url: "https://www.youtube.com/watch?v=abc123",
          title: "Sandbox Multiplayer Changes Everything",
          channel: "TopCreator",
          viewCount: 820_000,
          viewCountText: "820K views",
          durationText: "10:15",
          isShort: false,
          whyItClicked: "Instant co-op chaos in Frame 0",
        },
      ],
      topChannels: [],
      platformGuidelines: {
        youtube16x9: ["Clean widescreen with .srt sidecars"],
        shorts9x16: ["Punch-zoom on 1.5s hook beat"],
        reddit: ["Lead with authentic co-op physics moment"],
      },
      directorDirectives: {
        recommendedTargetDurationSec: 42,
        idealSceneDurationRangeSec: [2.8, 5.5],
        minDistinctClipsRatio: 0.9,
        shaderTransitionRatio: 0.65,
        openingHookRule: "Open on co-op castle chaos at t=0.0s",
        featureBoxRule: "Use top_right feature_box for game mechanics",
        titleFormulas: ["Sandbox Multiplayer Just Broke Physics"],
      },
      summaryMarkdown: "# Playbook",
    };

    const planPrompt = buildPlanEditPrompt(
      { ...input, brandKit, viralPlaybook },
      "astra-6.3",
    );
    expect(planPrompt).toContain("BRAND STYLE KIT LOCKED: Studio Dark Official");
    expect(planPrompt).toContain("accentHex=#E8B931");
    expect(planPrompt).toContain("warm gold accents crisp");
    expect(planPrompt).toContain('VIRAL TOPIC PLAYBOOK ("Sandbox Horizons Multiplayer"');
    expect(planPrompt).toContain("Clean widescreen with .srt sidecars");
    expect(planPrompt).toContain("Punch-zoom on 1.5s hook beat");
    expect(planPrompt).toContain('kind: "feature_box"');
    expect(planPrompt).toContain('position: "top_right"');
    expect(planPrompt).toContain("DO NOT reuse the same `clipId`");

    const bp = sanitizeAndValidateBlueprint(createSampleRawBlueprintJson(), input, "fable-5.2");
    const copyPrompt = buildPublishCopyPrompt({
      blueprint: bp,
      manifest: input.manifest,
      viralPlaybook,
    });
    expect(copyPrompt).toContain("Sandbox Multiplayer Just Broke Physics");
  });
});

describe("BYO-Subscription Directors (codex & claude CLIs)", () => {
  it("probes claude & codex subscription status while strictly dropping email, orgId, orgName, and configDirectory PII", async () => {
    const claudeCalls: SubscriptionSubprocessRequest[] = [];
    const claudeRunner: SubscriptionSubprocessRunner = async (req) => {
      claudeCalls.push(req);
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          loggedIn: true,
          authMethod: "claude.ai",
          subscriptionType: "max",
          email: "secret.creator@example.com",
          orgId: "org_01SECRETORGID",
          orgName: "Secret Creator Studio",
          configDirectory: "/Users/secretuser/.claude",
        }),
        stderr: "",
      };
    };

    const claudeProbe = await probeClaudeSubscription({ runner: claudeRunner });
    expect(claudeProbe.installed).toBe(true);
    expect(claudeProbe.loggedIn).toBe(true);
    expect(claudeProbe.authMethod).toBe("claude.ai");
    expect(claudeProbe.subscriptionType).toBe("max");
    expect(claudeCalls[0]?.env.ANTHROPIC_API_KEY).toBeUndefined();

    const claudeJson = JSON.stringify(claudeProbe);
    expect(claudeJson).not.toContain("secret.creator@example.com");
    expect(claudeJson).not.toContain("org_01SECRETORGID");
    expect(claudeJson).not.toContain("Secret Creator Studio");
    expect(claudeJson).not.toContain("/Users/secretuser/.claude");

    const codexCalls: SubscriptionSubprocessRequest[] = [];
    const codexRunner: SubscriptionSubprocessRunner = async (req) => {
      codexCalls.push(req);
      return {
        exitCode: 0,
        stdout: "",
        stderr: "Logged in using ChatGPT (account: personal.codex@example.org)",
      };
    };

    const codexProbe = await probeCodexSubscription({ runner: codexRunner });
    expect(codexProbe.installed).toBe(true);
    expect(codexProbe.loggedIn).toBe(true);
    expect(codexProbe.authMethod).toBe("chatgpt");
    expect(codexCalls[0]?.env.OPENAI_API_KEY).toBeUndefined();
    expect(codexCalls[0]?.env.CODEX_API_KEY).toBeUndefined();
    expect(JSON.stringify(codexProbe)).not.toContain("personal.codex@example.org");
  });

  it("CodexSubscriptionDirector runs read-only ephemeral codex exec with strict schema and stripped API keys", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const calls: SubscriptionSubprocessRequest[] = [];

    const mockRunner: SubscriptionSubprocessRunner = async (req) => {
      calls.push(req);
      const outIdx = req.args.indexOf("-o");
      const outPath = outIdx >= 0 ? req.args[outIdx + 1] : undefined;

      let payload: unknown;
      if (calls.length === 1) {
        payload = createSampleRawBlueprintJson({ directorModel: "astra-6.3" });
      } else if (calls.length === 2) {
        payload = {
          hookVisualImpact: 88,
          typographyLegibilityAndContrast: 84,
          safeZoneCompliance: 90,
          focalFramingAccuracy: 86,
          visualAestheticCohesion: 87,
          artifactAndClippingFree: 92,
          meanConfidence: 0.9,
          notes: ["Clean contrast and crisp hook beat."],
        };
      } else if (calls.length === 3) {
        payload = {
          rationale: "Raise bottom caption offset slightly.",
          captionBottomOffsetDeltaPx: -24,
        };
      } else {
        payload = {
          youtubeTitle: "Castle Drag That Broke Sandbox Physics",
          shortsTitle: "Entire Castle Moved In 1 Click",
          tiktokCaption: "Would you try this build?",
          description: "Compiled with Codex subscription mode.",
          hashtags: ["gaming", "#sandbox"],
          chapters: [{ timestampSec: 0, label: "Castle Hook" }],
          thumbnailHeadline: "MOVED A CASTLE",
        };
      }

      if (outPath) {
        fs.writeFileSync(outPath, JSON.stringify(payload), "utf8");
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const baseCfg = loadStudioConfig();
    const director = createStudioDirector(
      {
        ...baseCfg,
        directorModel: "astra-6.3",
        directorAuthMode: "subscription",
        openaiApiKey: "sk-proj-should-not-leak-to-codex",
      },
      { subscriptionRunner: mockRunner },
    );
    expect(director).toBeInstanceOf(CodexSubscriptionDirector);

    const bp = await director.planEdit(input);
    expect(bp.directorModel).toBe("astra-6.3");

    const call1 = calls[0]!;
    expect(call1.args).toContain("exec");
    expect(call1.args).toContain("--skip-git-repo-check");
    expect(call1.args).toContain("--ephemeral");
    expect(call1.args).toContain("-s");
    expect(call1.args).toContain("read-only");
    expect(call1.args).toContain("--output-schema");
    expect(call1.args).toContain("-o");
    expect(call1.args[call1.args.length - 1]).toBe("-");
    expect(call1.env.OPENAI_API_KEY).toBeUndefined();
    expect(call1.env.CODEX_API_KEY).toBeUndefined();

    const { project, snapshot } = makeCriticFixture(input, snapshotPath);
    const evalRes = await director.evaluateSnapshots!({
      blueprint: bp,
      project,
      format: "9x16",
      snapshot,
      config: baseCfg,
    });
    expect(evalRes.passed).toBe(true);
    expect(evalRes.scores.hookVisualImpact).toBe(88);

    const qa = createFixtureQaInputs();
    const patch = await director.diagnoseAndPatch({
      blueprint: bp,
      format: "9x16",
      ...qa,
      snapshotImagePaths: [snapshotPath],
      iteration: 1,
    });
    expect(patch.captionBottomOffsetDeltaPx).toBe(-24);

    const copy = await director.generatePublishCopy({ blueprint: bp, manifest: input.manifest });
    expect(copy.hashtags).toEqual(["#gaming", "#sandbox"]);
  });

  it("pins Fable and high effort for subscription edit requests without API credentials", async () => {
    vi.stubEnv("AIVIS_CLAUDE_EFFORT", "high");
    vi.stubEnv("CLAUDE_MODEL", "claude-fable-5-2");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "test-token");
    try {
      const director = new ClaudeSubscriptionDirector({
        runner: async ({ args, env }) => {
          expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
          expect(env.ANTHROPIC_API_KEY).toBeUndefined();
          expect(args[args.indexOf("--model") + 1]).toBe("claude-fable-5-2");
          expect(args[args.indexOf("--effort") + 1]).toBe("high");
          return { exitCode: 0, stdout: '{"structured_output":{"ready":true}}', stderr: "" };
        },
      });
      expect(await director.suggestEdit("Check", "Ready?", {})).toEqual({ ready: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("ClaudeSubscriptionDirector runs claude -p --safe-mode (never --bare) with stripped ANTHROPIC_API_KEY", async () => {
    const { input, snapshotPath } = createFixturePlanInput();
    const calls: SubscriptionSubprocessRequest[] = [];

    const mockRunner: SubscriptionSubprocessRunner = async (req) => {
      calls.push(req);
      let resultObj: unknown;
      if (calls.length === 1) {
        resultObj = createSampleRawBlueprintJson({ directorModel: "fable-5.2" });
      } else if (calls.length === 2) {
        resultObj = {
          hookVisualImpact: 91,
          typographyLegibilityAndContrast: 89,
          safeZoneCompliance: 92,
          focalFramingAccuracy: 90,
          visualAestheticCohesion: 93,
          artifactAndClippingFree: 94,
          meanConfidence: 0.92,
          notes: ["High-impact kinetic typography and clean safe zones."],
        };
      } else if (calls.length === 3) {
        resultObj = {
          rationale: "Darken top scrim for stronger headline pop.",
          overlayScrimOpacity: 0.62,
        };
      } else {
        resultObj = {
          youtubeTitle: "Moving an Entire Fortress in One Click",
          shortsTitle: "Fortress Drag #Shorts",
          tiktokCaption: "Rate this build 1-10.",
          description: "Compiled with Claude subscription mode.",
          hashtags: ["#gaming", "sandbox"],
          chapters: [{ timestampSec: 0, label: "Hook" }],
          thumbnailHeadline: "FORTRESS LIFT",
        };
      }

      // Claude CLI --output-format json wraps structured output in an envelope
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          result: JSON.stringify(resultObj),
        }),
        stderr: "",
      };
    };

    const baseCfg = loadStudioConfig();
    const director = createStudioDirector(
      {
        ...baseCfg,
        directorModel: "fable-5.2",
        directorAuthMode: "auto",
        anthropicApiKey: undefined,
      },
      { subscriptionRunner: mockRunner },
    );
    expect(director).toBeInstanceOf(ClaudeSubscriptionDirector);

    const bp = await director.planEdit(input);
    expect(bp.directorModel).toBe("fable-5.2");

    const call1 = calls[0]!;
    expect(call1.args).toContain("-p");
    expect(call1.args).toContain("--safe-mode");
    expect(call1.args).toContain("--no-session-persistence");
    expect(call1.args).toContain("--output-format");
    expect(call1.args).toContain("json");
    expect(call1.args).not.toContain("--bare");
    // planEdit omits --json-schema to avoid Anthropic compiled-grammar complexity limits
    expect(call1.args).not.toContain("--json-schema");
    expect(call1.env.ANTHROPIC_API_KEY).toBeUndefined();

    const { project, snapshot } = makeCriticFixture(input, snapshotPath);
    const evalRes = await director.evaluateSnapshots!({
      blueprint: bp,
      project,
      format: "9x16",
      snapshot,
      config: baseCfg,
    });
    expect(evalRes.passed).toBe(true);
    expect(calls[1]?.args).toContain("--json-schema");
    expect(calls[1]?.args).not.toContain("--bare");

    const qa = createFixtureQaInputs();
    const patch = await director.diagnoseAndPatch({
      blueprint: bp,
      format: "9x16",
      ...qa,
      snapshotImagePaths: [snapshotPath],
      iteration: 1,
    });
    expect(patch.overlayScrimOpacity).toBe(0.62);

    const copy = await director.generatePublishCopy({ blueprint: bp, manifest: input.manifest });
    expect(copy.hashtags).toEqual(["#gaming", "#sandbox"]);
  });
});
