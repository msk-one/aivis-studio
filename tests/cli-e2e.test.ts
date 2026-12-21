import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildCliProgram } from "../src/cli.js";
import { testCertificate } from "./stage1-fixture.js";
import { loadStudioConfig } from "../src/config.js";
import type { DecisionClientLike } from "../src/critic/index.js";
import {
  HyperFramesModeError,
  type HyperFramesRunner,
} from "../src/hyperframes/index.js";
import {
  runCatchUp,
  runCompose,
  runDoctor,
  runEdit,
  runPlan,
  runProduce,
  runRender,
  runShare,
  scrubErrorMessage,
} from "../src/orchestrator.js";
import { runSetupWizard } from "../src/setup/index.js";
import type {
  BlueprintPatch,
  EditBlueprint,
  PublishCopy,
  Stage1Manifest,
  StudioConfig,
  StudioDirector,
} from "../src/types/core.js";

const execFileAsync = promisify(execFile);

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

async function generateSyntheticMp4(
  outputPath: string,
  width: number,
  height: number,
  durationSec: number,
  volumeDb = -24,
): Promise<void> {
  await mkdir(path.dirname(outputPath), { recursive: true });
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
      `testsrc2=size=${width}x${height}:rate=30:duration=${durationSec}`,
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
      "-af",
      `volume=${volumeDb}dB`,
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
      outputPath,
    ],
    { windowsHide: true },
  );
}

