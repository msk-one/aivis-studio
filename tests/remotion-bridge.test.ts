import { describe, expect, it } from "vitest";
import {
  computeVerticalFrameLayout,
  createTikTokStyleCaptions,
  fitCaptionFontSize,
  fitHeadlineFontSize,
  getOverlaySlotBox,
  getSafeZoneBounds,
  solveTimeline,
} from "../src/remotion-bridge/index.js";
import type {
  CatalogClip,
  EditBlueprint,
  ResolvedStage1Bundle,
  ScenePlan,
  WordTimestamp,
} from "../src/types/core.js";

function makeClip(overrides: Partial<CatalogClip> = {}): CatalogClip {
  return {
    clip_id: "clip_01",
    rank: 1,
    source_file_id: "src_1",
    source_filename: "match1.mp4",
    source_subfolder: "raw",
    source_relative_path: "raw/match1.mp4",
    detected_game_title: "Valorant",
    clip_relpath: "clips/clip_01.mp4",
    source_cut_start_sec: 10,
    source_action_start_sec: 11,
    source_peak_sec: 13.5,
    source_action_end_sec: 15,
    source_cut_end_sec: 16,
    clip_duration_sec: 6.0,
    handle_pre_sec: 1.0,
    handle_post_sec: 1.0,
    in_clip_action_start_sec: 1.0,
    in_clip_peak_sec: 3.5,
    in_clip_action_end_sec: 5.0,
    headline: "1v5 Ace Clutch",
    visual_description: "Player flicks five enemies on site",
    scenario_fit_rationale: "Insane clutch",
    editorial_hook_tags: ["clutch", "ace"],
    pacing_curve: "build_to_explosion",
    transcript: [],
    notable_sound_cues: ["headshot_dink"],
    continuity_tags: {},
    focal_region_9x16: {
      center_x_norm: 0.52,
      center_y_norm: 0.48,
      recommended_crop_width_norm: 0.35,
      has_facecam: true,
      facecam_box_norm: [0.02, 0.04, 0.24, 0.26],
      critical_hud_notes: "Killfeed top-right",
      reframing_advice: "Keep crosshair centered",
    },
    audio_tracks: [],
    scores: {
      composite_score: 92,
      scenario_relevance: 95,
      virality_potential: 94,
      hook_strength_first_2s: 90,
      visual_clarity: 91,
      audio_reaction_energy: 89,
      mean_confidence: 0.93,
    },
    source_verified_complete: true,
    ...overrides,
  };
}

function makeScene(overrides: Partial<ScenePlan> = {}): ScenePlan {
  return {
    sceneId: "scene_1",
    clipId: "clip_01",
    trimStartSec: 1.0,
    durationSec: 4.0,
    playbackRate: 1.0,
    peakOffsetInSceneSec: 2.5,
    beatLabel: "Opening Clutch",
    verticalMode: "focal_crop",
    focalCenterXNorm: 0.52,
    focalCenterYNorm: 0.48,
    peakPunchZoom: 1.08,
    gameplayVolume: 0.9,
    transitionOut: {
      shader: "whip-pan",
      durationSec: 0.6,
      sfx: "whoosh_fast",
    },
    peakSfx: "impact_sub_drop",
    ...overrides,
  };
}

function makeBlueprint(scenes: ScenePlan[], outroDurationSec = 2.0): EditBlueprint {
  return {
    schemaVersion: "1.0.0",
    title: "Unreal 1v5 Ace",
    hookOneLiner: "Wait for the final flick.",
    narrativeGoal: "Showcase clutch highlights",
    directorModel: "gemini-4-carbon",
    fps: 30,
    targetDurationSec: 12,
    theme: {
      groundHex: "#0B0E14",
      surfaceHex: "#141925",
      inkHex: "#F8FAFC",
      accentHex: "#FF4D2D",
      accentBrightHex: "#FFD166",
      displayFont: "Anton",
      bodyFont: "Inter",
      captionStyle: "pill_karaoke",
      vignetteOpacity: 0.25,
      grainOpacity: 0.05,
    },
    useVoiceover: true,
    voiceName: "Kore",
    useBgm: true,
    bgmPrompt: "High energy trap beat",
    bgmTargetBpm: 140,
    bgmBaseVolume: 0.25,
    useGraphicOverlays: true,
    scenes,
    voiceoverSegments: [],
    heroOverlays: [],
    graphicBadges: [],
    outroCta: {
      headline: "FOLLOW FOR MORE CLUTCHES",
      subtext: "Drop a comment with your rank",
      durationSec: outroDurationSec,
    },
    briefMarkdown: "# Brief",
    storyboardMarkdown: "# Storyboard",
    scriptMarkdown: "# Script",
  };
}

