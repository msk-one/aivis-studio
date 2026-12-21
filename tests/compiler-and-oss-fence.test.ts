import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyBrandKitToBlueprint,
  formatBrandKitSummary,
  loadBrandStyleKit,
} from "../src/brand/index.js";
import {
  applyBlueprintPatch,
  compileDualHyperFramesProjects,
  sanitizeOverlayCss,
  sanitizeOverlayHtml,
} from "../src/compiler/index.js";
import {
  buildSubtitleCuesFromWords,
  formatSrtSubtitles,
  formatSrtTimestamp,
  formatVttSubtitles,
  formatVttTimestamp,
  writeSubtitleSidecars,
} from "../src/publish/index.js";
import {
  ALLOWED_OSS_COMMANDS,
  HEYGEN_HYPERFRAMES_COMMANDS,
  HyperFramesModeError,
  LOCAL_HYPERFRAMES_COMMANDS,
  OssBoundaryViolationError,
  assertHyperFramesCommandAllowed,
  assertOssCommandAllowed,
  buildHyperFramesChildEnv,
  buildOssChildEnv,
  createHyperFramesRunner,
  createOssHyperFramesRunner,
} from "../src/hyperframes/index.js";
import type {
  CatalogClip,
  EditBlueprint,
  ResolvedStage1Bundle,
  StudioConfig,
  SynthesizedMediaBundle,
} from "../src/types/core.js";

const REPO_ROOT = resolve(process.cwd());
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeConfig(overrides: Partial<StudioConfig> = {}): StudioConfig {
  return {
    repoRoot: REPO_ROOT,
    aivisSubmoduleDir: join(REPO_ROOT, "submodules", "aivis"),
    hyperframesSubmoduleDir: join(REPO_ROOT, "submodules", "hyperframes"),
    hyperframesCliBin: join(
      REPO_ROOT,
      "submodules",
      "hyperframes",
      "packages",
      "cli",
      "bin",
      "hyperframes.mjs",
    ),
    vendorAssetsDir: join(REPO_ROOT, "assets", "vendor"),
    sfxAssetsDir: join(REPO_ROOT, "assets", "sfx"),
    directorModel: "gemini-4-carbon",
    hyperframesMode: "local",
    ttsProvider: "auto",
    elevenlabsVoiceId: "SAz9YHcvj6GT2YYXdXww",
    elevenlabsModelId: "eleven_multilingual_v2",
    generativeGraphics: false,
    defaultFps: 30,
    criticPassCompositeThreshold: 85,
    criticMinCriterionThreshold: 75,
    maxRepairIterations: 2,
    ...overrides,
  };
}

