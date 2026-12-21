import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadValidatedManifestBundle, resolveStage1Bundle, reviewStage1, validateStage1Review,
} from "../src/aivis/bridge.js";
import { testCertificate } from "./stage1-fixture.js";
import {
  loadStudioConfig,
  normalizeDirectorModelId,
  safeConfigSummary,
  validateApiKeyForDirector,
} from "../src/config.js";
import {
  BlueprintPatchSchema,
  CriticEvaluationSchema,
  EditBlueprintSchema,
  PublishCopySchema,
  QaCertificateSchema,
  Stage1ManifestSchema,
} from "../src/schemas/index.js";
import {
  ensureWithinDirectory,
  redactSecrets,
  sanitizeFilenameSafe,
  stripHeygenEnv,
} from "../src/security.js";

const REAL_STAGE1_MANIFEST_PATH =
  process.env.AIVIS_TEST_MANIFEST ??
  path.resolve(process.cwd(), "..", "aivis", "runs", "run_20261215_170507_07c596", "manifest.json");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Security utilities", () => {
  it("redacts Google, Anthropic, OpenAI, ElevenLabs (sk_ & xi-api-key), Bearer, header, and custom secrets", () => {
    const sample = [
      "google=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456",
      "anthropic=sk-ant-api03-1234567890abcdefghij",
      "openai=sk-proj-1234567890abcdefghijklmnop",
      "elevenlabs=sk_0123456789abcdef0123456789abcdef",
      "xi-api-key: el_header_secret_9876543210",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
      "x-goog-api-key: supersecretgoogkeyvalue",
      "custom=my-ultra-secret-token-999",
    ].join(" | ");

    const scrubbed = redactSecrets(sample, ["my-ultra-secret-token-999"]);
    expect(scrubbed).not.toContain("AIzaSy");
    expect(scrubbed).not.toContain("sk-ant-");
    expect(scrubbed).not.toContain("sk-proj-");
    expect(scrubbed).not.toContain("sk_0123456789abcdef");
    expect(scrubbed).not.toContain("el_header_secret_9876543210");
    expect(scrubbed).not.toContain("eyJhbGciOi");
    expect(scrubbed).not.toContain("supersecretgoogkeyvalue");
    expect(scrubbed).not.toContain("my-ultra-secret-token-999");
    expect(scrubbed).toContain("[REDACTED_GOOGLE_KEY]");
    expect(scrubbed).toContain("[REDACTED_ANTHROPIC_KEY]");
    expect(scrubbed).toContain("[REDACTED_SK_KEY]");
    expect(scrubbed).toContain("[REDACTED_ELEVENLABS_KEY]");
    expect(scrubbed).toContain("xi-api-key: [REDACTED_ELEVENLABS_KEY]");
    expect(scrubbed).toContain("[REDACTED_BEARER]");
    expect(scrubbed).toContain("[REDACTED_SECRET]");
  });

  it("blocks directory traversal and symlink escapes in ensureWithinDirectory", () => {
    const baseDir = makeTempDir("aivis-sec-base-");
    const outsideDir = makeTempDir("aivis-sec-out-");
    const safeChild = path.join(baseDir, "clips", "clip_001.mp4");
    fs.mkdirSync(path.dirname(safeChild), { recursive: true });
    fs.writeFileSync(safeChild, "fake-mp4");

    const resolved = ensureWithinDirectory(baseDir, "clips/clip_001.mp4");
    expect(resolved).toBe(fs.realpathSync(safeChild));

    expect(() => ensureWithinDirectory(baseDir, "../outside.mp4")).toThrow(/traversal/i);
    expect(() => ensureWithinDirectory(baseDir, path.join(outsideDir, "secret.mp4"))).toThrow(
      /traversal/i,
    );

    // Symlink escape check (gracefully skipped if OS policy blocks symlink creation)
    const outsideTarget = path.join(outsideDir, "escape.mp4");
    fs.writeFileSync(outsideTarget, "outside");
    const linkPath = path.join(baseDir, "evil_link.mp4");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideTarget, linkPath);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      expect(() => ensureWithinDirectory(baseDir, "evil_link.mp4")).toThrow(/symlink escape/i);
    }
  });

  it("neutralizes Windows reserved device names and control characters in sanitizeFilenameSafe", () => {
    expect(sanitizeFilenameSafe("CON")).toBe("_CON");
    expect(sanitizeFilenameSafe("prn.txt")).toBe("_prn.txt");
    expect(sanitizeFilenameSafe("AUX")).toBe("_AUX");
    expect(sanitizeFilenameSafe("NUL")).toBe("_NUL");
    expect(sanitizeFilenameSafe("COM1")).toBe("_COM1");
    expect(sanitizeFilenameSafe("LPT9.mp4")).toBe("_LPT9.mp4");
    expect(sanitizeFilenameSafe("clip/01:bad*name?\u0007.png")).toBe("clip_01_bad_name_.png");
    expect(sanitizeFilenameSafe("a".repeat(200), 32).length).toBeLessThanOrEqual(32);
  });

  it("strips all HEYGEN_* and HYPERFRAMES_API_KEY entries without mutating source env", () => {
    const sourceEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      GEMINI_API_KEY: "keep-me",
      HEYGEN_API_KEY: "remove-me",
      heygen_token: "remove-me-too",
      HYPERFRAMES_API_KEY: "remove-hf",
    };
    const cleaned = stripHeygenEnv(sourceEnv);
    expect(cleaned.GEMINI_API_KEY).toBe("keep-me");
    expect(cleaned.HEYGEN_API_KEY).toBeUndefined();
    expect(cleaned.heygen_token).toBeUndefined();
    expect(cleaned.HYPERFRAMES_API_KEY).toBeUndefined();
    // Source remains untouched
    expect(sourceEnv.HEYGEN_API_KEY).toBe("remove-me");
  });
});