describe("CLI & End-to-End Orchestrator", () => {
  let tmpDir: string;
  let manifestPath: string;
  let runOutDir: string;
  let pngFixturePath: string;

  beforeAll(async () => {
    tmpDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "aivis-cli-e2e-")));
    const bundleDir = path.join(tmpDir, "stage1_bundle");
    const clipsDir = path.join(bundleDir, "clips");
    runOutDir = path.join(tmpDir, "run_output");
    await mkdir(clipsDir, { recursive: true });

    const clipPath = path.join(clipsDir, "clip_01.mp4");
    await generateSyntheticMp4(clipPath, 640, 360, 5, -20);

    pngFixturePath = path.join(tmpDir, "snap.png");
    await writeFile(pngFixturePath, Buffer.from(TINY_PNG_BASE64, "base64"));

    const manifest: Stage1Manifest = {
      schema_version: "1.0.0",
      run_id: "stage1-e2e-001",
      created_at_utc: "2026-01-01T00:00:00Z",
      drive_root_folder_id: "local-synthetic",
      scenario_prompt: "Ranked clutch montage",
      deep_scan_used: false,
      total_source_videos: 1,
      all_videos_verified_100_percent: true,
      source_certificates: [testCertificate("file-1", 5)],
      clips: [
        {
          clip_id: "clip_01",
          rank: 1,
          source_file_id: "file-1",
          source_filename: "match_01.mp4",
          source_subfolder: "",
          source_relative_path: "clips/clip_01.mp4",
          detected_game_title: "Cyber Arena",
          clip_relpath: "clips/clip_01.mp4",
          source_cut_start_sec: 0,
          source_action_start_sec: 0.5,
          source_peak_sec: 2.5,
          source_action_end_sec: 4.5,
          source_cut_end_sec: 5.0,
          clip_duration_sec: 5.0,
          handle_pre_sec: 0.5,
          handle_post_sec: 0.5,
          in_clip_action_start_sec: 0.5,
          in_clip_peak_sec: 2.5,
          in_clip_action_end_sec: 4.5,
          headline: "Insane Final-Round Clutch",
          visual_description: "Player flicks three opponents on point.",
          scenario_fit_rationale: "Direct climax match",
          editorial_hook_tags: ["clutch"],
          pacing_curve: "escalating",
          transcript: [
            {
              start_in_clip_sec: 0.5,
              end_in_clip_sec: 3.5,
              speaker_or_source: "player",
              text: "No way we just won that round",
              tone_or_emotion: "excited",
            },
          ],
          notable_sound_cues: ["headshot"],
          continuity_tags: {},
          focal_region_9x16: {
            center_x_norm: 0.5,
            center_y_norm: 0.5,
            recommended_crop_width_norm: 0.45,
            has_facecam: false,
            facecam_box_norm: null,
            critical_hud_notes: "Killfeed top-right",
            reframing_advice: "Center crosshair",
          },
          audio_tracks: [],
          scores: {
            composite_score: 93,
            scenario_relevance: 95,
            virality_potential: 91,
            hook_strength_first_2s: 92,
            visual_clarity: 90,
            audio_reaction_energy: 88,
            mean_confidence: 0.92,
          },
          source_verified_complete: true,
        },
      ],
    };

    manifestPath = path.join(bundleDir, "manifest.json");
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  });

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")("prints the package version through an npm-style symlink", async () => {
    const bin = path.join(tmpDir, "aivis-studio");
    await symlink(path.resolve("src/cli.ts"), bin);
    const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", bin, "--version"]);
    const pkg = JSON.parse(await readFile("package.json", "utf8"));
    expect(stdout.trim()).toBe(pkg.version);
  });

  it("buildCliProgram exposes the studio commands and shared runtime flags", () => {
    const program = buildCliProgram();
    const names = program.commands.map((c) => c.name()).sort();
    expect(names).toEqual([
      "brand",
      "catch-up",
      "compose",
      "critique",
      "doctor",
      "edit",
      "kino",
      "plan",
      "preview",
      "produce",
      "render",
      "research",
      "review",
      "setup",
      "share",
    ]);

    const review = program.commands.find((c) => c.name() === "review");
    expect(review?.options.map((o) => o.long)).toEqual(expect.arrayContaining([
      "--input", "--output", "--scenario", "--max-clips", "--deep-scan",
    ]));

    const kino = program.commands.find((c) => c.name() === "kino");
    expect(kino?.commands.map((c) => c.name())).toEqual(["export", "open"]);

    const globalFlags = program.options.map((o) => o.long);
    expect(globalFlags).toContain("--auth-mode");
    expect(globalFlags).toContain("--hf-mode");
    expect(globalFlags).toContain("--hf-credit-limit");
    expect(globalFlags).toContain("--tts-provider");
    expect(globalFlags).toContain("--bgm-file");
    expect(globalFlags).toContain("--generative-graphics");
    expect(globalFlags).toContain("--style");
    expect(globalFlags).toContain("--playbook");
    expect(globalFlags).toContain("--burn-captions-16x9");
    expect(globalFlags).toContain("--no-burn-captions-9x16");

    const renderCmd = program.commands.find((c) => c.name() === "render");
    expect(renderCmd?.options.map((o) => o.long)).toContain("--render-target");
    const produceCmd = program.commands.find((c) => c.name() === "produce");
    expect(produceCmd?.options.map((o) => o.long)).toContain("--render-target");
    expect(produceCmd?.options.map((o) => o.long)).toContain("--style");
    expect(produceCmd?.options.map((o) => o.long)).toContain("--playbook");

    const researchCmd = program.commands.find((c) => c.name() === "research");
    const researchFlags = researchCmd?.options.map((o) => o.long) ?? [];
    expect(researchFlags).toContain("--topic");
    expect(researchFlags).toContain("--min-views");
    expect(researchFlags).toContain("--director-model");
    expect(researchFlags).toContain("--reference-video");
    expect(researchFlags).toContain("--output");

    const brandCmd = program.commands.find((c) => c.name() === "brand");
    const inspectCmd = brandCmd?.commands.find((c) => c.name() === "inspect");
    expect(inspectCmd?.options.map((o) => o.long)).toContain("--style");
  });

  it("runDoctor reports HyperFrames mode neutrally and redacts GEMINI, OPENAI, ELEVENLABS & HEYGEN keys", async () => {
    const fakeGeminiKey = ["AIza", "SyFakeSecretValueForTesting1234567890"].join("");
    const fakeOpenAiKey = ["sk-proj-", "FakeSecretOpenAIValue9876543210"].join("");
    const fakeElevenKey = ["sk_", "a1b2c3d4e5f6g7h8i9j0k1l2m3n4"].join("");
    const fakeHeygenKey = ["hg_live_", "FakeHeyGenSecretToken9988776655"].join("");
    const baseCfg = loadStudioConfig();
    const cfg: StudioConfig = {
      ...baseCfg,
      hyperframesMode: "local",
      stage1Backend: "antigravity",
      agyBin: process.execPath,
      geminiApiKey: fakeGeminiKey,
      openaiApiKey: fakeOpenAiKey,
      anthropicApiKey: undefined,
      elevenlabsApiKey: fakeElevenKey,
      heygenApiKey: fakeHeygenKey,
    };

    const report = await runDoctor(cfg);
    expect(report.configSummary.stage1Backend).toBe("antigravity");
    expect(report.checks.find((c) => c.id === "stage1_backend")?.detail).toContain("ignores API keys");
    expect(report.hyperframesMode).toBe("local");
    const modeCheck = report.checks.find((c) => c.id === "hyperframes_mode");
    expect(modeCheck?.status).toBe("pass");
    expect(modeCheck?.detail).toContain("HyperFrames mode: local");
    expect(modeCheck?.detail).toContain("HYPERFRAMES_MODE=heygen");

    const ttsCheck = report.checks.find((c) => c.id === "tts_provider");
    expect(ttsCheck).toBeDefined();

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(fakeGeminiKey);
    expect(serialized).not.toContain(fakeOpenAiKey);
    expect(serialized).not.toContain(fakeElevenKey);
    expect(serialized).not.toContain(fakeHeygenKey);

    const scrubbed = scrubErrorMessage(
      new Error(
        `Request failed using ${fakeGeminiKey}, ${fakeOpenAiKey}, ${fakeElevenKey}, and ${fakeHeygenKey}`,
      ),
      cfg,
    );
    expect(scrubbed).not.toContain(fakeGeminiKey);
    expect(scrubbed).not.toContain(fakeOpenAiKey);
    expect(scrubbed).not.toContain(fakeElevenKey);
    expect(scrubbed).not.toContain(fakeHeygenKey);
  });

  it("runEdit defaults to browser and hands off independent copies only on request", async () => {
    const editRunDir = path.join(tmpDir, "edit_workflow_run");
    const proj9x16 = path.join(editRunDir, "projects", "9x16");
    await mkdir(proj9x16, { recursive: true });
    await writeFile(path.join(proj9x16, "index.html"), "<html></html>", "utf8");

    const desktopRunner: HyperFramesRunner = {
      mode: "local",
      runRaw: vi.fn().mockResolvedValue({
        exitCode: 0,
        stdout: JSON.stringify({ opened: true }),
        stderr: "",
      }),
      lint: vi.fn(),
      check: vi.fn(),
      snapshot: vi.fn(),
      render: vi.fn(),
      timeline: vi.fn(),
      doctor: vi.fn(),
    };

    const desktopRes = await runEdit({
      runDir: editRunDir,
      format: "9x16",
      runner: desktopRunner,
      preferBrowser: false,
    });
    expect(desktopRes.openedWith).toBe("desktop-app");
    expect(desktopRes.projectDir).not.toBe(path.resolve(proj9x16));
    expect(desktopRunner.runRaw).toHaveBeenCalledWith(
      "open",
      [desktopRes.projectDir, "--json"],
      { timeoutMs: 30_000 },
    );

    const missing = { ...desktopRunner, runRaw: vi.fn().mockResolvedValue({ exitCode: 1, stdout: "{}" }) };
    await expect(runEdit({ runDir: editRunDir, runner: missing, preferBrowser: false }))
      .rejects.toThrow("Could not open HyperFrames Desktop");
    expect(missing.runRaw).toHaveBeenCalledTimes(1);

    const browserOnlyRunner: HyperFramesRunner = {
      mode: "local",
      runRaw: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" }),
      lint: vi.fn(),
      check: vi.fn(),
      snapshot: vi.fn(),
      render: vi.fn(),
      timeline: vi.fn(),
      doctor: vi.fn(),
    };

    const browserRes = await runEdit({
      runDir: editRunDir,
      format: "9x16",
      runner: browserOnlyRunner,
    });
    expect(browserRes.openedWith).toBe("browser-studio");
    expect(browserOnlyRunner.runRaw).toHaveBeenCalledTimes(1);
    expect(browserOnlyRunner.runRaw).toHaveBeenCalledWith("preview", [
      path.resolve(proj9x16),
    ]);
  });

  it("runCatchUp summarizes human Studio edits and timeline durations across 9x16 and 16x9", async () => {
    const catchUpRunDir = path.join(tmpDir, "catchup_workflow_run");
    const proj9x16 = path.join(catchUpRunDir, "projects", "9x16");
    const proj16x9 = path.join(catchUpRunDir, "projects", "16x9");
    await mkdir(proj9x16, { recursive: true });
    await mkdir(proj16x9, { recursive: true });
    await writeFile(path.join(proj9x16, "index.html"), "<html></html>", "utf8");
    await writeFile(path.join(proj16x9, "index.html"), "<html></html>", "utf8");

    const runner: HyperFramesRunner = {
      mode: "local",
      runRaw: vi.fn(),
      lint: vi.fn(),
      check: vi.fn(),
      snapshot: vi.fn(),
      render: vi.fn(),
      catchUp: vi.fn().mockImplementation(async (dir: string) => ({
        project: dir,
        turns: [{ did: "Trimmed intro by 1.2s in Studio" }],
        files: ["index.html"],
        rawOutput: "{}",
      })),
      timeline: vi.fn().mockImplementation(async (dir: string) => ({
        ok: true,
        data: {
          timeline: {
            duration: dir.endsWith("9x16") ? 12.5 : 14.0,
            tracks: [],
          },
        },
        rawOutput: "{}",
      })),
      doctor: vi.fn(),
    };

    const summary = await runCatchUp({
      runDir: catchUpRunDir,
      runner,
    });

    expect(summary.vertical.exists).toBe(true);
    expect(summary.vertical.timelineDurationSec).toBe(12.5);
    expect(summary.vertical.catchUp?.turns).toHaveLength(1);
    expect(summary.landscape.exists).toBe(true);
    expect(summary.landscape.timelineDurationSec).toBe(14.0);
  });

  it("runShare rejects local mode with HyperFramesModeError and succeeds in heygen mode", async () => {
    const shareRunDir = path.join(tmpDir, "share_workflow_run");
    const proj9x16 = path.join(shareRunDir, "projects", "9x16");
    await mkdir(proj9x16, { recursive: true });
    await writeFile(path.join(proj9x16, "index.html"), "<html></html>", "utf8");

    const baseCfg = loadStudioConfig();
    const localCfg: StudioConfig = { ...baseCfg, hyperframesMode: "local" };

    await expect(
      runShare({
        runDir: shareRunDir,
        format: "9x16",
        config: localCfg,
      }),
    ).rejects.toThrow(HyperFramesModeError);

    const shareSpy = vi.fn().mockResolvedValue({
      ok: true,
      rawOutput: "https://share.example/demo-link",
    });
    const heygenRunner: HyperFramesRunner = {
      mode: "heygen",
      runRaw: vi.fn(),
      lint: vi.fn(),
      check: vi.fn(),
      snapshot: vi.fn(),
      render: vi.fn(),
      share: shareSpy,
      timeline: vi.fn(),
      doctor: vi.fn(),
    };

    const res = await runShare({
      runDir: shareRunDir,
      format: "9x16",
      config: localCfg,
      hyperframesMode: "heygen",
      runner: heygenRunner,
    });

    expect(res.ok).toBe(true);
    expect(res.rawOutput).toContain("https://share.example/demo-link");
    expect(shareSpy).toHaveBeenCalledWith(path.resolve(proj9x16));
  });

  function makeBlueprint(): EditBlueprint {
    return {
      schemaVersion: "1.0.0",
      title: "Final-Round Clutch",
      hookOneLiner: "One clip. Zero margin for error.",
      narrativeGoal: "Showcase the peak clutch moment with clean kinetic captions.",
      directorModel: "gemini-4-carbon",
      fps: 30,
      targetDurationSec: 5,
      theme: {
        groundHex: "#0B0E14",
        surfaceHex: "#151A24",
        inkHex: "#F8FAFC",
        accentHex: "#FF4D4F",
        accentBrightHex: "#FFD166",
        displayFont: "Anton",
        bodyFont: "Inter",
        captionStyle: "pill_karaoke",
        vignetteOpacity: 0.3,
        grainOpacity: 0.05,
      },
      useVoiceover: false,
      voiceName: "Kore",
      useBgm: false,
      bgmPrompt: "",
      bgmTargetBpm: 120,
      bgmBaseVolume: 0.2,
      useGraphicOverlays: false,
      scenes: [
        {
          sceneId: "scene-1",
          clipId: "clip_01",
          trimStartSec: 0.5,
          durationSec: 3.5,
          playbackRate: 1,
          peakOffsetInSceneSec: 2.0,
          beatLabel: "Clutch Flick",
          verticalMode: "focal_crop",
          focalCenterXNorm: 0.5,
          focalCenterYNorm: 0.5,
          peakPunchZoom: 1.08,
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
      heroOverlays: [
        {
          id: "hero-1",
          sceneIndex: 0,
          startInSceneSec: 0.25,
          durationSec: 1.8,
          position: "top_safe",
          eyebrow: "RANKED CLUTCH",
          headline: "NO WAY THAT LANDED",
          entranceAnimation: "slam",
        },
      ],
      graphicBadges: [],
      outroCta: {
        headline: "SUBSCRIBE FOR MORE",
        subtext: "New highlights daily",
        durationSec: 1.2,
      },
      briefMarkdown: "# Editorial Brief\nHigh-impact clutch showcase.",
      storyboardMarkdown: "# Storyboard\nScene 1: Clutch flick -> Outro.",
      scriptMarkdown: "# Script\nNo way we just won that round.",
    };
  }

  it("keeps the planned brand and caption settings when compose runs separately", async () => {
    const runDir = path.join(tmpDir, "staged");
    const blueprint = makeBlueprint();
    blueprint.heroOverlays[0]!.position = "top_center";
    const config = loadStudioConfig({
      ttsProvider: "none",
      burnCaptions9x16: true,
      burnCaptions16x9: false,
    });
    await runPlan({
      config,
      manifestPath,
      outputDir: runDir,
      scenarioPrompt: "Ranked clutch highlight",
      brandStylePath: path.resolve("examples/brands/esports-kinetic"),
      burnCaptions9x16: false,
      burnCaptions16x9: true,
      director: {
        modelId: "gemini-4-carbon",
        planEdit: vi.fn().mockResolvedValue(blueprint),
        diagnoseAndPatch: vi.fn(),
        generatePublishCopy: vi.fn(),
      },
    });
    const { projects } = await runCompose({ runDir, config });
    const vertical = await readFile(projects.vertical.indexHtmlPath, "utf8");
    const landscape = await readFile(projects.landscape.indexHtmlPath, "utf8");
    expect(vertical).toContain('id="brand-bug"');
    expect(landscape).toContain('id="brand-bug"');
    expect(vertical).toContain("width:max-content;margin-inline:auto;top:236px;max-width:900px;");
    expect(landscape).toContain("width:max-content;margin-inline:auto;top:48px;max-width:1000px;");
    expect(vertical).toContain('tl.to("#brand-bug", { opacity: 0');
    expect(vertical).not.toContain('class="caption-group"');
    expect(landscape).toContain('class="caption-group"');
  });

  it("runProduce executes full plan -> compose -> critique/repair -> render -> -14 LUFS master -> publish bundle", async () => {
    const baseCfg = loadStudioConfig();
    const config: StudioConfig = {
      ...baseCfg,
      sfxAssetsDir: path.join(tmpDir, "sfx"),
      directorModel: "gemini-4-carbon",
      geminiApiKey: undefined, // ensure offline fallbacks work cleanly
      defaultFps: 30,
      maxRepairIterations: 2,
    };
    const blueprint = makeBlueprint();

    const patch: BlueprintPatch = {
      rationale: "Shorten the shared title and increase contrast in 9x16.",
      overlayOverrides: [{ id: "hero-1", position: "top_center", headline: "Final round" }],
      overlayScrimOpacity: 0.78,
    };

    const copy: PublishCopy = {
      youtubeTitle: "No Way That Final-Round Clutch Landed",
      shortsTitle: "Final-Round Ranked Clutch #Shorts",
      tiktokCaption: "Cleanest flick of the season.",
      description: "Compiled with AIVIS Studio using local OSS HyperFrames.",
      hashtags: ["gaming", "clutch", "shorts"],
      chapters: [{ timestampSec: 0, label: "Clutch Flick" }],
      thumbnailHeadline: "IMPOSSIBLE CLUTCH",
    };

    const mockDirector: StudioDirector = {
      modelId: "gemini-4-carbon",
      planEdit: vi.fn().mockResolvedValue(blueprint),
      diagnoseAndPatch: vi.fn().mockResolvedValue(patch),
      generatePublishCopy: vi.fn().mockResolvedValue(copy),
    };

    const mockRunner: HyperFramesRunner = {
      mode: "local",
      runRaw: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" }),
      lint: vi.fn().mockResolvedValue({
        passed: true,
        errorCount: 0,
        warningCount: 0,
        infoCount: 0,
        findings: [],
        rawOutput: "ok",
      }),
      check: vi.fn().mockResolvedValue({
        passed: true,
        errorCount: 0,
        warningCount: 0,
        findings: [],
        rawOutput: "ok",
      }),
      snapshot: vi.fn().mockImplementation(async (_dir, opts) => ({
        timestampsSec: opts.timestampsSec ?? [0.5],
        framePaths: [pngFixturePath],
        contactSheetPath: pngFixturePath,
      })),
      render: vi.fn().mockImplementation(async (projectDir, opts) => {
        const isVertical = projectDir.endsWith("9x16");
        await generateSyntheticMp4(
          opts.outputPath,
          isVertical ? 1080 : 1920,
          isVertical ? 1920 : 1080,
          4.7,
          -25,
        );
        return { outputPath: opts.outputPath, rawOutput: "rendered" };
      }),
      catchUp: vi.fn().mockImplementation(async (projectDir) => ({
        project: projectDir,
        turns: [],
        files: [],
        rawOutput: "{}",
      })),
      timeline: vi.fn().mockResolvedValue({ ok: true, data: {}, rawOutput: "{}" }),
      doctor: vi.fn().mockResolvedValue({ ok: true, rawOutput: "ok" }),
    };

    const highScoreAnswer = {
      type: "score" as const,
      score: 3.6,
      confidence: 0.9,
      probabilities: { "0": 0, "1": 0.02, "2": 0.08, "3": 0.4, "4": 0.5 },
      legend: { "0": "0", "1": "1", "2": "2", "3": "3", "4": "4" },
    };

    let decisionCalls = 0;
    const mockDecisionClient: DecisionClientLike = {
      decisions: {
        create: vi.fn().mockImplementation(async () => {
          decisionCalls += 1;
          if (decisionCalls === 1) {
            return {
              answers: {
                hook_visual_impact: highScoreAnswer,
                typography_legibility_and_contrast: {
                  ...highScoreAnswer,
                  score: 2.5, // 62.5 -> triggers repair iteration
                },
                safe_zone_compliance: highScoreAnswer,
                focal_framing_accuracy: highScoreAnswer,
                visual_aesthetic_cohesion: highScoreAnswer,
                artifact_and_clipping_free: highScoreAnswer,
              },
            };
          }
          return {
            answers: {
              hook_visual_impact: highScoreAnswer,
              typography_legibility_and_contrast: highScoreAnswer,
              safe_zone_compliance: highScoreAnswer,
              focal_framing_accuracy: highScoreAnswer,
              visual_aesthetic_cohesion: highScoreAnswer,
              artifact_and_clipping_free: highScoreAnswer,
            },
          };
        }),
      },
    };

    const result = await runProduce({
      manifestPath,
      scenarioPrompt: "Ranked clutch highlight",
      outputDir: runOutDir,
      fps: 30,
      maxClips: 4,
      targetDurationSec: 5,
      noNvenc: true,
      config,
      director: mockDirector,
      runner: mockRunner,
      decisionClient: mockDecisionClient,
    });

    expect(result.critique.passed).toBe(true);
    expect(result.critique.iterationsRun).toBe(2);
    expect(result.critique.vertical.repairHistory).toHaveLength(2);
    expect(result.critique.landscape.repairHistory).toHaveLength(2);
    expect(mockDirector.diagnoseAndPatch).toHaveBeenCalledTimes(1);
    expect(mockRunner.catchUp).toHaveBeenCalled();

    // Editorial docs & dual HyperFrames projects
    expect(existsSync(path.join(runOutDir, "BRIEF.md"))).toBe(true);
    expect(existsSync(path.join(runOutDir, "STORYBOARD.md"))).toBe(true);
    expect(existsSync(path.join(runOutDir, "SCRIPT.md"))).toBe(true);
    expect(existsSync(path.join(runOutDir, "edl.json"))).toBe(true);
    expect(existsSync(path.join(runOutDir, "projects", "9x16", "index.html"))).toBe(true);
    expect(existsSync(path.join(runOutDir, "projects", "16x9", "index.html"))).toBe(true);

    // Publish bundle deliverables & QA certificate
    expect(existsSync(result.publish.final9x16Path)).toBe(true);
    expect(existsSync(result.publish.final16x9Path)).toBe(true);
    expect(existsSync(result.publish.thumb9x16Path)).toBe(true);
    expect(existsSync(result.publish.thumb16x9Path)).toBe(true);
    expect(existsSync(result.publish.publishMarkdownPath)).toBe(true);
    expect(existsSync(result.publish.publishMetadataPath)).toBe(true);
    expect(existsSync(result.publish.qaCertificatePath)).toBe(true);

    const qaCert = JSON.parse(
      await readFile(result.publish.qaCertificatePath, "utf8"),
    );
    expect(qaCert.hyperframesMode).toBe("local");
    expect(qaCert.overallPassed).toBe(true);
    expect(qaCert.vertical.postVerify.passed).toBe(true);
    expect(qaCert.landscape.postVerify.passed).toBe(true);
    expect(qaCert.vertical.postVerify.measuredIntegratedLufs).toBeGreaterThanOrEqual(-16.5);
    expect(qaCert.vertical.postVerify.measuredIntegratedLufs).toBeLessThanOrEqual(-12.0);

    // Verify cloud render gating & edited timeline duration honoring via runRender
    await expect(
      runRender({
        runDir: runOutDir,
        renderTarget: "cloud",
        config,
        director: mockDirector,
        runner: mockRunner,
      }),
    ).rejects.toThrow(HyperFramesModeError);

    const cloudRenderSpy = vi.fn().mockImplementation(async (projectDir: string, opts) => {
      const isVertical = projectDir.endsWith("9x16");
      // Simulate human trimmed composition down to 2.2s in HyperFrames Studio
      await generateSyntheticMp4(
        opts.outputPath,
        isVertical ? 1080 : 1920,
        isVertical ? 1920 : 1080,
        2.2,
        -22,
      );
      return { outputPath: opts.outputPath, rawOutput: "cloud-rendered" };
    });

    const trimmedCloudRunner: HyperFramesRunner = {
      ...mockRunner,
      mode: "heygen",
      cloudRender: cloudRenderSpy,
      timeline: vi.fn().mockResolvedValue({
        ok: true,
        data: { timeline: { duration: 2.2, tracks: [] } },
        rawOutput: "{}",
      }),
    };

    const cloudPublish = await runRender({
      runDir: runOutDir,
      renderTarget: "cloud",
      hyperframesMode: "heygen",
      noNvenc: true,
      config,
      director: mockDirector,
      runner: trimmedCloudRunner,
    });

    expect(cloudRenderSpy).toHaveBeenCalledTimes(2);
    expect(cloudPublish.qaCertificate.hyperframesMode).toBe("heygen");
    expect(cloudPublish.qaCertificate.vertical.postVerify.passed).toBe(true);
    expect(cloudPublish.qaCertificate.landscape.postVerify.passed).toBe(true);
  });

  it("runSetupWizard writes user baseline config non-interactively and verifies with doctor", async () => {
    const setupDir = path.join(tmpDir, "setup_wizard_test");
    const targetEnvPath = path.join(setupDir, ".env");

    const mockSubscriptionRunner = vi.fn(async (req: { args: string[] }) => {
      if (req.args.includes("auth") && req.args.includes("status")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            loggedIn: true,
            authMethod: "claude.ai",
            subscriptionType: "max",
            email: "private-user@example.test",
            orgId: "org_secret_999",
            orgName: "Private Org",
          }),
          stderr: "",
        };
      }
      return {
        exitCode: 0,
        stdout: "Logged in using ChatGPT",
        stderr: "",
      };
    });

    const baseCfg = loadStudioConfig();
    const res = await runSetupWizard({
      targetEnvPath,
      nonInteractive: true,
      directorModel: "fable-5.2",
      authMode: "subscription",
      ttsProvider: "none",
      hyperframesMode: "local",
      bootstrapStage1: false,
      buildHyperframes: false,
      config: {
        ...baseCfg,
        sfxAssetsDir: path.join(setupDir, "sfx"),
      },
      subscriptionRunner: mockSubscriptionRunner,
    });

    expect(res.envFilePath).toBe(path.resolve(targetEnvPath));
    expect(res.directorModel).toBe("fable-5.2");
    expect(res.directorAuthMode).toBe("subscription");
    expect(res.ttsProvider).toBe("none");
    expect(res.hyperframesMode).toBe("local");

    const writtenEnv = await readFile(targetEnvPath, "utf8");
    expect(writtenEnv).toContain("AIVIS_STUDIO_MODEL=fable-5.2");
    expect(writtenEnv).toContain("AIVIS_AUTH_MODE=subscription");
    expect(writtenEnv).toContain("TTS_PROVIDER=none");
    expect(writtenEnv).toContain("HYPERFRAMES_MODE=local");

    const serializedDoctor = JSON.stringify(res.doctor);
    expect(serializedDoctor).not.toContain("private-user@example.test");
    expect(serializedDoctor).not.toContain("org_secret_999");
    expect(serializedDoctor).not.toContain("Private Org");
  });
});