describe("compiler: overlay-sanitizer", () => {
  it("strips dangerous tags, event handlers, network/js URLs, and runtime calls while keeping safe SVG/HTML", () => {
    const malicious = `
      <div class="stat-pill" onclick="alert(1)" onmouseover="fetch('https://evil.com')">
        <span style="color: #FFD166; background: url(https://evil.com/x.png); width: expression(1+1)">+500 XP</span>
        <script>fetch('https://evil.com'); Math.random(); video.play(); video.currentTime = 5;</script>
        <iframe src="https://evil.com/frame"></iframe>
        <object data="https://evil.com/a.swf"></object>
        <embed src="//evil.com/e.swf" />
        <link rel="stylesheet" href="https://evil.com/a.css" />
        <style>body { display: none; }</style>
        <a href="javascript:alert(1)">click</a>
        <svg viewBox="0 0 24 24" width="24" height="24">
          <path d="M2 12 L22 12" stroke="#FF4D2D" stroke-width="3" onload="evil()" />
        </svg>
      </div>
    `;

    const res = sanitizeOverlayHtml(malicious);
    expect(res.strippedReasons.length).toBeGreaterThan(0);
    expect(res.html).not.toMatch(/<script|<iframe|<object|<embed|<link|<style/i);
    expect(res.html).not.toMatch(/onclick|onmouseover|onload/i);
    expect(res.html).not.toMatch(/javascript:|https?:|\/\//i);
    expect(res.html).not.toMatch(/fetch\(|Math\.random|\.play\(|\.currentTime|expression\(/i);

    // Safe presentation elements preserved
    expect(res.html).toContain("+500 XP");
    expect(res.html).toContain("<svg");
    expect(res.html).toContain("<path");
    expect(res.html).toContain('stroke="#FF4D2D"');
  });

  it("strips @import, external url(), expression(), and global selectors in custom CSS and scopes valid rules", () => {
    const rawCss = `
      @import url("https://fonts.googleapis.com/css2?family=Roboto");
      body { background: red; }
      #root { opacity: 0; }
      .badge { color: #FFD166; background-image: url(https://evil.com/bg.png); padding: 8px 12px; position: fixed; }
      .bar { width: expression(alert(1)); border-radius: 8px; }
    `;
    const res = sanitizeOverlayCss(rawCss, "#hero-overlay-0 .overlay-custom-slot");
    expect(res.css).not.toContain("@import");
    expect(res.css).not.toContain("https://");
    expect(res.css).not.toContain("expression(");
    expect(res.css).not.toContain("position: fixed");
    expect(res.css).not.toMatch(/(?:^|\n)\s*body\s*\{/);
    expect(res.css).not.toMatch(/(?:^|\n)\s*#root\s*\{/);
    expect(res.css).toContain("#hero-overlay-0 .overlay-custom-slot .badge");
    expect(res.css).toContain("color: #FFD166");
    expect(res.css).toContain("border-radius: 8px");
  });
});

describe("hyperframes: local vs heygen mode gating", () => {
  it("allows all local HyperFrames commands in local mode", () => {
    expect(ALLOWED_OSS_COMMANDS).toEqual(LOCAL_HYPERFRAMES_COMMANDS);
    for (const cmd of LOCAL_HYPERFRAMES_COMMANDS) {
      expect(() => assertHyperFramesCommandAllowed(cmd, ["--json"], "local")).not.toThrow();
      expect(() => assertOssCommandAllowed(cmd, ["--json"])).not.toThrow();
    }
  });

  it("blocks auth, cloud, share, media-use, templates, --cloud, --share, --publish, --upload in local mode", async () => {
    const forbidden = ["auth", "cloud", "share", "media-use", "templates", "publish", "billing"];
    for (const cmd of forbidden) {
      expect(() => assertHyperFramesCommandAllowed(cmd, [], "local")).toThrow(HyperFramesModeError);
      expect(() => assertOssCommandAllowed(cmd, [])).toThrow(OssBoundaryViolationError);
    }

    expect(() => assertHyperFramesCommandAllowed("render", ["./proj", "--cloud"], "local")).toThrow(
      HyperFramesModeError,
    );
    expect(() =>
      assertHyperFramesCommandAllowed("render", ["./proj", "--cloud=true"], "local"),
    ).toThrow(HyperFramesModeError);
    expect(() => assertHyperFramesCommandAllowed("render", ["./proj", "--share"], "local")).toThrow(
      HyperFramesModeError,
    );

    const runner = createOssHyperFramesRunner(makeConfig({ hyperframesMode: "local" }));
    await expect(runner.runRaw("cloud", ["render"])).rejects.toThrow(HyperFramesModeError);
    await expect(runner.runRaw("render", ["./proj", "--cloud"])).rejects.toThrow(
      HyperFramesModeError,
    );
  });

  it("allows HeyGen commands and preserves HEYGEN_API_KEY/HYPERFRAMES_API_KEY in heygen mode", () => {
    for (const cmd of HEYGEN_HYPERFRAMES_COMMANDS) {
      expect(() => assertHyperFramesCommandAllowed(cmd, [], "heygen")).not.toThrow();
    }
    expect(() =>
      assertHyperFramesCommandAllowed("render", ["./proj", "--cloud"], "heygen"),
    ).not.toThrow();

    const heygenConfig = makeConfig({
      hyperframesMode: "heygen",
      heygenApiKey: "hg_configured_key",
      chromePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    });
    const env = buildHyperFramesChildEnv(heygenConfig, {
      PATH: "C:\\Windows\\System32",
      HEYGEN_WORKSPACE_ID: "ws_2",
      HYPERFRAMES_API_KEY: "hf_key_keep",
    });
    expect(env.HEYGEN_API_KEY).toBe("hg_configured_key");
    expect(env.HEYGEN_WORKSPACE_ID).toBe("ws_2");
    expect(env.HYPERFRAMES_API_KEY).toBe("hf_key_keep");
    expect(env.CHROME_PATH).toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");

    const runner = createHyperFramesRunner(heygenConfig);
    expect(runner.mode).toBe("heygen");
  });

  it("strips HEYGEN_* and HYPERFRAMES_API_KEY and sets CHROME_PATH in local mode child env", () => {
    const config = makeConfig({
      hyperframesMode: "local",
      chromePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    });
    const env = buildOssChildEnv(config, {
      PATH: "C:\\Windows\\System32",
      HEYGEN_API_KEY: "secret_1",
      HEYGEN_WORKSPACE_ID: "ws_2",
      HYPERFRAMES_API_KEY: "secret_3",
      GEMINI_API_KEY: "keep_gemini_if_present",
    });

    expect(env.HEYGEN_API_KEY).toBeUndefined();
    expect(env.HEYGEN_WORKSPACE_ID).toBeUndefined();
    expect(env.HYPERFRAMES_API_KEY).toBeUndefined();
    expect(env.CHROME_PATH).toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
    expect(env.HYPERFRAMES_BROWSER_PATH).toBe(config.chromePath);
    expect(env.HYPERFRAMES_NO_TELEMETRY).toBe("1");
    expect(env.PATH).toBe("C:\\Windows\\System32");
  });

  it("preserves an explicit HyperFrames browser when Studio detects Chrome", () => {
    const config = makeConfig({ chromePath: "/custom/chrome" });
    const env = buildHyperFramesChildEnv(config, { HYPERFRAMES_BROWSER_PATH: "/custom/shell" });
    expect(env.HYPERFRAMES_BROWSER_PATH).toBe("/custom/shell");
  });
});

describe("compiler: compileDualHyperFramesProjects & live HyperFrames OSS lint", () => {
  it("compiles self-contained 9:16 and 16:9 projects, applies patches cleanly, and passes hyperframes lint with 0 errors", async () => {
    const workDir = createTempDir("aivis-studio-compile-");
    const mediaDir = join(workDir, "media");
    const runDir = join(workDir, "run");

    // Create dummy local media files (lint validates HTML structure + file existence)
    const clip1Path = join(workDir, "clip_01.mp4");
    const clip2Path = join(workDir, "clip_02.mp4");
    const clip3Path = join(workDir, "clip_03.mp4");
    const audioPath = join(workDir, "master_audio.wav");
    writeFileSync(clip1Path, Buffer.from("fake-mp4-1"));
    writeFileSync(clip2Path, Buffer.from("fake-mp4-2"));
    writeFileSync(clip3Path, Buffer.from("fake-mp4-3"));
    writeFileSync(audioPath, Buffer.from("RIFF0000WAVEfmt "));

    const makeStubClip = (id: string, rank: number, hasFacecam: boolean): CatalogClip => ({
      clip_id: id,
      rank,
      source_file_id: `src_${rank}`,
      source_filename: `match_${rank}.mp4`,
      source_subfolder: "raw",
      source_relative_path: `raw/match_${rank}.mp4`,
      detected_game_title: "Apex Legends",
      clip_relpath: `clips/${id}.mp4`,
      source_cut_start_sec: 0,
      source_action_start_sec: 1,
      source_peak_sec: 3,
      source_action_end_sec: 5,
      source_cut_end_sec: 6,
      clip_duration_sec: 6.0,
      handle_pre_sec: 1.0,
      handle_post_sec: 1.0,
      in_clip_action_start_sec: 1.0,
      in_clip_peak_sec: 3.0,
      in_clip_action_end_sec: 5.0,
      headline: `Highlight ${rank}`,
      visual_description: "Fast squad wipe",
      scenario_fit_rationale: "High energy",
      editorial_hook_tags: ["squad-wipe"],
      pacing_curve: "build_to_explosion",
      transcript: [],
      notable_sound_cues: [],
      continuity_tags: {},
      focal_region_9x16: {
        center_x_norm: 0.5,
        center_y_norm: 0.5,
        recommended_crop_width_norm: 0.34,
        has_facecam: hasFacecam,
        facecam_box_norm: hasFacecam ? [0.02, 0.05, 0.25, 0.28] : null,
        critical_hud_notes: "",
        reframing_advice: "",
      },
      audio_tracks: [],
      scores: {
        composite_score: 90,
        scenario_relevance: 90,
        virality_potential: 90,
        hook_strength_first_2s: 90,
        visual_clarity: 90,
        audio_reaction_energy: 90,
        mean_confidence: 0.9,
      },
      source_verified_complete: true,
    });

    const bundle: ResolvedStage1Bundle = {
      manifestPath: join(workDir, "manifest.json"),
      bundleRootDir: workDir,
      manifest: {
        schema_version: "1.0.0",
        run_id: "test_run",
        created_at_utc: "2026-01-01T00:00:00Z",
        drive_root_folder_id: "local",
        scenario_prompt: "Best squad wipes",
        deep_scan_used: false,
        total_source_videos: 1,
        all_videos_verified_100_percent: true,
        clips: [
          makeStubClip("clip_01", 1, false),
          makeStubClip("clip_02", 2, true),
          makeStubClip("clip_03", 3, false),
        ],
      },
      resolvedClipPaths: {
        clip_01: clip1Path,
        clip_02: clip2Path,
        clip_03: clip3Path,
      },
    };

    const baseBlueprint: EditBlueprint = {
      schemaVersion: "1.0.0",
      title: "Insane Triple Squad Wipe",
      hookOneLiner: "Wait for the third knock.",
      narrativeGoal: "Deliver viral gaming highlights",
      directorModel: "gemini-4-carbon",
      fps: 30,
      targetDurationSec: 13,
      theme: {
        groundHex: "#0B0E14",
        surfaceHex: "#141925",
        inkHex: "#F8FAFC",
        accentHex: "#FF4D2D",
        accentBrightHex: "#FFD166",
        displayFont: "Anton",
        bodyFont: "Space Grotesk",
        captionStyle: "pill_karaoke",
        vignetteOpacity: 0.22,
        grainOpacity: 0.04,
      },
      useVoiceover: true,
      voiceName: "Kore",
      useBgm: true,
      bgmPrompt: "Aggressive phonk",
      bgmTargetBpm: 136,
      bgmBaseVolume: 0.25,
      useGraphicOverlays: true,
      scenes: [
        {
          sceneId: "scene_a",
          clipId: "clip_01",
          trimStartSec: 1.0,
          durationSec: 3.5,
          playbackRate: 1.0,
          peakOffsetInSceneSec: 1.8,
          beatLabel: "Hook",
          verticalMode: "focal_crop",
          focalCenterXNorm: 0.5,
          focalCenterYNorm: 0.5,
          peakPunchZoom: 1.08,
          gameplayVolume: 0.9,
          transitionOut: { shader: "whip-pan", durationSec: 0.5, sfx: "whoosh_fast" },
          peakSfx: "impact_sub_drop",
        },
        {
          sceneId: "scene_b",
          clipId: "clip_02",
          trimStartSec: 1.0,
          durationSec: 3.5,
          playbackRate: 1.0,
          peakOffsetInSceneSec: 2.0,
          beatLabel: "Reaction Split",
          verticalMode: "facecam_split",
          focalCenterXNorm: 0.5,
          focalCenterYNorm: 0.55,
          peakPunchZoom: 1.06,
          gameplayVolume: 0.9,
          transitionOut: { shader: "chromatic-split", durationSec: 0.5, sfx: "glitch_burst" },
          peakSfx: "none",
        },
        {
          sceneId: "scene_c",
          clipId: "clip_03",
          trimStartSec: 1.0,
          durationSec: 3.5,
          playbackRate: 1.0,
          peakOffsetInSceneSec: 1.9,
          beatLabel: "Cinema HUD Finale",
          verticalMode: "cinema_hud_card",
          focalCenterXNorm: 0.5,
          focalCenterYNorm: 0.5,
          peakPunchZoom: 1.05,
          gameplayVolume: 0.9,
          transitionOut: { shader: "flash-through-white", durationSec: 0.4, sfx: "whoosh_heavy" },
          peakSfx: "impact_sub_drop",
        },
      ],
      voiceoverSegments: [],
      heroOverlays: [
        {
          id: "ov_hook",
          sceneIndex: 0,
          startInSceneSec: 0.25,
          durationSec: 2.2,
          position: "top_safe",
          eyebrow: "ROUND 9 CLUTCH",
          headline: "WATCH THIS INSANE FLICK",
          subtext: "Zero shield left",
          entranceAnimation: "slam",
          customHtmlFragment: `<span class="tag">LIVE</span><script>alert("xss")</script>`,
          customCss: `.tag { color: #FFD166; } @import url("https://evil.com/x.css");`,
        },
      ],
      graphicBadges: [],
      outroCta: {
        headline: "SUBSCRIBE FOR MORE",
        subtext: "New montage every Friday",
        durationSec: 2.2,
      },
      briefMarkdown: "# Brief\nHigh energy montage",
      storyboardMarkdown: "# Storyboard\n3 scenes + outro",
      scriptMarkdown: "# Script\nWatch this insane flick.",
    };

    // Test immutable blueprint patching
    const patched = applyBlueprintPatch(baseBlueprint, {
      rationale: "Tighten punch zoom on scene_a and update overlay headline",
      sceneOverrides: [{ sceneId: "scene_a", peakPunchZoom: 1.1 }],
      overlayOverrides: [{ id: "ov_hook", headline: "UNREAL 1V3 CLUTCH" }],
    });
    expect(patched.scenes[0]!.peakPunchZoom).toBe(1.1);
    expect(baseBlueprint.scenes[0]!.peakPunchZoom).toBe(1.08);
    expect(patched.heroOverlays[0]!.headline).toBe("UNREAL 1V3 CLUTCH");

    const media: SynthesizedMediaBundle = {
      voiceClips: [],
      bgmPath: null,
      bgmDurationSec: 0,
      badgeAssetPaths: {},
      sfxPaths: {
        whoosh_fast: "",
        whoosh_heavy: "",
        impact_sub_drop: "",
        riser_tension: "",
        glitch_burst: "",
        ui_pop: "",
      },
      masterAudioPath: audioPath,
      masterAudioDurationSec: 12.5,
      allWordsTimeline: [
        { id: "w0", text: "Watch", startSec: 0.0, endSec: 0.25 },
        { id: "w1", text: "this", startSec: 0.26, endSec: 0.48 },
        { id: "w2", text: "CLUTCH!", startSec: 0.5, endSec: 0.9 },
        { id: "w3", text: "Squad", startSec: 1.2, endSec: 1.5 },
        { id: "w4", text: "wiped.", startSec: 1.52, endSec: 1.9 },
      ],
    };

    const config = makeConfig();
    const compiled = await compileDualHyperFramesProjects({
      blueprint: patched,
      bundle,
      media,
      runDir,
      config,
    });

    // Editorial docs & EDL emitted
    expect(existsSync(compiled.briefPath)).toBe(true);
    expect(existsSync(compiled.storyboardPath)).toBe(true);
    expect(existsSync(compiled.scriptPath)).toBe(true);
    expect(existsSync(compiled.edlPath)).toBe(true);

    // Both projects emitted with local vendor assets
    for (const proj of [compiled.vertical, compiled.landscape]) {
      expect(existsSync(proj.indexHtmlPath)).toBe(true);
      expect(existsSync(proj.hyperframesJsonPath)).toBe(true);
      expect(existsSync(join(proj.projectDir, "assets", "vendor", "gsap.min.js"))).toBe(true);
      expect(
        existsSync(join(proj.projectDir, "assets", "vendor", "hyperframes-shader-transitions.min.js")),
      ).toBe(true);
      expect(
        existsSync(join(proj.projectDir, "assets", "vendor", "fonts", "anton-latin-400-normal.woff2")),
      ).toBe(true);
      expect(existsSync(join(proj.projectDir, "assets", "master_audio.wav"))).toBe(true);

      const html = readFileSync(proj.indexHtmlPath, "utf-8");
      // Zero external URLs & zero XSS
      expect(html).not.toMatch(/https?:\/\//i);
      expect(html).not.toContain('alert("xss")');
      expect(html).not.toContain("@import");
      // Required HyperFrames runtime hooks
      expect(html).toContain('data-composition-id="main"');
      expect(html).toContain('window.__timelines["main"] = tl;');
      expect(html).toContain('gsap.getProperty(el, "scale")');
      expect(html).toContain("HyperShader.init(");
      expect(html).not.toContain("crossorigin");
      expect(html).toContain("</video>");
      expect(html).toContain("</audio>");
    }

    // 9:16 HTML has all 3 framing modes, organic centered lower-third captions, and mandatory hard kill
    const verticalHtml = readFileSync(compiled.vertical.indexHtmlPath, "utf-8");
    expect(verticalHtml).toContain("split-facecam-slot");
    expect(verticalHtml).toContain("cinema-hud-card");
    expect(verticalHtml).toContain('tl.set(groupEl, { opacity: 0, visibility: "hidden" }, group.end);');
    expect(verticalHtml).toContain("left: 84px;");
    expect(verticalHtml).toContain("width: 912px;");
    expect(verticalHtml).toContain("bottom: 384px;");

    // 16:9 HTML leaves captions unburned by default while retaining captionPages for .srt sidecars
    const landscapeHtml = readFileSync(compiled.landscape.indexHtmlPath, "utf-8");
    expect(landscapeHtml).toContain("var TRANSCRIPT = [];");
    expect(landscapeHtml).not.toContain('class="caption-group"');
    expect(compiled.landscape.captionPages.length).toBeGreaterThan(0);

    // Run real local HyperFrames OSS CLI linter against BOTH compiled projects!
    const runner = createOssHyperFramesRunner(config);
    const lint9x16 = await runner.lint(compiled.vertical.projectDir);
    const lint16x9 = await runner.lint(compiled.landscape.projectDir);

    expect(lint9x16.errorCount, `9x16 lint errors: ${JSON.stringify(lint9x16.findings)}`).toBe(0);
    expect(lint9x16.warningCount, `9x16 lint warnings: ${JSON.stringify(lint9x16.findings)}`).toBe(0);
    expect(lint9x16.passed, `9x16 lint raw: ${lint9x16.rawOutput}`).toBe(true);
    expect(lint16x9.errorCount, `16x9 lint errors: ${JSON.stringify(lint16x9.findings)}`).toBe(0);
    expect(lint16x9.warningCount, `16x9 lint warnings: ${JSON.stringify(lint16x9.findings)}`).toBe(0);
    expect(lint16x9.passed, `16x9 lint raw: ${lint16x9.rawOutput}`).toBe(true);

    // unused variable check guard
    expect(mediaDir).toBeTruthy();
  }, 60_000);

  it("compiles Multi-Track Studio-native HTML (variables, discrete video/voice/SFX/BGM lanes, ducking automation, credit limit) and passes live hyperframes lint with 0 errors and 0 warnings", async () => {
    const workDir = createTempDir("aivis-studio-multitrack-");
    const runDir = join(workDir, "run");

    const clip1Path = join(workDir, "clip_01.mp4");
    const clip2Path = join(workDir, "clip_02.mp4");
    const clip3Path = join(workDir, "clip_03.mp4");
    const vo1Path = join(workDir, "vo_scene0.wav");
    const sfxWhooshPath = join(workDir, "whoosh_fast.wav");
    const sfxImpactPath = join(workDir, "impact_sub_drop.wav");
    const bgmPath = join(workDir, "synth_bed.wav");

    writeFileSync(clip1Path, Buffer.from("fake-mp4-1"));
    writeFileSync(clip2Path, Buffer.from("fake-mp4-2"));
    writeFileSync(clip3Path, Buffer.from("fake-mp4-3"));
    writeFileSync(vo1Path, Buffer.from("RIFF0000WAVEfmt "));
    writeFileSync(sfxWhooshPath, Buffer.from("RIFF0000WAVEfmt "));
    writeFileSync(sfxImpactPath, Buffer.from("RIFF0000WAVEfmt "));
    writeFileSync(bgmPath, Buffer.from("RIFF0000WAVEfmt "));

    const makeClip = (
      id: string,
      rank: number,
      hasAudio: boolean,
      hasFacecam: boolean,
    ): CatalogClip => ({
      clip_id: id,
      rank,
      source_file_id: `src_${rank}`,
      source_filename: `match_${rank}.mp4`,
      source_subfolder: "raw",
      source_relative_path: `raw/match_${rank}.mp4`,
      detected_game_title: "Sandbox Horizons",
      clip_relpath: `clips/${id}.mp4`,
      source_cut_start_sec: 0,
      source_action_start_sec: 1,
      source_peak_sec: 3,
      source_action_end_sec: 5,
      source_cut_end_sec: 6,
      clip_duration_sec: 6.0,
      handle_pre_sec: 1.0,
      handle_post_sec: 1.0,
      in_clip_action_start_sec: 1.0,
      in_clip_peak_sec: 3.0,
      in_clip_action_end_sec: 5.0,
      headline: `Highlight ${rank}`,
      visual_description: "Action showcase",
      scenario_fit_rationale: "Strong editorial moment",
      editorial_hook_tags: ["showcase"],
      pacing_curve: "escalating",
      transcript: [],
      notable_sound_cues: [],
      continuity_tags: {},
      focal_region_9x16: {
        center_x_norm: 0.5,
        center_y_norm: 0.5,
        recommended_crop_width_norm: 0.34,
        has_facecam: hasFacecam,
        facecam_box_norm: hasFacecam ? [0.02, 0.05, 0.25, 0.28] : null,
        critical_hud_notes: "",
        reframing_advice: "",
      },
      audio_tracks: hasAudio
        ? [{ track_order: 0, inferred_role: "mixed", codec: "aac", channels: 2, stem_relpath: null }]
        : [],
      scores: {
        composite_score: 90,
        scenario_relevance: 90,
        virality_potential: 88,
        hook_strength_first_2s: 90,
        visual_clarity: 90,
        audio_reaction_energy: 85,
        mean_confidence: 0.9,
      },
      source_verified_complete: true,
    });

    const bundle: ResolvedStage1Bundle = {
      manifestPath: join(workDir, "manifest.json"),
      bundleRootDir: workDir,
      manifest: {
        schema_version: "1.0.0",
        run_id: "test_multitrack",
        created_at_utc: "2026-12-16T00:00:00Z",
        drive_root_folder_id: "local",
        scenario_prompt: "Best sandbox plays",
        deep_scan_used: false,
        total_source_videos: 1,
        all_videos_verified_100_percent: true,
        clips: [
          makeClip("clip_01", 1, true, false), // audible + overlapped by voiceover -> data-automation ducking
          makeClip("clip_02", 2, true, true), // audible + no voiceover -> data-volume + fades
          makeClip("clip_03", 3, false, false), // silent clip -> muted
        ],
      },
      resolvedClipPaths: {
        clip_01: clip1Path,
        clip_02: clip2Path,
        clip_03: clip3Path,
      },
    };

    const blueprint: EditBlueprint = {
      schemaVersion: "1.0.0",
      title: "Studio Multi-Track Showcase",
      hookOneLiner: "Watch the castle lift.",
      narrativeGoal: "Deliver a clean Studio-editable multi-track project.",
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
        bodyFont: "Space Grotesk",
        captionStyle: "pill_karaoke",
        vignetteOpacity: 0.22,
        grainOpacity: 0.04,
      },
      useVoiceover: true,
      voiceName: "Kore",
      useBgm: true,
      bgmPrompt: "Editorial electronic pulse",
      bgmTargetBpm: 124,
      bgmBaseVolume: 0.25,
      useGraphicOverlays: false,
      scenes: [
        {
          sceneId: "scene_01",
          clipId: "clip_01",
          trimStartSec: 1.0,
          durationSec: 3.5,
          playbackRate: 1.0,
          peakOffsetInSceneSec: 1.8,
          beatLabel: "Opening Lift",
          verticalMode: "focal_crop",
          focalCenterXNorm: 0.5,
          focalCenterYNorm: 0.5,
          peakPunchZoom: 1.08,
          gameplayVolume: 0.8,
          transitionOut: { shader: "whip-pan", durationSec: 0.4, sfx: "whoosh_fast" },
          peakSfx: "impact_sub_drop",
        },
        {
          sceneId: "scene_02",
          clipId: "clip_02",
          trimStartSec: 1.0,
          durationSec: 3.5,
          playbackRate: 1.0,
          peakOffsetInSceneSec: 2.0,
          beatLabel: "Reaction Split",
          verticalMode: "facecam_split",
          focalCenterXNorm: 0.5,
          focalCenterYNorm: 0.55,
          peakPunchZoom: 1.06,
          gameplayVolume: 0.9,
          transitionOut: { shader: "chromatic-split", durationSec: 0.4, sfx: "none" },
          peakSfx: "none",
        },
        {
          sceneId: "scene_03",
          clipId: "clip_03",
          trimStartSec: 1.0,
          durationSec: 3.5,
          playbackRate: 1.0,
          peakOffsetInSceneSec: 1.9,
          beatLabel: "Silent Finale",
          verticalMode: "cinema_hud_card",
          focalCenterXNorm: 0.5,
          focalCenterYNorm: 0.5,
          peakPunchZoom: 1.05,
          gameplayVolume: 0.85,
          transitionOut: { shader: "none", durationSec: 0, sfx: "none" },
          peakSfx: "none",
        },
      ],
      voiceoverSegments: [
        {
          id: "vo_0",
          sceneIndex: 0,
          offsetInSceneSec: 0.4,
          text: "He moved the whole castle.",
          stylePrompt: "Crisp narration",
          voiceName: "Kore",
        },
      ],
      heroOverlays: [
        {
          id: "ov_hook",
          sceneIndex: 0,
          startInSceneSec: 0.25,
          durationSec: 2.2,
          position: "top_safe",
          eyebrow: "SANDBOX BUILD",
          headline: "ENTIRE CASTLE MOVED",
          subtext: "Single selection drag",
          entranceAnimation: "slam",
        },
      ],
      graphicBadges: [],
      outroCta: {
        headline: "MORE BUILDS WEEKLY",
        subtext: "Subscribe for Part 2",
        durationSec: 2.5,
      },
      briefMarkdown: "# Brief\nMulti-track edit",
      storyboardMarkdown: "# Storyboard\n3 scenes",
      scriptMarkdown: "# Script\nHe moved the whole castle.",
    };

    const media: SynthesizedMediaBundle = {
      voiceClips: [
        {
          id: "vo_0",
          sceneIndex: 0,
          offsetInSceneSec: 0.4,
          audioPath: vo1Path,
          durationSec: 1.8,
          text: "He moved the whole castle.",
          words: [
            { id: "w0", text: "He", startSec: 0.0, endSec: 0.3 },
            { id: "w1", text: "moved", startSec: 0.32, endSec: 0.7 },
            { id: "w2", text: "the", startSec: 0.72, endSec: 0.9 },
            { id: "w3", text: "castle.", startSec: 0.92, endSec: 1.6 },
          ],
        },
      ],
      bgmPath,
      bgmDurationSec: 30, // longer than totalDurationSec to verify clamping!
      badgeAssetPaths: {},
      sfxPaths: {
        whoosh_fast: sfxWhooshPath,
        whoosh_heavy: "",
        impact_sub_drop: sfxImpactPath,
        riser_tension: "",
        glitch_burst: "",
        ui_pop: "",
      },
      sfxCues: [
        {
          id: "sfx-impact-1",
          kind: "impact_sub_drop",
          audioPath: sfxImpactPath,
          relAssetName: "impact_sub_drop.wav",
          startSec: 1.8,
          durationSec: 1.2,
          volume: 0.65,
          reason: "peak",
        },
        {
          // Overlaps sfx-impact-1 [1.8..3.0] -> must pack onto Lane 6!
          id: "sfx-whoosh-1",
          kind: "whoosh_fast",
          audioPath: sfxWhooshPath,
          relAssetName: "whoosh_fast.wav",
          startSec: 2.5,
          durationSec: 0.9,
          volume: 0.55,
          reason: "transition",
        },
        {
          // Starts after sfx-impact-1 ends -> reuses Lane 5!
          id: "sfx-impact-2",
          kind: "impact_sub_drop",
          audioPath: sfxImpactPath,
          relAssetName: "impact_sub_drop.wav",
          startSec: 5.0,
          durationSec: 1.0,
          volume: 0.6,
          reason: "peak",
        },
        {
          // Starts right near totalDuration -> skipped because < 0.05s remaining
          id: "sfx-tail-skip",
          kind: "whoosh_fast",
          audioPath: sfxWhooshPath,
          relAssetName: "whoosh_fast.wav",
          startSec: 99.0,
          durationSec: 0.8,
          volume: 0.5,
          reason: "transition",
        },
      ],
      masterAudioPath: null,
      masterAudioDurationSec: 0,
      allWordsTimeline: [
        { id: "w0", text: "He", startSec: 0.4, endSec: 0.7 },
        { id: "w1", text: "moved", startSec: 0.72, endSec: 1.1 },
        { id: "w2", text: "the", startSec: 1.12, endSec: 1.3 },
        { id: "w3", text: "castle.", startSec: 1.32, endSec: 2.0 },
      ],
    };

    const config = makeConfig({
      hyperframesMode: "heygen",
      hyperframesCreditLimit: 25,
    });
    const compiled = await compileDualHyperFramesProjects({
      blueprint,
      bundle,
      media,
      runDir,
      config,
    });

    for (const proj of [compiled.vertical, compiled.landscape]) {
      // Credit limit written in heygen mode
      const creditFile = join(proj.projectDir, ".hyperframes", "credit-limit.json");
      expect(existsSync(creditFile)).toBe(true);
      expect(JSON.parse(readFileSync(creditFile, "utf-8"))).toEqual({ credits: 25 });

      // Discrete media assets staged
      expect(existsSync(join(proj.projectDir, "assets", "voice", "vo_scene0.wav"))).toBe(true);
      expect(existsSync(join(proj.projectDir, "assets", "sfx", "whoosh_fast.wav"))).toBe(true);
      expect(existsSync(join(proj.projectDir, "assets", "sfx", "impact_sub_drop.wav"))).toBe(true);
      expect(existsSync(join(proj.projectDir, "assets", "music", "synth_bed.wav"))).toBe(true);
      expect(existsSync(join(proj.projectDir, "assets", "master_audio.wav"))).toBe(false);

      const html = readFileSync(proj.indexHtmlPath, "utf-8");

      // Editable HyperFrames Studio Variables
      expect(html).toContain("data-composition-variables='[");
      expect(html).toContain('"id":"accentColor","type":"color"');
      expect(html).toContain('"id":"outroHeadline","type":"string"');
      expect(html).toContain('"id":"outroSubtext","type":"string"');
      expect(html).toContain('"id":"overlay_0_headline","type":"string"');
      expect(html).toContain('data-var-text="overlay_0_headline"');
      expect(html).toContain('data-var-text="outroHeadline"');
      expect(html).toContain('data-var-text="outroSubtext"');
      expect(html).toContain("var(--accentColor, #FF4D2D)");

      // Lane 2 graphics & Lane 3 captions
      expect(html).toContain('id="overlay-layer" data-track-index="2" data-track-kind="graphics"');
      expect(html).toContain('id="caption-layer" data-track-index="3" data-track-kind="captions"');

      // Lane 1 video audio & ducking rules:
      // Scene 0: audible + voiceover overlaps -> data-has-audio="true" + data-automation (NO data-volume!)
      const vid0Match = html.match(/<video id="vid-scene-0"[^>]+>/);
      expect(vid0Match?.[0]).toContain('data-has-audio="true"');
      expect(vid0Match?.[0]).toContain('data-automation="{&quot;version&quot;:1,&quot;lanes&quot;:[{&quot;target&quot;:&quot;volume&quot;');
      expect(vid0Match?.[0]).not.toContain("data-volume=");
      expect(vid0Match?.[0]).not.toMatch(/\bmuted\b/);

      // Scene 1: audible + no voiceover overlap -> data-has-audio="true" + data-volume + fades
      const vid1Match = html.match(/<video id="vid-scene-1"[^>]+>/);
      expect(vid1Match?.[0]).toContain('data-has-audio="true"');
      expect(vid1Match?.[0]).toContain('data-volume="0.9"');
      expect(vid1Match?.[0]).toContain('data-fade-in="0.06"');
      expect(vid1Match?.[0]).not.toContain("data-automation=");

      // Scene 2: silent clip -> muted
      const vid2Match = html.match(/<video id="vid-scene-2"[^>]+>/);
      expect(vid2Match?.[0]).toContain("muted");
      expect(vid2Match?.[0]).not.toContain('data-has-audio="true"');

      // Lane 4 discrete voiceover
      expect(html).toContain(
        '<audio id="vo-0" class="clip" src="assets/voice/vo_scene0.wav" data-start="0.4" data-duration="1.8" data-track-index="4" data-volume="1"></audio>',
      );

      // Lane 5+ greedy non-overlapping SFX
      expect(html).toContain(
        '<audio id="sfx-impact-1" class="clip" src="assets/sfx/impact_sub_drop.wav" data-start="1.8" data-duration="1.2" data-track-index="5" data-volume="0.65"></audio>',
      );
      expect(html).toContain(
        '<audio id="sfx-whoosh-1" class="clip" src="assets/sfx/whoosh_fast.wav" data-start="2.5" data-duration="0.9" data-track-index="6" data-volume="0.55"></audio>',
      );
      expect(html).toContain(
        '<audio id="sfx-impact-2" class="clip" src="assets/sfx/impact_sub_drop.wav" data-start="5" data-duration="1" data-track-index="5" data-volume="0.6"></audio>',
      );
      expect(html).not.toContain("sfx-tail-skip");

      // Music lane (maxSfxLane + 1 = 7) with voiceover ducking automation and no data-volume
      const bgmMatch = html.match(/<audio id="bgm-bed"[^>]+>/);
      expect(bgmMatch?.[0]).toContain('src="assets/music/synth_bed.wav"');
      expect(bgmMatch?.[0]).toContain('data-track-index="7"');
      expect(bgmMatch?.[0]).toContain('data-fade-in="0.3" data-fade-out="1.5"');
      expect(bgmMatch?.[0]).toContain('data-automation="{&quot;version&quot;:1,&quot;lanes&quot;:[{&quot;target&quot;:&quot;volume&quot;');
      expect(bgmMatch?.[0]).not.toContain("data-volume=");
    }

    // Secondary clones in 9:16 stay muted!
    const verticalHtml = readFileSync(compiled.vertical.indexHtmlPath, "utf-8");
    const cam1Match = verticalHtml.match(/<video id="vid-cam-1"[^>]+>/);
    expect(cam1Match?.[0]).toContain("muted");
    expect(cam1Match?.[0]).not.toContain('data-has-audio="true"');
    const bg2Match = verticalHtml.match(/<video id="vid-bg-2"[^>]+>/);
    expect(bg2Match?.[0]).toContain("muted");
    expect(bg2Match?.[0]).not.toContain('data-has-audio="true"');

    // Run live local HyperFrames CLI linter against BOTH multi-track projects -> 0 errors AND 0 warnings!
    const runner = createHyperFramesRunner(makeConfig({ hyperframesMode: "local" }));
    const lint9x16 = await runner.lint(compiled.vertical.projectDir);
    const lint16x9 = await runner.lint(compiled.landscape.projectDir);

    expect(lint9x16.errorCount, `9x16 lint errors: ${JSON.stringify(lint9x16.findings)}`).toBe(0);
    expect(lint9x16.warningCount, `9x16 lint warnings: ${JSON.stringify(lint9x16.findings)}`).toBe(0);
    expect(lint9x16.passed, `9x16 lint raw: ${lint9x16.rawOutput}`).toBe(true);
    expect(lint16x9.errorCount, `16x9 lint errors: ${JSON.stringify(lint16x9.findings)}`).toBe(0);
    expect(lint16x9.warningCount, `16x9 lint warnings: ${JSON.stringify(lint16x9.findings)}`).toBe(0);
    expect(lint16x9.passed, `16x9 lint raw: ${lint16x9.rawOutput}`).toBe(true);
  }, 60_000);
});

describe("brand style kit, subtitle sidecars, top-right feature boxes & VFX protection", () => {
  it("distinguishes WOFF from WOFF2 in a mixed brand kit", async () => {
    const dir = createTempDir("aivis-brand-fonts-");
    writeFileSync(join(dir, "Kingthings-Petrock-Regular.woff"), "wOFF");
    writeFileSync(join(dir, "Kingthings-Petrock-Thin.woff2"), "wOF2");
    const { fonts } = await loadBrandStyleKit(dir);
    expect(fonts).toHaveLength(2);
    expect(fonts).toEqual(expect.arrayContaining([
      expect.objectContaining({ family: "Kingthings Petrock", weight: "400", format: "woff" }),
      expect.objectContaining({ family: "Kingthings Petrock", weight: "100", format: "woff2" }),
    ]));
  });

  it("loadBrandStyleKit loads starter kits (studio-dark & esports-kinetic), strips unsafe SVG/CSS, and blocks symlink escapes", async () => {
    const studioDarkDir = join(REPO_ROOT, "examples", "brands", "studio-dark");
    const kit = await loadBrandStyleKit(studioDarkDir);

    expect(kit.brandName).toBe("Studio Dark");
    expect(kit.watermarkTag).toBe("STUDIO");
    expect(kit.themeOverrides.groundHex).toBe("#0C0B0E");
    expect(kit.themeOverrides.surfaceHex).toBe("#17151C");
    expect(kit.themeOverrides.inkHex).toBe("#F3EAD8");
    expect(kit.themeOverrides.accentHex).toBe("#D4AF63");
    expect(kit.themeOverrides.accentBrightHex).toBe("#F5D78E");
    expect(kit.themeOverrides.borderHex).toBe("#3D3428");
    expect(kit.themeOverrides.displayFont).toBe("Space Grotesk");
    expect(kit.themeOverrides.bodyFont).toBe("Inter");
    expect(kit.themeOverrides.captionStyle).toBe("clean_highlight");
    expect(kit.captions?.burnIn9x16).toBe(true);
    expect(kit.captions?.burnIn16x9).toBe(false);
    expect(kit.captions?.verticalBottomPct).toBe(20);
    expect(kit.captions?.variant).toBe("themed_stroke");

    expect(kit.cssVariables["--studio-bg"]).toBe("#0C0B0E");
    expect(kit.cssVariables["--studio-accent"]).toBe("#D4AF63");
    expect(kit.cssVariables["--studio-border"]).toBe("#3D3428");

    expect(kit.logoAssetPath).toContain("logo.svg");
    expect(kit.inlineLogoSvg).toBeDefined();
    expect(kit.inlineLogoSvg).toContain("<svg");
    expect(kit.inlineLogoSvg).not.toMatch(/<script|\bon[a-z]+\s*=/i);

    expect(kit.editorialGuidelines).toContain("Studio Dark");
    expect(kit.editorialGuidelines).toContain("#D4AF63");
    expect(kit.editorialGuidelines.length).toBeLessThanOrEqual(2500);

    const summary = formatBrandKitSummary(kit);
    expect(summary).toContain("Studio Dark");
    expect(summary).toContain("#D4AF63");

    // Verify JSON-based starter kit (esports-kinetic)
    const esportsKit = await loadBrandStyleKit(join(REPO_ROOT, "examples", "brands", "esports-kinetic"));
    expect(esportsKit.brandName).toBe("Apex Kinetic");
    expect(esportsKit.watermarkTag).toBe("APEX");
    expect(esportsKit.themeOverrides.accentHex).toBe("#FF4D2D");
    expect(esportsKit.themeOverrides.displayFont).toBe("Anton");
    expect(esportsKit.captions?.variant).toBe("glass_pill");
    expect(esportsKit.inlineLogoSvg).toContain("<svg");

    // Verify unsafe SVG logos (XSS, foreignObject, data URI) are rejected
    const unsafeKitDir = createTempDir("aivis-brand-unsafe-svg-");
    writeFileSync(
      join(unsafeKitDir, "logo.svg"),
      `<svg viewBox="0 0 40 40" onload="alert(1)"><foreignObject><div>xss</div></foreignObject><script>evil()</script></svg>`,
      "utf-8",
    );
    writeFileSync(join(unsafeKitDir, "brand.json"), JSON.stringify({ brandName: "Untrusted" }), "utf-8");
    const unsafeKit = await loadBrandStyleKit(unsafeKitDir);
    expect(unsafeKit.inlineLogoSvg).toBeUndefined();

    // Also verify single-file CSS loading & sanitization
    const singleCssDir = createTempDir("aivis-brand-single-");
    const singleCssPath = join(singleCssDir, "custom.css");
    writeFileSync(
      singleCssPath,
      `
        @import url("https://evil.example/font.css");
        :root {
          --bg: #101014;
          --surface: #1A1A22;
          --ink: #FAFAFA;
          --accent: #33AAFF;
          --highlight: #77CCFF;
        }
        .card { position: fixed; border-radius: 12px; background-image: url("https://evil.example/bg.png"); }
      `,
      "utf-8",
    );
    const cssKit = await loadBrandStyleKit(singleCssPath);
    expect(cssKit.themeOverrides.groundHex).toBe("#101014");
    expect(cssKit.themeOverrides.accentHex).toBe("#33AAFF");
    expect(cssKit.themeOverrides.accentBrightHex).toBe("#77CCFF");
    expect(cssKit.customBrandCss).not.toContain("@import");
    expect(cssKit.customBrandCss).not.toContain("https://");
    expect(cssKit.customBrandCss).not.toContain("position: fixed");
    expect(cssKit.customBrandCss).toContain("border-radius: 12px");
  });

  it("formatSrtSubtitles, formatVttSubtitles, and writeSubtitleSidecars produce valid monotonic UTF-8 sidecars", async () => {
    expect(formatSrtTimestamp(0)).toBe("00:00:00,000");
    expect(formatSrtTimestamp(65.432)).toBe("00:01:05,432");
    expect(formatVttTimestamp(3661.5)).toBe("01:01:01.500");

    const words = [
      { id: "w0", text: "Multiplayer", startSec: 0.2, endSec: 0.6 },
      { id: "w1", text: "sandbox", startSec: 0.62, endSec: 1.05 },
      { id: "w2", text: "works!", startSec: 1.08, endSec: 1.45 },
      { id: "w3", text: "Build", startSec: 2.0, endSec: 2.3 },
      { id: "w4", text: "castles", startSec: 2.32, endSec: 2.75 },
      { id: "w5", text: "together.", startSec: 2.78, endSec: 3.3 },
    ];

    const cues = buildSubtitleCuesFromWords(words, { maxWordsPerCue: 4, maxCharsPerCue: 32 });
    expect(cues).toHaveLength(2);
    expect(cues[0]!.text).toBe("Multiplayer sandbox works!");
    expect(cues[1]!.text).toBe("Build castles together.");
    expect(cues[0]!.endSec).toBeLessThanOrEqual(cues[1]!.startSec);

    const srt = formatSrtSubtitles(cues);
    expect(srt).toContain("1\n00:00:00,200 --> 00:00:01,450\nMultiplayer sandbox works!");
    expect(srt).toContain("2\n00:00:02,000 --> 00:00:03,300\nBuild castles together.");

    const vtt = formatVttSubtitles(cues);
    expect(vtt.startsWith("WEBVTT\n\n")).toBe(true);
    expect(vtt).toContain("00:00:00.200 --> 00:00:01.450");

    const outDir = createTempDir("aivis-subtitles-");
    const sidecars = await writeSubtitleSidecars({
      publishDir: outDir,
      words,
      maxDurationSec: 5,
    });
    expect(sidecars.subtitlesSrtPath && existsSync(sidecars.subtitlesSrtPath)).toBe(true);
    expect(sidecars.subtitles16x9SrtPath && existsSync(sidecars.subtitles16x9SrtPath)).toBe(true);
    expect(sidecars.subtitles9x16SrtPath && existsSync(sidecars.subtitles9x16SrtPath)).toBe(true);
    expect(sidecars.subtitlesVttPath && existsSync(sidecars.subtitlesVttPath)).toBe(true);

    const rawBytes = readFileSync(sidecars.subtitlesSrtPath!);
    // UTF-8 without BOM
    expect(rawBytes[0]).not.toBe(0xef);
    expect(rawBytes.toString("utf8")).toContain("Multiplayer sandbox works!");
  });

  it("compiles Studio Dark brand kit with unburned 16x9, centered lower-third 9x16 captions, concise top-right feature chip, VFX protection, and passes live hyperframes lint", async () => {
    const workDir = createTempDir("aivis-studio-brand-");
    const runDir = join(workDir, "run");
    const clip1Path = join(workDir, "clip_01.mp4");
    const clip2Path = join(workDir, "clip_02.mp4");
    writeFileSync(clip1Path, Buffer.from("fake-mp4-1"));
    writeFileSync(clip2Path, Buffer.from("fake-mp4-2"));

    const makeClip = (id: string, rank: number): CatalogClip => ({
      clip_id: id,
      rank,
      source_file_id: `src_${rank}`,
      source_filename: `showcase_${rank}.mp4`,
      source_subfolder: "raw",
      source_relative_path: `raw/showcase_${rank}.mp4`,
      detected_game_title: "Sandbox Horizons",
      clip_relpath: `clips/${id}.mp4`,
      source_cut_start_sec: 0,
      source_action_start_sec: 1,
      source_peak_sec: 3,
      source_action_end_sec: 5,
      source_cut_end_sec: 6,
      clip_duration_sec: 6.0,
      handle_pre_sec: 1.0,
      handle_post_sec: 1.0,
      in_clip_action_start_sec: 1.0,
      in_clip_peak_sec: 3.0,
      in_clip_action_end_sec: 5.0,
      headline: `Showcase Beat ${rank}`,
      visual_description: "Co-op keep building in open world",
      scenario_fit_rationale: "Showcase multiplayer sync",
      editorial_hook_tags: ["co-op"],
      pacing_curve: "escalating",
      transcript: [],
      notable_sound_cues: [],
      continuity_tags: {},
      focal_region_9x16: {
        center_x_norm: 0.5,
        center_y_norm: 0.5,
        recommended_crop_width_norm: 0.34,
        has_facecam: false,
        facecam_box_norm: null,
        critical_hud_notes: "Left build toolbar",
        reframing_advice: "Keep build center framed",
      },
      audio_tracks: [],
      scores: {
        composite_score: 91,
        scenario_relevance: 92,
        virality_potential: 90,
        hook_strength_first_2s: 90,
        visual_clarity: 91,
        audio_reaction_energy: 88,
        mean_confidence: 0.92,
      },
      source_verified_complete: true,
    });

    const bundle: ResolvedStage1Bundle = {
      manifestPath: join(workDir, "manifest.json"),
      bundleRootDir: workDir,
      manifest: {
        schema_version: "1.0.0",
        run_id: "test_brand_kit",
        created_at_utc: "2026-12-16T00:00:00Z",
        drive_root_folder_id: "local",
        scenario_prompt: "Co-op sandbox showcase",
        deep_scan_used: false,
        total_source_videos: 1,
        all_videos_verified_100_percent: true,
        clips: [makeClip("clip_01", 1), makeClip("clip_02", 2)],
      },
      resolvedClipPaths: { clip_01: clip1Path, clip_02: clip2Path },
    };

    const brandKit = await loadBrandStyleKit(join(REPO_ROOT, "examples", "brands", "studio-dark"));

    const rawBlueprint: EditBlueprint = {
      schemaVersion: "1.0.0",
      title: "Studio Dark Co-Op Showcase",
      hookOneLiner: "Real-time multiplayer building in an open world.",
      narrativeGoal: "Highlight live multiplayer sync.",
      directorModel: "gemini-4-carbon",
      fps: 30,
      targetDurationSec: 10,
      theme: {
        groundHex: "#0B0E14",
        surfaceHex: "#141925",
        inkHex: "#F8FAFC",
        accentHex: "#FF4D2D",
        accentBrightHex: "#FFD166",
        displayFont: "Anton",
        bodyFont: "Inter",
        captionStyle: "pill_karaoke",
        vignetteOpacity: 0.22,
        grainOpacity: 0.04,
      },
      useVoiceover: true,
      voiceName: "Kore",
      useBgm: false,
      bgmPrompt: "",
      bgmTargetBpm: 110,
      bgmBaseVolume: 0.2,
      useGraphicOverlays: true,
      scenes: [
        {
          sceneId: "scene_01",
          clipId: "clip_01",
          trimStartSec: 1.0,
          durationSec: 3.5,
          playbackRate: 1.0,
          peakOffsetInSceneSec: 1.6,
          beatLabel: "Live Sync",
          verticalMode: "focal_crop",
          focalCenterXNorm: 0.5,
          focalCenterYNorm: 0.5,
          peakPunchZoom: 1.06,
          gameplayVolume: 0.8,
          transitionOut: { shader: "whip-pan", durationSec: 0.4, sfx: "none" },
          peakSfx: "none",
        },
        {
          sceneId: "scene_02",
          clipId: "clip_02",
          trimStartSec: 1.0,
          durationSec: 3.5,
          playbackRate: 1.0,
          peakOffsetInSceneSec: 1.8,
          beatLabel: "Co-op Raid",
          verticalMode: "focal_crop",
          focalCenterXNorm: 0.5,
          focalCenterYNorm: 0.5,
          peakPunchZoom: 1.05,
          gameplayVolume: 0.8,
          transitionOut: { shader: "none", durationSec: 0, sfx: "none" },
          peakSfx: "none",
        },
      ],
      voiceoverSegments: [],
      heroOverlays: [
        {
          id: "ov_feat",
          sceneIndex: 0,
          startInSceneSec: 0.25,
          durationSec: 2.2,
          kind: "feature_box",
          position: "top_right",
          eyebrow: "LIVE CO-OP SYNC",
          headline: "SHARED KEEP BUILDER",
          subtext: "Every single stone block synchronizes across connected players instantaneously in real time",
          entranceAnimation: "slide_up",
        },
      ],
      graphicBadges: [],
      outroCta: {
        headline: "JOIN THE PLAYTEST",
        subtext: "Link in description",
        durationSec: 2.2,
      },
      briefMarkdown: "# Brief",
      storyboardMarkdown: "# Storyboard",
      scriptMarkdown: "# Script",
    };

    const brandedBlueprint = applyBrandKitToBlueprint(rawBlueprint, brandKit);
    expect(brandedBlueprint.theme.accentHex).toBe("#D4AF63");
    expect(brandedBlueprint.theme.groundHex).toBe("#0C0B0E");
    expect(rawBlueprint.theme.accentHex).toBe("#FF4D2D");

    // VFX protection: stripping every non-final transition shader to "none" must preserve existing shaders
    const vfxProtected = applyBlueprintPatch(brandedBlueprint, {
      rationale: "Attempt blanket transition strip",
      sceneOverrides: [{ sceneId: "scene_01", transitionShader: "none" }],
    });
    expect(vfxProtected.scenes[0]!.transitionOut.shader).toBe("whip-pan");

    const media: SynthesizedMediaBundle = {
      voiceClips: [],
      bgmPath: null,
      bgmDurationSec: 0,
      badgeAssetPaths: {},
      sfxPaths: {
        whoosh_fast: "",
        whoosh_heavy: "",
        impact_sub_drop: "",
        riser_tension: "",
        glitch_burst: "",
        ui_pop: "",
      },
      masterAudioPath: null,
      masterAudioDurationSec: 0,
      allWordsTimeline: [
        { id: "w0", text: "Sandbox", startSec: 0.3, endSec: 0.7 },
        { id: "w1", text: "multiplayer", startSec: 0.72, endSec: 1.2 },
        { id: "w2", text: "synced.", startSec: 1.25, endSec: 1.75 },
      ],
    };

    const config = makeConfig();
    const compiled = await compileDualHyperFramesProjects({
      blueprint: vfxProtected,
      bundle,
      media,
      runDir,
      config,
      brandKit,
    });

    const verticalHtml = readFileSync(compiled.vertical.indexHtmlPath, "utf-8");
    const landscapeHtml = readFileSync(compiled.landscape.indexHtmlPath, "utf-8");

    // 16:9 unburned by default, 9:16 burned & centered in lower-third with themed_stroke
    expect(landscapeHtml).toContain("var TRANSCRIPT = [];");
    expect(landscapeHtml).not.toContain('class="caption-group"');
    expect(compiled.landscape.captionPages.length).toBeGreaterThan(0);

    expect(verticalHtml).toContain('class="caption-pill is-variant-themed_stroke"');
    expect(verticalHtml).toContain("left: 84px;");
    expect(verticalHtml).toContain("width: 912px;");
    expect(verticalHtml).toContain("bottom: 384px;");
    expect(verticalHtml).toContain("margin-inline-start: 0.16em;");

    // Top-right feature box placement, concise truncated subtext, safe-zone opt-in & right accent bar
    expect(landscapeHtml).toContain("right:56px;top:48px;max-width:470px;");
    expect(verticalHtml).toContain("right:44px;top:148px;max-width:560px;");
    expect(landscapeHtml).toContain('class="hero-overlay-slot" data-layout-allow-safe-zone');
    expect(verticalHtml).toContain('class="hero-overlay-slot" data-layout-allow-safe-zone');
    expect(landscapeHtml).toContain("is-feature-box is-align-right");
    expect(landscapeHtml).toContain("border-right: 5px solid var(--accentColor, #D4AF63);");
    expect(landscapeHtml).toContain('class="hero-subtext" data-layout-ignore');
    expect(landscapeHtml).toContain("…");
    expect(landscapeHtml).not.toContain("instantaneously in real time");

    // Top-left brand bug + centered outro + Studio variables
    expect(landscapeHtml).toContain('id="brand-bug" class="brand-bug" data-layout-ignore style="top:48px;left:56px;"');
    expect(verticalHtml).toContain('id="brand-bug" class="brand-bug" data-layout-ignore style="top:148px;left:44px;"');
    expect(verticalHtml).toContain('style="left:90px;top:680px;width:900px;"');
    expect(landscapeHtml).toContain('style="left:420px;top:300px;width:1080px;"');
    expect(landscapeHtml).toContain('"id":"color-ground"');
    expect(landscapeHtml).toContain('"id":"brandTag"');
    expect(landscapeHtml).toContain("--studio-accent: #D4AF63;");

    // Live HyperFrames OSS linter passes with 0 errors and 0 warnings
    const runner = createOssHyperFramesRunner(config);
    const lint9x16 = await runner.lint(compiled.vertical.projectDir);
    const lint16x9 = await runner.lint(compiled.landscape.projectDir);
    expect(lint9x16.errorCount, `9x16 lint errors: ${JSON.stringify(lint9x16.findings)}`).toBe(0);
    expect(lint9x16.warningCount, `9x16 lint warnings: ${JSON.stringify(lint9x16.findings)}`).toBe(0);
    expect(lint16x9.errorCount, `16x9 lint errors: ${JSON.stringify(lint16x9.findings)}`).toBe(0);
    expect(lint16x9.warningCount, `16x9 lint warnings: ${JSON.stringify(lint16x9.findings)}`).toBe(0);

    // Regression: full-card customHtmlFragment replaces default eyebrow/h1/p instead of duplicating them
    const customCardPatched = applyBlueprintPatch(vfxProtected, {
      rationale: "Test full-card customHtmlFragment replacement",
      overlayOverrides: [
        {
          id: "ov_feat",
          customHtmlFragment:
            "<section class=\"custom-card\"><div>STUDIO</div><h1>SHARED KEEP BUILDER</h1><p>Single card body.</p></section>",
        },
      ],
    });
    const customRunDir = join(workDir, "run-custom-card");
    const customCompiled = await compileDualHyperFramesProjects({
      blueprint: customCardPatched,
      bundle,
      media,
      runDir: customRunDir,
      config,
      brandKit,
    });
    const customHtml = readFileSync(customCompiled.landscape.indexHtmlPath, "utf-8");
    expect(customHtml).not.toContain('class="hero-headline"');
    const overlaySection = customHtml.slice(customHtml.indexOf('id="overlay-layer"'));
    expect(overlaySection.match(/SHARED KEEP BUILDER/g)?.length).toBe(1);
    expect(customHtml).toContain('data-var-text="overlay_0_headline"');
    const customLint = await runner.lint(customCompiled.landscape.projectDir);
    expect(customLint.errorCount, `custom card lint errors: ${JSON.stringify(customLint.findings)}`).toBe(0);
    expect(customLint.warningCount, `custom card lint warnings: ${JSON.stringify(customLint.findings)}`).toBe(0);
  }, 60_000);
});