describe("Studio config loading & validation", () => {
  it("applies defaults, normalizes model aliases, masks API keys, and validates keys", () => {
    const cfg = loadStudioConfig({
      directorModel: "gemini-4-carbon",
      hyperframesMode: "local",
      ttsProvider: "auto",
      elevenlabsApiKey: "sk_0123456789abcdef0123456789abcdef",
      heygenApiKey: "",
      geminiApiKey: "AIzaSyTestKey12345678901234567890",
      openaiApiKey: "",
      anthropicApiKey: "",
    });
    expect(cfg.defaultFps).toBe(60);
    expect(cfg.hyperframesMode).toBe("local");
    expect(cfg.ttsProvider).toBe("auto");
    expect(cfg.criticPassCompositeThreshold).toBe(82);
    expect(cfg.criticMinCriterionThreshold).toBe(75);
    expect(cfg.maxRepairIterations).toBe(1);
    expect(cfg.hyperframesCliBin.replace(/\\/g, "/")).toMatch(
      /submodules\/hyperframes\/packages\/cli\/bin\/hyperframes\.mjs$/,
    );

    const summary = safeConfigSummary(cfg);
    expect(summary.geminiApiKey).not.toContain("TestKey");
    expect(summary.geminiApiKey).toContain("AIza");
    expect(summary.elevenlabsApiKey).not.toContain("0123456789abcdef");
    expect(summary.elevenlabsApiKey).toContain("sk_0");
    expect(summary.heygenApiKey).toBe("<unset>");
    expect(summary.openaiApiKey).toBe("<unset>");

    expect(() => validateApiKeyForDirector(cfg)).not.toThrow();

    expect(() =>
      validateApiKeyForDirector({ ...cfg, directorModel: "astra-6.3", openaiApiKey: undefined }),
    ).toThrow(/OPENAI_API_KEY/);
    expect(() =>
      validateApiKeyForDirector({ ...cfg, directorModel: "fable-5.2", anthropicApiKey: undefined }),
    ).toThrow(/ANTHROPIC_API_KEY/);

    expect(normalizeDirectorModelId("gpt-6.3-astra")).toBe("astra-6.3");
    expect(normalizeDirectorModelId("claude-fable-5-2")).toBe("fable-5.2");
    expect(normalizeDirectorModelId("gemini-4-carbon")).toBe("gemini-4-carbon");
    expect(() => normalizeDirectorModelId("unknown-model")).toThrow(/Unsupported director model/);
  });
});