describe("remotion-bridge: createTikTokStyleCaptions", () => {
  it("preserves leading-space invariant, clamps first page >= 0.15s, and prevents overlap", () => {
    const words: WordTimestamp[] = [
      { id: "w0", text: "Watch", startSec: 0.0, endSec: 0.22 },
      { id: "w1", text: "this", startSec: 0.24, endSec: 0.42 },
      { id: "w2", text: "INSANE", startSec: 0.45, endSec: 0.72 },
      // 200ms pause forces new page
      { id: "w3", text: "one", startSec: 0.92, endSec: 1.1 },
      { id: "w4", text: "tap!", startSec: 1.12, endSec: 1.38 },
      // Sentence punctuation on "tap!" forces new page
      { id: "w5", text: "Zero", startSec: 1.4, endSec: 1.62 },
      { id: "w6", text: "chance.", startSec: 1.64, endSec: 1.95 },
    ];

    const pages = createTikTokStyleCaptions(words, {
      maxWordsPerPage: 3,
      maxCharsPerPage: 22,
    });

    expect(pages.length).toBe(3);

    // First page never starts at 0.00 -> >= 0.15s
    expect(pages[0]!.startSec).toBeGreaterThanOrEqual(0.15);
    expect(pages[0]!.tokens[0]!.displayText).toBe("Watch");
    expect(pages[0]!.tokens[1]!.displayText).toBe(" this");
    expect(pages[0]!.tokens[2]!.displayText).toBe(" INSANE");
    expect(pages[0]!.tokens[2]!.emphasis).toBe(true);
    expect(pages[0]!.text).toBe("Watch this INSANE");

    expect(pages[1]!.text).toBe("one tap!");
    expect(pages[2]!.text).toBe("Zero chance.");

    // Strictly non-overlapping pages
    for (let i = 0; i < pages.length - 1; i++) {
      expect(pages[i]!.endSec).toBeLessThanOrEqual(pages[i + 1]!.startSec);
    }
  });

  it("breaks on maxCharsPerPage and filters garbage tokens", () => {
    const words: WordTimestamp[] = [
      { id: "w0", text: "♪", startSec: 0.2, endSec: 0.3 },
      { id: "w1", text: "Unbelievable", startSec: 0.3, endSec: 0.6 },
      { id: "w2", text: "coordination", startSec: 0.62, endSec: 0.95 },
    ];
    const pages = createTikTokStyleCaptions(words, { maxCharsPerPage: 16 });
    expect(pages.length).toBe(2);
    expect(pages[0]!.text).toBe("Unbelievable");
    expect(pages[1]!.text).toBe("coordination");
  });
});

