import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyBlueprintPatch,
  compileDualHyperFramesProjects,
  sanitizeOverlayCss,
  sanitizeOverlayHtml,
} from "../src/compiler/index.js";
import {
  ALLOWED_OSS_COMMANDS,
  OssBoundaryViolationError,
  assertOssCommandAllowed,
  buildOssChildEnv,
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

function makeConfig(): StudioConfig {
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
    defaultFps: 30,
    criticPassCompositeThreshold: 85,
    criticMinCriterionThreshold: 75,
    maxRepairIterations: 2,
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

describe("hyperframes: OSS boundary fence", () => {
  it("allows only the 8 local OSS commands", () => {
    for (const cmd of ALLOWED_OSS_COMMANDS) {
      expect(() => assertOssCommandAllowed(cmd, ["--json"])).not.toThrow();
    }
  });

  it("blocks auth, cloud, share, publish, billing, lambda, cloudrun, and --cloud immediately", async () => {
    const forbidden = ["auth", "cloud", "share", "publish", "billing", "lambda", "cloudrun"];
    for (const cmd of forbidden) {
      expect(() => assertOssCommandAllowed(cmd, [])).toThrow(OssBoundaryViolationError);
    }

    expect(() => assertOssCommandAllowed("render", ["./proj", "--cloud"])).toThrow(
      OssBoundaryViolationError,
    );
    expect(() => assertOssCommandAllowed("render", ["./proj", "--cloud=true"])).toThrow(
      OssBoundaryViolationError,
    );
    expect(() => assertOssCommandAllowed("render", ["./proj", "--lambda"])).toThrow(
      OssBoundaryViolationError,
    );

    const runner = createOssHyperFramesRunner(makeConfig());
    await expect(runner.runRaw("cloud", ["render"])).rejects.toThrow(OssBoundaryViolationError);
    await expect(runner.runRaw("render", ["./proj", "--cloud"])).rejects.toThrow(
      OssBoundaryViolationError,
    );
  });

  it("strips HEYGEN_* and HYPERFRAMES_API_KEY and sets CHROME_PATH in child env", () => {
    const config = {
      ...makeConfig(),
      chromePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    };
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
    expect(env.HYPERFRAMES_NO_TELEMETRY).toBe("1");
    expect(env.PATH).toBe("C:\\Windows\\System32");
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
      expect(html).toContain("HyperShader.init(");
      expect(html).toContain('tl.set(groupEl, { opacity: 0, visibility: "hidden" }, group.end);');
      expect(html).not.toContain("crossorigin");
      expect(html).toContain("</video>");
      expect(html).toContain("</audio>");
    }

    // 9:16 HTML has all 3 framing modes and safe-zone caption bounds (bottom >= 672px, width <= 660px)
    const verticalHtml = readFileSync(compiled.vertical.indexHtmlPath, "utf-8");
    expect(verticalHtml).toContain("split-facecam-slot");
    expect(verticalHtml).toContain("cinema-hud-card");
    expect(verticalHtml).toContain("left: 120px;");
    expect(verticalHtml).toContain("width: 660px;");
    expect(verticalHtml).toContain("bottom: 684px;");

    // Run real local HyperFrames OSS CLI linter against BOTH compiled projects!
    const runner = createOssHyperFramesRunner(config);
    const lint9x16 = await runner.lint(compiled.vertical.projectDir);
    const lint16x9 = await runner.lint(compiled.landscape.projectDir);

    expect(lint9x16.errorCount, `9x16 lint errors: ${JSON.stringify(lint9x16.findings)}`).toBe(0);
    expect(lint9x16.passed, `9x16 lint raw: ${lint9x16.rawOutput}`).toBe(true);
    expect(lint16x9.errorCount, `16x9 lint errors: ${JSON.stringify(lint16x9.findings)}`).toBe(0);
    expect(lint16x9.passed, `16x9 lint raw: ${lint16x9.rawOutput}`).toBe(true);

    // unused variable check guard
    expect(mediaDir).toBeTruthy();
  }, 60_000);
});