describe("Zod schemas & AIVIS Stage 1 Bridge", () => {
  it("validates EditBlueprint, BlueprintPatch, CriticEvaluation, QaCertificate, and PublishCopy schemas", () => {
    const bp = EditBlueprintSchema.parse({
      schemaVersion: "1.0.0",
      title: "Castle Lift & Magma Spire",
      hookOneLiner: "Watch an entire 29-piece castle slide across the sky.",
      narrativeGoal: "Deliver an instant aerial hook into explosive sandbox payoffs.",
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
        vignetteOpacity: 0.28,
        grainOpacity: 0.06,
      },
      useVoiceover: true,
      voiceName: "Kore",
      useBgm: true,
      bgmPrompt: "High-energy hybrid orchestral trap gaming montage",
      bgmTargetBpm: 138,
      bgmBaseVolume: 0.22,
      useGraphicOverlays: true,
      scenes: [
        {
          sceneId: "scene_01",
          clipId: "clip_001",
          trimStartSec: 0.5,
          durationSec: 5.5,
          playbackRate: 1.0,
          peakOffsetInSceneSec: 2.2,
          beatLabel: "Instant Aerial Hook",
          verticalMode: "focal_crop",
          focalCenterXNorm: 0.53,
          focalCenterYNorm: 0.48,
          peakPunchZoom: 1.12,
          gameplayVolume: 0.9,
          transitionOut: {
            shader: "whip-pan",
            durationSec: 0.4,
            sfx: "whoosh_fast",
          },
          peakSfx: "impact_sub_drop",
        },
      ],
      voiceoverSegments: [
        {
          id: "vo_01",
          sceneIndex: 0,
          offsetInSceneSec: 0.1,
          text: "He just moved an entire castle in one click.",
          stylePrompt: "Energetic gaming narrator, fast punchy cadence",
          voiceName: "Kore",
        },
      ],
      heroOverlays: [
        {
          id: "ov_01",
          sceneIndex: 0,
          startInSceneSec: 0,
          durationSec: 2.4,
          position: "top_safe",
          eyebrow: "SANDBOX BUILD",
          headline: "ENTIRE CASTLE MOVED",
          entranceAnimation: "slam",
        },
      ],
      graphicBadges: [],
      outroCta: {
        headline: "MORE CHAOS DAILY",
        subtext: "Subscribe for Part 2",
        durationSec: 2.0,
      },
      briefMarkdown: "# Brief\nHigh-retention gaming highlight edit.",
      storyboardMarkdown: "# Storyboard\nScene 1: Instant aerial hook.",
      scriptMarkdown: "# Script\nHe just moved an entire castle in one click.",
    });
    expect(bp.scenes).toHaveLength(1);

    const patch = BlueprintPatchSchema.parse({
      rationale: "Raise caption contrast and adjust framing on scene_01.",
      overlayScrimOpacity: 0.45,
      sceneOverrides: [{ sceneId: "scene_01", verticalMode: "cinema_hud_card" }],
    });
    expect(patch.sceneOverrides?.[0]?.verticalMode).toBe("cinema_hud_card");

    const critic = CriticEvaluationSchema.parse({
      format: "9x16",
      passed: true,
      scores: {
        hookVisualImpact: 88,
        typographyLegibilityAndContrast: 85,
        safeZoneCompliance: 90,
        focalFramingAccuracy: 84,
        visualAestheticCohesion: 86,
        artifactAndClippingFree: 92,
        compositeScore: 87.5,
        meanConfidence: 0.91,
      },
      failingCriteria: [],
      notes: ["Clean hook on frame 0."],
      contactSheetPath: "sheet.png",
      framePaths: ["f0.png"],
    });
    expect(critic.passed).toBe(true);

    const copy = PublishCopySchema.parse({
      youtubeTitle: "He Moved an ENTIRE 29-Piece Castle in One Click!",
      shortsTitle: "Wait For The Castle Move",
      tiktokCaption: "Wait until he drags the entire fortress across the island.",
      description: "Best sandbox moments from Sandbox Horizons.",
      hashtags: ["#gaming", "#sandbox"],
      chapters: [{ timestampSec: 0, label: "Castle Hook" }],
      thumbnailHeadline: "MOVED A CASTLE",
    });
    expect(copy.hashtags).toContain("#gaming");

    const formatQa = {
      lint: { passed: true, errorCount: 0, warningCount: 0, infoCount: 0, findings: [], rawOutput: "" },
      check: { passed: true, errorCount: 0, warningCount: 0, findings: [], rawOutput: "" },
      critic,
      repairHistory: [],
      mastering: {
        inputIntegratedLufs: -18.2,
        outputIntegratedLufs: -14.0,
        outputTruePeakDbtp: -1.1,
        outputLraLu: 6.5,
        videoCodec: "h264",
        audioCodec: "aac",
        encoderUsed: "libx264",
      },
      postVerify: {
        format: "9x16" as const,
        videoPath: "final_9x16.mp4",
        passed: true,
        width: 1080,
        height: 1920,
        fps: 60,
        durationSec: 32,
        fileSizeBytes: 12_000_000,
        hasVideoStream: true,
        hasAudioStream: true,
        measuredIntegratedLufs: -14.0,
        measuredTruePeakDbtp: -1.1,
        blackFrameRatio: 0,
        silentDurationRatio: 0.02,
        issues: [],
      },
    };
    const cert = QaCertificateSchema.parse({
      schemaVersion: "1.0.0",
      runId: "run_test",
      createdAtUtc: "2026-12-16T00:00:00Z",
      directorModel: "gemini-4-carbon",
      hyperframesMode: "local",
      overallPassed: true,
      vertical: formatQa,
      landscape: {
        ...formatQa,
        critic: { ...critic, format: "16x9" },
        postVerify: { ...formatQa.postVerify, format: "16x9", width: 1920, height: 1080 },
      },
    });
    expect(cert.hyperframesMode).toBe("local");

    const heygenCert = QaCertificateSchema.parse({
      ...cert,
      hyperframesMode: "heygen",
    });
    expect(heygenCert.hyperframesMode).toBe("heygen");
  });

  it.skipIf(process.platform === "win32")("routes review through the subscription without forwarding Google API keys", async () => {
    const root = makeTempDir("aivis-review-");
    const runner = path.join(root, ".venv", "bin", "python");
    const cert = testCertificate("source");
    const audit = {
      run_id: "r1", total_source_videos: 1, all_videos_verified_100_percent: true, certificates: [cert],
    };
    const index = {
      asset: { file_id: cert.file_id }, probe: { duration_sec: 10 }, certificate: cert,
      beats: [{ start_sec: 0, end_sec: 10, summary: "The player rotates the bridge." }],
    };
    const ranking = {
      run_id: audit.run_id, backend: "antigravity", scoring_model: "gemini-4-neon", moments: [],
    };
    fs.mkdirSync(path.dirname(runner), { recursive: true });
    fs.writeFileSync(runner, [
      "#!/bin/sh", "set -eu",
      'test "$3" = review && test "$4" = --local-dir || exit 1',
      'test "$AIVIS_GEMINI_BACKEND" = antigravity || exit 2',
      'test -z "${GEMINI_API_KEY:-}${GOOGLE_API_KEY:-}" || exit 3',
      'test "$AIVIS_AGY_BIN" = /tmp/stub-agy || exit 4',
      'test "$6" = --out || exit 5',
      'mkdir "$7/indexes"',
      `printf '%s' '${JSON.stringify(index)}' > "$7/indexes/000.json"`,
      `printf '%s' '${JSON.stringify(audit)}' > "$7/watch_audit.json"`,
      `printf '%s' '${JSON.stringify(ranking)}' > "$7/ranked.json"`,
    ].join("\n"), { mode: 0o700 });
    const opts = {
      inputSource: root, workDir: path.join(root, "review"), scenarioPrompt: "Build a bridge",
      config: loadStudioConfig({ aivisSubmoduleDir: root, stage1Backend: "antigravity",
        agyBin: "/tmp/stub-agy", geminiApiKey: "must-not-be-forwarded" }),
    };
    expect(await reviewStage1(opts)).toBe(path.join(opts.workDir, "ranked.json"));
    await expect(reviewStage1(opts)).rejects.toThrow(/empty review/);
    await expect(reviewStage1({ ...opts, inputSource: "--flag" })).rejects.toThrow(/leading hyphens/i);
    const validate = () => validateStage1Review(opts.workDir, "antigravity");
    const write = (file: string, value: unknown) =>
      fs.writeFileSync(path.join(opts.workDir, file), JSON.stringify(value));
    const moment = {
      rank: 1, source_file_id: "source",
      analysis: { action_start_sec: 0, peak_sec: 1, action_end_sec: 5, reject_clip: false },
      scores: { composite_score: 80, scenario_relevance: 80, virality_potential: 80,
        hook_strength_first_2s: 80, visual_clarity: 80, audio_reaction_energy: 80, mean_confidence: 0.9 },
    };
    write("ranked.json", { ...ranking, moments: [moment] });
    expect(validate()).toBe(path.join(opts.workDir, "ranked.json"));
    for (const bad of [
      {}, { ...ranking, run_id: "other" }, { ...ranking, backend: "api" },
      { ...ranking, moments: [{ ...moment, source_file_id: "unknown" }] },
      { ...ranking, moments: [{ ...moment, analysis: { ...moment.analysis, action_end_sec: 11 } }] },
    ]) {
      write("ranked.json", bad);
      expect(validate).toThrow();
    }
    write("ranked.json", ranking);
    write("indexes/000.json", { ...index, beats: [{ ...index.beats[0], start_sec: 1 }] });
    expect(validate).toThrow(/timeline/);
    write("indexes/000.json", { ...index, certificate: { ...cert, relative_display_path: "other" } });
    expect(validate).toThrow(/does not match/);
    write("watch_audit.json", { ...audit, total_source_videos: 2 });
    expect(validate).toThrow(/distinct/);
  });

  it("blocks leading-hyphen inputSource flag injection and path-traversal clip_relpath in bridge", async () => {
    const workDir = makeTempDir("aivis-bridge-");
    const cfg = loadStudioConfig({ geminiApiKey: "AIzaSyDummyKey1234567890123456789" });

    await expect(
      resolveStage1Bundle({
        inputSource: "--dangerous-flag",
        workDir,
        config: cfg,
      }),
    ).rejects.toThrow(/leading hyphens/i);

    const evilManifestPath = path.join(workDir, "manifest.json");
    fs.writeFileSync(
      evilManifestPath,
      JSON.stringify({
        schema_version: "1.0.0",
        run_id: "run_evil",
        created_at_utc: "2026-12-16T00:00:00Z",
        drive_root_folder_id: "local",
        scenario_prompt: "test",
        deep_scan_used: false,
        total_source_videos: 1,
        all_videos_verified_100_percent: true,
        source_certificates: [testCertificate("f1")],
        clips: [
          {
            clip_id: "clip_001",
            rank: 1,
            source_file_id: "f1",
            source_filename: "a.mp4",
            source_subfolder: "Creator",
            source_relative_path: "Creator/a.mp4",
            detected_game_title: "TestGame",
            clip_relpath: "../../outside.mp4",
            source_cut_start_sec: 0,
            source_action_start_sec: 0.5,
            source_peak_sec: 2,
            source_action_end_sec: 5,
            source_cut_end_sec: 5.5,
            clip_duration_sec: 5.5,
            handle_pre_sec: 0.5,
            handle_post_sec: 0.5,
            in_clip_action_start_sec: 0.5,
            in_clip_peak_sec: 2,
            in_clip_action_end_sec: 5,
            headline: "Escape Attempt",
            visual_description: "desc",
            scenario_fit_rationale: "fit",
            editorial_hook_tags: ["hook"],
            pacing_curve: "fast",
            transcript: [],
            notable_sound_cues: [],
            continuity_tags: {},
            focal_region_9x16: {
              center_x_norm: 0.5,
              center_y_norm: 0.5,
              recommended_crop_width_norm: 0.4,
              has_facecam: false,
              facecam_box_norm: null,
              critical_hud_notes: "",
              reframing_advice: "",
            },
            audio_tracks: [],
            scores: {
              composite_score: 80,
              scenario_relevance: 80,
              virality_potential: 80,
              hook_strength_first_2s: 80,
              visual_clarity: 80,
              audio_reaction_energy: 50,
              mean_confidence: 0.8,
            },
            source_verified_complete: true,
          },
        ],
      }),
    );

    expect(() => loadValidatedManifestBundle(evilManifestPath)).toThrow(/traversal/i);
    const raw = JSON.parse(fs.readFileSync(evilManifestPath, "utf8"));
    const cert = testCertificate("f1");
    const window = cert.window_audits[0]!;
    const attempted = { ...window, overall_passed: false, gate_b_passed: false };
    const valid = { ...raw, source_certificates: [{ ...cert, window_audits: [attempted, window] }] };
    expect(Stage1ManifestSchema.safeParse(valid).success).toBe(true);
    for (const patch of [
      { all_videos_verified_100_percent: false },
      { clips: [{ ...raw.clips[0], source_verified_complete: false }] },
      { source_certificates: undefined },
      { total_source_videos: 2 },
      { source_certificates: [testCertificate("different")] },
      { source_certificates: [cert, cert], total_source_videos: 2 },
      { source_certificates: [{ ...cert, verified_complete: false }] },
      { source_certificates: [{ ...cert, covered_ratio: 0.99 }] },
      { source_certificates: [{ ...cert, window_audits: [attempted] }] },
      { source_certificates: [{ ...cert, window_audits: [{...window, window_start_sec: 1}] }] },
      { source_certificates: [{ ...cert, window_audits: [{...window, canary_results: []}] }] },
      { source_certificates: [{ ...cert, window_audits: [{...window, window_end_sec: 11}] }] },
      { source_certificates: [{ ...cert, window_audits: [{...window, canary_results: [{passed: true}]}] }] },
      { source_certificates: [{ ...cert, window_audits: [{ ...window, canary_results: [
        { passed: true, timestamp_sec: 1, match_probability: 0.1 },
      ] }] }] },
      { source_certificates: [testCertificate("f1", 3)] },
    ]) {
      expect(Stage1ManifestSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
    }
  });

  it("validates the real Stage 1 AIVIS manifest bundle when present locally", () => {
    if (!fs.existsSync(REAL_STAGE1_MANIFEST_PATH)) {
      // Gracefully pass in CI environments without local Stage 1 runs/
      return;
    }

    const raw = JSON.parse(fs.readFileSync(REAL_STAGE1_MANIFEST_PATH, "utf8"));
    const parsed = Stage1ManifestSchema.parse(raw);
    expect(parsed.run_id).toBe("run_20261215_170507_07c596");
    expect(parsed.clips.length).toBeGreaterThanOrEqual(10);

    const bundle = loadValidatedManifestBundle(REAL_STAGE1_MANIFEST_PATH);
    expect(Object.keys(bundle.resolvedClipPaths)).toHaveLength(parsed.clips.length);
    for (const clipPath of Object.values(bundle.resolvedClipPaths)) {
      expect(fs.existsSync(clipPath)).toBe(true);
    }
  });
});