describe("remotion-bridge: solveTimeline", () => {
  it("consumes Stage 1 pre/post handles across shader transitions and keeps masterPeakSec exact", () => {
    const clip1 = makeClip({
      clip_id: "clip_01",
      clip_duration_sec: 6.0,
      handle_pre_sec: 1.0,
      handle_post_sec: 1.0,
      in_clip_action_start_sec: 1.0,
      in_clip_peak_sec: 3.5,
    });
    const clip2 = makeClip({
      clip_id: "clip_02",
      clip_duration_sec: 7.0,
      handle_pre_sec: 1.2,
      handle_post_sec: 1.2,
      in_clip_action_start_sec: 1.2,
      in_clip_peak_sec: 3.7,
    });

    const scene1 = makeScene({
      sceneId: "s1",
      clipId: "clip_01",
      trimStartSec: 1.0,
      durationSec: 4.0,
      playbackRate: 1.0,
      peakOffsetInSceneSec: 2.5,
      transitionOut: { shader: "whip-pan", durationSec: 0.6, sfx: "whoosh_fast" },
    });
    const scene2 = makeScene({
      sceneId: "s2",
      clipId: "clip_02",
      trimStartSec: 1.2,
      durationSec: 3.5,
      playbackRate: 1.25,
      peakOffsetInSceneSec: 2.0,
      transitionOut: { shader: "flash-through-white", durationSec: 0.4, sfx: "whoosh_heavy" },
    });

    const bundle: ResolvedStage1Bundle = {
      manifestPath: "/tmp/manifest.json",
      bundleRootDir: "/tmp",
      manifest: {
        schema_version: "1.0.0",
        run_id: "r1",
        created_at_utc: "2026-01-01T00:00:00Z",
        drive_root_folder_id: "local",
        scenario_prompt: "test",
        deep_scan_used: false,
        total_source_videos: 1,
        all_videos_verified_100_percent: true,
        clips: [clip1, clip2],
      },
      resolvedClipPaths: {
        clip_01: "/tmp/clip_01.mp4",
        clip_02: "/tmp/clip_02.mp4",
      },
    };

    const solved = solveTimeline(makeBlueprint([scene1, scene2], 2.0), bundle);
    expect(solved.scenes).toHaveLength(2);

    const s1 = solved.scenes[0]!;
    const s2 = solved.scenes[1]!;

    // Symmetric handle consumption: 0.3s post-handle on s1, 0.3s pre-handle on s2.
    expect(s1.timelineStartSec).toBe(0);
    expect(s1.timelineEndSec).toBeCloseTo(4.3, 3);
    expect(s1.transitionOut).not.toBeNull();
    expect(s1.transitionOut!.startSec).toBeCloseTo(3.7, 3);
    expect(s1.transitionOut!.durationSec).toBeCloseTo(0.6, 3);

    // s2 starts right at transition start (3.7s) and pulled mediaStartSec back by 0.3 * 1.25 = 0.375s.
    expect(s2.timelineStartSec).toBeCloseTo(3.7, 3);
    expect(s2.mediaStartSec).toBeCloseTo(1.2 - 0.3 * 1.25, 3);

    // Exact masterPeakSec invariant for EVERY scene:
    // mediaStartSec + (masterPeakSec - timelineStartSec) * playbackRate === trimStartSec + peakOffset * playbackRate
    for (const sc of solved.scenes) {
      const resolvedPeakMedia =
        sc.mediaStartSec + (sc.masterPeakSec - sc.timelineStartSec) * sc.scene.playbackRate;
      const expectedPeakMedia =
        sc.scene.trimStartSec + sc.scene.peakOffsetInSceneSec * sc.scene.playbackRate;
      expect(resolvedPeakMedia).toBeCloseTo(expectedPeakMedia, 2);
      expect(sc.mediaStartSec).toBeGreaterThanOrEqual(0);
    }

    // Total duration cleanly includes outro CTA
    expect(solved.outroDurationSec).toBe(2.0);
    expect(solved.totalDurationSec).toBeGreaterThan(s2.timelineStartSec + 3.5);
  });

  it("handles zero-handle clips gracefully without negative mediaStartSec", () => {
    const clipA = makeClip({
      clip_id: "clip_a",
      clip_duration_sec: 3.0,
      handle_pre_sec: 0,
      handle_post_sec: 0,
      in_clip_action_start_sec: 0,
    });
    const clipB = makeClip({
      clip_id: "clip_b",
      clip_duration_sec: 3.0,
      handle_pre_sec: 0,
      handle_post_sec: 0,
      in_clip_action_start_sec: 0,
    });

    const bundle: ResolvedStage1Bundle = {
      manifestPath: "/tmp/manifest.json",
      bundleRootDir: "/tmp",
      manifest: {
        schema_version: "1.0.0",
        run_id: "r2",
        created_at_utc: "2026-01-01T00:00:00Z",
        drive_root_folder_id: "local",
        scenario_prompt: "test",
        deep_scan_used: false,
        total_source_videos: 1,
        all_videos_verified_100_percent: true,
        clips: [clipA, clipB],
      },
      resolvedClipPaths: { clip_a: "/tmp/a.mp4", clip_b: "/tmp/b.mp4" },
    };

    const solved = solveTimeline(
      makeBlueprint(
        [
          makeScene({
            sceneId: "a",
            clipId: "clip_a",
            trimStartSec: 0,
            durationSec: 3.0,
            peakOffsetInSceneSec: 1.5,
            transitionOut: { shader: "glitch", durationSec: 0.5, sfx: "glitch_burst" },
          }),
          makeScene({
            sceneId: "b",
            clipId: "clip_b",
            trimStartSec: 0,
            durationSec: 3.0,
            peakOffsetInSceneSec: 1.0,
            transitionOut: { shader: "none", durationSec: 0, sfx: "none" },
          }),
        ],
        0,
      ),
      bundle,
    );

    expect(solved.scenes[0]!.mediaStartSec).toBe(0);
    expect(solved.scenes[1]!.mediaStartSec).toBe(0);
    expect(solved.scenes[1]!.timelineStartSec).toBeCloseTo(2.5, 3);
    expect(solved.scenes[1]!.masterPeakSec).toBeCloseTo(3.5, 3);
  });
});

describe("remotion-bridge: computeVerticalFrameLayout & safe zones", () => {
  it("computes exact 9:16 and 16:9 safe zones matching HyperFrames contract", () => {
    const z9x16 = getSafeZoneBounds(1080, 1920);
    expect(z9x16.top).toBe(288);
    expect(z9x16.bottom).toBe(1248);
    expect(z9x16.left).toBe(120);
    expect(z9x16.rightUpper).toBe(888);
    expect(z9x16.rightLower).toBe(780);
    expect(z9x16.captionBottomPx).toBeGreaterThanOrEqual(672);
    expect(1920 - z9x16.captionBottomPx).toBeLessThanOrEqual(1248);
    expect(z9x16.captionLeftPx + z9x16.captionMaxWidthPx).toBeLessThanOrEqual(780);

    const lowerSlot = getOverlaySlotBox("lower_third_safe", z9x16);
    expect(lowerSlot.left).toBeGreaterThanOrEqual(120);
    expect(lowerSlot.left + lowerSlot.maxWidth).toBeLessThanOrEqual(780);
    expect(lowerSlot.maxBottom).toBeLessThanOrEqual(1248);

    const z16x9 = getSafeZoneBounds(1920, 1080);
    expect(z16x9.left).toBe(192);
    expect(z16x9.rightUpper).toBe(1728);
    expect(z16x9.top).toBe(108);
    expect(z16x9.bottom).toBe(972);
    expect(z16x9.captionBottomPx).toBeGreaterThanOrEqual(80);
    expect(z16x9.captionBottomPx).toBeLessThanOrEqual(120);
  });

  it("supports all 3 vertical framing modes (focal_crop, facecam_split, cinema_hud_card) plus 16:9", () => {
    const clip = makeClip();

    const focal = computeVerticalFrameLayout(
      makeScene({ verticalMode: "focal_crop", focalCenterXNorm: 0.7, focalCenterYNorm: 0.4 }),
      clip,
      1080,
      1920,
    );
    expect(focal.mode).toBe("focal_crop");
    expect(focal.primaryVideo.objectPositionCss).toBe("70% 40%");

    const split = computeVerticalFrameLayout(
      makeScene({ verticalMode: "facecam_split" }),
      clip,
      1080,
      1920,
    );
    expect(split.mode).toBe("facecam_split");
    expect(split.facecamVideo).toBeDefined();
    expect(split.facecamVideo!.box.height).toBe(Math.round(1920 * 0.35));
    expect(split.primaryVideo.box.top).toBe(split.facecamVideo!.box.height);
    expect(split.primaryVideo.box.height).toBe(1920 - split.facecamVideo!.box.height);

    const fallback = computeVerticalFrameLayout(
      makeScene({ verticalMode: "facecam_split" }),
      makeClip({
        focal_region_9x16: {
          ...clip.focal_region_9x16,
          has_facecam: false,
          facecam_box_norm: null,
        },
      }),
      1080,
      1920,
    );
    expect(fallback.mode).toBe("focal_crop");
    expect(fallback.fallbackReason).toBeDefined();

    const cinema = computeVerticalFrameLayout(
      makeScene({ verticalMode: "cinema_hud_card" }),
      clip,
      1080,
      1920,
    );
    expect(cinema.mode).toBe("cinema_hud_card");
    expect(cinema.blurredBackdrop).toBeDefined();
    expect(cinema.primaryVideo.box.borderRadiusPx).toBeGreaterThan(0);
    expect(cinema.primaryVideo.box.width / cinema.primaryVideo.box.height).toBeCloseTo(16 / 9, 1);

    const landscape = computeVerticalFrameLayout(makeScene(), clip, 1920, 1080);
    expect(landscape.mode).toBe("landscape_full");
  });
});

describe("remotion-bridge: fitHeadlineFontSize & fitCaptionFontSize", () => {
  it("steps down font size to fit maxWidthPx while respecting readability floor", () => {
    const shortSize = fitHeadlineFontSize("CLUTCH", 660, 72, 32);
    const longSize = fitHeadlineFontSize("UNBELIEVABLE FINAL ROUND FIVE KILL ACE CLUTCH", 660, 72, 32);
    expect(shortSize).toBe(72);
    expect(longSize).toBeLessThan(shortSize);
    expect(longSize).toBeGreaterThanOrEqual(32);

    const captionSize = fitCaptionFontSize("WATCH THIS INSANE FLICK", 600, {
      basePx: 56,
      minPx: 36,
      emphasisScale: 1.15,
    });
    expect(captionSize).toBeGreaterThanOrEqual(36);
    expect(captionSize).toBeLessThanOrEqual(56);
  });
});
