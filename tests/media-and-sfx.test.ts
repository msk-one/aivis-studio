import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { HyperFramesRunner } from "../src/hyperframes/index.js";
import type {
  CatalogClip,
  DualCompiledProjects,
  EditBlueprint,
  PublishCopy,
  ResolvedStage1Bundle,
  SfxKind,
  SolvedTimelineScene,
  StudioConfig,
} from "../src/types/core.js";
import {
  buildAtempoFilterChain,
  buildProportionalWordTimestamps,
  buildScheduledSfxCues,
  characterAlignmentToWords,
  ensureBundledSfxAssets,
  generateBgmTrack,
  generateGraphicBadge,
  generateSfxWavBuffer,
  generateThumbnails,
  IMAGE_API_VERSION,
  IMAGE_MODEL,
  IMAGE_TIMEOUT_MS,
  mixMasterAudio,
  MUSIC_API_VERSION,
  MUSIC_MODEL,
  MUSIC_TIMEOUT_MS,
  prepareBgmBedWav,
  probeMediaDurationSec,
  resolveActiveTtsProvider,
  runFfmpeg,
  runFfprobe,
  scheduleSfxEvents,
  SFX_KINDS,
  SFX_SPECS,
  synthesizeAllVoiceSegments,
  synthesizeBgmTrack,
  synthesizeElevenLabsVoice,
  synthesizeGraphicBadges,
  synthesizeHeyGenVoice,
  synthesizeMediaBundle,
} from "../src/media/index.js";

// Minimal 1x1 transparent PNG bytes for mocked image responses
const TINY_PNG_BUFFER = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const TINY_PNG_B64 = TINY_PNG_BUFFER.toString("base64");

function makeSampleClip(clipId: string, clipRelpath: string, score: number): CatalogClip {
  return {
    clip_id: clipId,
    rank: 1,
    source_file_id: "src_1",
    source_filename: "gameplay.mp4",
    source_subfolder: "",
    source_relative_path: "gameplay.mp4",
    detected_game_title: "Apex Legends",
    clip_relpath: clipRelpath,
    source_cut_start_sec: 10,
    source_action_start_sec: 10.5,
    source_peak_sec: 12.0,
    source_action_end_sec: 13.5,
    source_cut_end_sec: 14.0,
    clip_duration_sec: 4.0,
    handle_pre_sec: 0.5,
    handle_post_sec: 0.5,
    in_clip_action_start_sec: 0.5,
    in_clip_peak_sec: 2.0,
    in_clip_action_end_sec: 3.5,
    headline: "1v3 Clutch Kraber Flick",
    visual_description: "High-speed slide jump sniper headshot in neon arena",
    scenario_fit_rationale: "Peak clutch reaction",
    editorial_hook_tags: ["clutch", "sniper"],
    pacing_curve: "build_to_impact",
    transcript: [],
    notable_sound_cues: ["sniper_crack"],
    continuity_tags: {},
    focal_region_9x16: {
      center_x_norm: 0.5,
      center_y_norm: 0.5,
      recommended_crop_width_norm: 0.45,
      has_facecam: false,
      facecam_box_norm: null,
      critical_hud_notes: "Kill feed top right",
      reframing_advice: "Center crosshair",
    },
    audio_tracks: [],
    scores: {
      composite_score: score,
      scenario_relevance: score,
      virality_potential: score,
      hook_strength_first_2s: score,
      visual_clarity: score,
      audio_reaction_energy: score,
      mean_confidence: 0.92,
    },
    source_verified_complete: true,
  };
}

function makeBlueprint(): EditBlueprint {
  return {
    schemaVersion: "1.0.0",
    title: "INSANE KRABER CLUTCH",
    hookOneLiner: "Nobody expected this shot.",
    narrativeGoal: "Showcase rapid 1v3 clutch",
    directorModel: "gemini-4-carbon",
    fps: 60,
    targetDurationSec: 5.5,
    theme: {
      groundHex: "#0A0D14",
      surfaceHex: "#141A29",
      inkHex: "#F8FAFC",
      accentHex: "#FF3B5C",
      accentBrightHex: "#FF7088",
      displayFont: "Anton",
      bodyFont: "Inter",
      captionStyle: "pill_karaoke",
      vignetteOpacity: 0.35,
      grainOpacity: 0.08,
    },
    useVoiceover: true,
    voiceName: "Kore",
    useBgm: true,
    bgmPrompt: "High-energy cyber phonk bassline with crisp trap hi-hats",
    bgmTargetBpm: 140,
    bgmBaseVolume: 0.16,
    useGraphicOverlays: true,
    scenes: [
      {
        sceneId: "scene_1",
        clipId: "clip_with_audio",
        trimStartSec: 0.2,
        durationSec: 2.5,
        playbackRate: 1.25,
        peakOffsetInSceneSec: 1.1,
        beatLabel: "Opening Clutch",
        verticalMode: "focal_crop",
        focalCenterXNorm: 0.52,
        focalCenterYNorm: 0.48,
        peakPunchZoom: 1.09,
        gameplayVolume: 0.85,
        transitionOut: {
          shader: "whip-pan",
          durationSec: 0.35,
          sfx: "whoosh_fast",
        },
        peakSfx: "impact_sub_drop",
      },
      {
        sceneId: "scene_2",
        clipId: "clip_silent_video",
        trimStartSec: 0.0,
        durationSec: 2.0,
        playbackRate: 1.0,
        peakOffsetInSceneSec: 0.9,
        beatLabel: "Finisher",
        verticalMode: "focal_crop",
        focalCenterXNorm: 0.5,
        focalCenterYNorm: 0.5,
        peakPunchZoom: 1.06,
        gameplayVolume: 0.8,
        transitionOut: {
          shader: "none",
          durationSec: 0,
          sfx: "none",
        },
        peakSfx: "glitch_burst",
      },
    ],
    voiceoverSegments: [
      {
        id: "vo_hook",
        sceneIndex: 0,
        offsetInSceneSec: 0.1,
        text: "Watch this clutch!",
        stylePrompt: "hype esports caster, punchy and crisp",
        voiceName: "Kore",
      },
    ],
    heroOverlays: [
      {
        id: "hero_1",
        sceneIndex: 0,
        startInSceneSec: 0.25,
        durationSec: 1.6,
        position: "top_safe",
        eyebrow: "RANKED CLUTCH",
        headline: "1V3 WIPE",
        badgeAssetId: "badge_skull",
        entranceAnimation: "slam",
      },
    ],
    graphicBadges: [
      {
        id: "badge_skull",
        sceneIndex: 0,
        prompt: "Neon crimson esports elimination skull emblem",
        aspectRatio: "1:1",
        placement: "top_right_safe",
      },
    ],
    outroCta: {
      headline: "FOLLOW FOR MORE",
      subtext: "Daily Apex clutches",
      durationSec: 1.0,
    },
    briefMarkdown: "# Brief",
    storyboardMarkdown: "# Storyboard",
    scriptMarkdown: "# Script",
  };
}

function makeBaseConfig(
  tmpDir: string,
  sfxDir: string,
  overrides: Partial<StudioConfig> = {},
): StudioConfig {
  return {
    repoRoot: tmpDir,
    aivisSubmoduleDir: tmpDir,
    hyperframesSubmoduleDir: path.join(tmpDir, "hf_sub"),
    hyperframesCliBin: "hyperframes",
    vendorAssetsDir: tmpDir,
    sfxAssetsDir: sfxDir,
    directorModel: "gemini-4-carbon",
    hyperframesMode: "local",
    ttsProvider: "auto",
    elevenlabsVoiceId: "SAz9YHcvj6GT2YYXdXww",
    elevenlabsModelId: "eleven_multilingual_v2",
    generativeGraphics: false,
    defaultFps: 60,
    criticPassCompositeThreshold: 82,
    criticMinCriterionThreshold: 75,
    maxRepairIterations: 2,
    ...overrides,
  };
}

function makeCharAlignment(text: string, stepSec = 0.06): {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
} {
  const characters: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let cursor = 0.02;
  for (const ch of text) {
    characters.push(ch);
    starts.push(Number(cursor.toFixed(4)));
    cursor += stepSec;
    ends.push(Number(cursor.toFixed(4)));
  }
  return {
    characters,
    character_start_times_seconds: starts,
    character_end_times_seconds: ends,
  };
}

describe("Voiceover (ElevenLabs & HeyGen), DSP SFX, BGM, Graphics & Media Bundle", () => {
  let tmpDir: string;
  let clipWithAudioPath: string;
  let clipSilentVideoPath: string;
  let synthVoiceWavPath: string;
  let synthVoiceMp3Path: string;
  let synthBgmRawPath: string;
  let snapshotFixturePngPath: string;
  let sfxDir: string;

  beforeAll(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "aivis-media-test-"));
    sfxDir = path.join(tmpDir, "sfx");
    clipWithAudioPath = path.join(tmpDir, "clip_audio.mp4");
    clipSilentVideoPath = path.join(tmpDir, "clip_silent.mp4");
    synthVoiceWavPath = path.join(tmpDir, "voice_fixture.wav");
    synthVoiceMp3Path = path.join(tmpDir, "voice_fixture.mp3");
    synthBgmRawPath = path.join(tmpDir, "bgm_raw_with_silence.wav");
    snapshotFixturePngPath = path.join(tmpDir, "snapshot_fixture.png");

    // 1. Real 4s synthetic MP4 WITH video + stereo 48kHz audio
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=640x360:rate=30:duration=4",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=220:sample_rate=48000:duration=4",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      "-ac",
      "2",
      "-ar",
      "48000",
      clipWithAudioPath,
    ]);

    // 2. Real 3s synthetic MP4 WITHOUT any audio stream
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x1e293b:size=640x360:rate=30:duration=3",
      "-an",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "ultrafast",
      clipSilentVideoPath,
    ]);

    // 3. Synthetic 1.6s voiceover WAV + MP3 fixtures
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000:duration=1.6",
      "-ar",
      "48000",
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      synthVoiceWavPath,
    ]);

    await runFfmpeg([
      "-y",
      "-i",
      synthVoiceWavPath,
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      synthVoiceMp3Path,
    ]);

    // 4. Synthetic BGM WAV with 0.6s dead leading silence + 3.0s musical tone
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=stereo:d=0.6",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=110:sample_rate=44100:duration=3.0",
      "-filter_complex",
      "[1:a]aformat=channel_layouts=stereo[s1];[0:a][s1]concat=n=2:v=0:a=1[out]",
      "-map",
      "[out]",
      "-c:a",
      "pcm_s16le",
      synthBgmRawPath,
    ]);

    // 5. Real PNG fixture representing a HyperFrames composition hook snapshot
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=640x360:rate=1:duration=1",
      "-frames:v",
      "1",
      snapshotFixturePngPath,
    ]);
  }, 60_000);

  afterAll(() => {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp file lock race
    }
  });

  // -------------------------------------------------------------------------
  // 1. Pure TypeScript DSP SFX Generation & buildScheduledSfxCues
  // -------------------------------------------------------------------------
  it("generates all 6 stereo 48kHz PCM SFX WAVs deterministically and builds discrete ScheduledSfxCues", async () => {
    const generated = await ensureBundledSfxAssets(sfxDir, { overwrite: true });
    const repoSfxDir = path.resolve(process.cwd(), "assets", "sfx");

    for (const kind of SFX_KINDS) {
      const spec = SFX_SPECS[kind];
      const tempWav = generated[kind];
      const bundledWav = path.join(repoSfxDir, spec.filename);

      expect(existsSync(tempWav)).toBe(true);
      expect(existsSync(bundledWav)).toBe(true);

      const bufA = generateSfxWavBuffer(kind);
      const bufB = readFileSync(tempWav);
      expect(bufA.equals(bufB)).toBe(true);
      expect(bufA.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(bufA.subarray(8, 12).toString("ascii")).toBe("WAVE");

      const { stdout } = await runFfprobe([
        "-v",
        "error",
        "-show_entries",
        "stream=codec_name,sample_rate,channels:format=duration",
        "-of",
        "json",
        tempWav,
      ]);
      const parsed = JSON.parse(stdout) as {
        streams: Array<{ codec_name: string; sample_rate: string; channels: number }>;
        format: { duration: string };
      };
      expect(parsed.streams[0]?.codec_name).toBe("pcm_s16le");
      expect(parsed.streams[0]?.sample_rate).toBe("48000");
      expect(parsed.streams[0]?.channels).toBe(2);
      expect(Number.parseFloat(parsed.format.duration)).toBeCloseTo(spec.durationSec, 2);
    }

    const blueprint = makeBlueprint();
    const clip1 = makeSampleClip("clip_with_audio", "clip_audio.mp4", 9.4);
    const clip2 = makeSampleClip("clip_silent_video", "clip_silent.mp4", 7.2);
    const solvedScenes: SolvedTimelineScene[] = [
      {
        sceneIndex: 0,
        scene: blueprint.scenes[0]!,
        clip: clip1,
        clipPath: clipWithAudioPath,
        timelineStartSec: 0,
        timelineEndSec: 2.5,
        mediaStartSec: 0.2,
        elementDurationSec: 2.5,
        masterPeakSec: 1.1,
        transitionOut: {
          fromSceneId: "scene_1",
          toSceneId: "scene_2",
          shader: "whip-pan",
          startSec: 2.15,
          durationSec: 0.35,
          sfx: "whoosh_fast",
        },
      },
      {
        sceneIndex: 1,
        scene: blueprint.scenes[1]!,
        clip: clip2,
        clipPath: clipSilentVideoPath,
        timelineStartSec: 2.15,
        timelineEndSec: 4.15,
        mediaStartSec: 0,
        elementDurationSec: 2.0,
        masterPeakSec: 3.05,
        transitionOut: null,
      },
    ];

    const cues = await buildScheduledSfxCues(blueprint, solvedScenes, generated, 5.15);
    expect(cues).toHaveLength(4);
    expect(cues[0]?.id).toBe("sfx_001");
    expect(cues[0]?.kind).toBe("ui_pop");
    expect(cues[0]?.relAssetName).toBe("ui_pop.wav");
    expect(cues[0]?.durationSec).toBeCloseTo(SFX_SPECS.ui_pop.durationSec, 2);

    const whooshCue = cues.find((c) => c.reason === "transition");
    expect(whooshCue?.kind).toBe("whoosh_fast");
    expect(whooshCue?.relAssetName).toBe("whoosh_fast.wav");
    expect(whooshCue?.startSec).toBeCloseTo(2.15 + 1 / 60, 3);
    expect(whooshCue?.durationSec).toBeCloseTo(SFX_SPECS.whoosh_fast.durationSec, 2);

    const peakCue = cues.find((c) => c.kind === "impact_sub_drop");
    expect(peakCue?.reason).toBe("peak");
    expect(peakCue?.durationSec).toBeCloseTo(SFX_SPECS.impact_sub_drop.durationSec, 2);
  });

  // -------------------------------------------------------------------------
  // 2. TTS Provider Resolution Matrix
  // -------------------------------------------------------------------------
  it("resolves active TTS provider across auto, elevenlabs, heygen, and none modes", () => {
    const missingCreds = path.join(tmpDir, "no_such_credentials");
    const fakeCreds = path.join(tmpDir, "fake_hf_credentials");
    writeFileSync(fakeCreds, '{"token":"test"}', "utf8");

    expect(
      resolveActiveTtsProvider(makeBaseConfig(tmpDir, sfxDir, { ttsProvider: "none" }), {
        credentialsPath: missingCreds,
      }),
    ).toBe("none");

    expect(
      resolveActiveTtsProvider(makeBaseConfig(tmpDir, sfxDir, { ttsProvider: "elevenlabs" }), {
        credentialsPath: missingCreds,
      }),
    ).toBe("elevenlabs");

    // Explicit heygen in local mode must throw helpful error pointing to --hf-mode heygen
    expect(() =>
      resolveActiveTtsProvider(
        makeBaseConfig(tmpDir, sfxDir, { ttsProvider: "heygen", hyperframesMode: "local" }),
        { credentialsPath: missingCreds },
      ),
    ).toThrow(/--hf-mode heygen/i);

    expect(
      resolveActiveTtsProvider(
        makeBaseConfig(tmpDir, sfxDir, { ttsProvider: "heygen", hyperframesMode: "heygen" }),
        { credentialsPath: missingCreds },
      ),
    ).toBe("heygen");

    // Auto mode priority: heygen (when heygen mode + key/creds) -> elevenlabs -> none
    expect(
      resolveActiveTtsProvider(
        makeBaseConfig(tmpDir, sfxDir, {
          ttsProvider: "auto",
          hyperframesMode: "heygen",
          heygenApiKey: "hg_test",
          elevenlabsApiKey: "el_test",
        }),
        { credentialsPath: missingCreds },
      ),
    ).toBe("heygen");

    expect(
      resolveActiveTtsProvider(
        makeBaseConfig(tmpDir, sfxDir, {
          ttsProvider: "auto",
          hyperframesMode: "heygen",
          elevenlabsApiKey: "el_test",
        }),
        { credentialsPath: fakeCreds },
      ),
    ).toBe("heygen");

    expect(
      resolveActiveTtsProvider(
        makeBaseConfig(tmpDir, sfxDir, {
          ttsProvider: "auto",
          hyperframesMode: "local",
          heygenApiKey: "hg_test",
          elevenlabsApiKey: "el_test",
        }),
        { credentialsPath: fakeCreds },
      ),
    ).toBe("elevenlabs");

    expect(
      resolveActiveTtsProvider(
        makeBaseConfig(tmpDir, sfxDir, { ttsProvider: "auto", hyperframesMode: "local" }),
        { credentialsPath: missingCreds },
      ),
    ).toBe("none");
  });

  // -------------------------------------------------------------------------
  // 3. ElevenLabs `/with-timestamps` Char-to-Word Alignment & MP3->WAV Transcode
  // -------------------------------------------------------------------------
  it("converts ElevenLabs character alignments cleanly and transcodes MP3->48kHz stereo WAV", async () => {
    const words = characterAlignmentToWords(
      {
        characters: [" ", "W", "a", "t", "c", "h", " ", " ", "t", "h", "i", "s", "!"],
        character_start_times_seconds: [0.0, 0.05, 0.1, 0.14, 0.19, 0.24, 0.3, 0.32, 0.35, 0.4, 0.44, 0.49, 0.54],
        character_end_times_seconds: [0.05, 0.1, 0.14, 0.19, 0.24, 0.3, 0.32, 0.35, 0.4, 0.44, 0.49, 0.54, 0.6],
      },
      1.0,
      "t",
    );
    expect(words.map((w) => w.text)).toEqual(["Watch", "this!"]);
    expect(words[0]?.startSec).toBeCloseTo(1.05, 3);
    expect(words[0]?.endSec).toBeCloseTo(1.3, 3);
    expect(words[1]?.startSec).toBeCloseTo(1.35, 3);
    expect(words[1]?.endSec).toBeCloseTo(1.6, 3);

    // Non-monotonic timestamps get clamped strictly monotonic with endSec > startSec
    const clamped = characterAlignmentToWords({
      characters: ["A", " ", "B"],
      character_start_times_seconds: [0.5, 0.5, 0.4],
      character_end_times_seconds: [0.5, 0.5, 0.4],
    });
    expect(clamped).toHaveLength(2);
    expect(clamped[0]!.endSec).toBeGreaterThan(clamped[0]!.startSec);
    expect(clamped[1]!.startSec).toBeGreaterThanOrEqual(clamped[0]!.endSec);
    expect(clamped[1]!.endSec).toBeGreaterThan(clamped[1]!.startSec);

    const mp3B64 = readFileSync(synthVoiceMp3Path).toString("base64");
    const alignment = makeCharAlignment("Watch this clutch!");
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          audio_base64: mp3B64,
          alignment,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const outWav = path.join(tmpDir, "el_voice", "hook.wav");
    const result = await synthesizeElevenLabsVoice({
      text: "Watch this clutch!",
      voiceId: "SAz9YHcvj6GT2YYXdXww",
      modelId: "eleven_multilingual_v2",
      apiKey: "el_secret_key",
      outputWavPath: outWav,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe(
      "https://api.elevenlabs.io/v1/text-to-speech/SAz9YHcvj6GT2YYXdXww/with-timestamps",
    );
    expect(calledInit.method).toBe("POST");
    expect(calledInit.headers).toEqual({
      "xi-api-key": "el_secret_key",
      "Content-Type": "application/json",
      Accept: "application/json",
    });
    expect(JSON.parse(String(calledInit.body))).toEqual({
      text: "Watch this clutch!",
      model_id: "eleven_multilingual_v2",
    });

    expect(existsSync(result.audioPath)).toBe(true);
    expect(result.durationSec).toBeCloseTo(1.6, 1);
    expect(result.words.map((w) => w.text)).toEqual(["Watch", "this", "clutch!"]);

    // Verify real transcoded 48kHz stereo 16-bit PCM WAV via ffprobe
    const probed = JSON.parse(
      (
        await runFfprobe([
          "-v",
          "error",
          "-show_entries",
          "stream=codec_name,sample_rate,channels",
          "-of",
          "json",
          outWav,
        ])
      ).stdout,
    ) as { streams: Array<{ codec_name: string; sample_rate: string; channels: number }> };
    expect(probed.streams[0]).toEqual({
      codec_name: "pcm_s16le",
      sample_rate: "48000",
      channels: 2,
    });

    // Determinism check on proportional fallback
    const detA = buildProportionalWordTimestamps("Alpha beta gamma!", 2.0, 0.5);
    const detB = buildProportionalWordTimestamps("Alpha beta gamma!", 2.0, 0.5);
    expect(detA).toEqual(detB);
  });

  // -------------------------------------------------------------------------
  // 4. HeyGen `heygen-tts.mjs --words` Adapter (Local Rejection vs HeyGen Success)
  // -------------------------------------------------------------------------
  it("rejects HeyGen TTS in local mode and parses heygen-tts.mjs --words in heygen mode", async () => {
    const localConfig = makeBaseConfig(tmpDir, sfxDir, {
      hyperframesMode: "local",
      ttsProvider: "heygen",
    });
    await expect(
      synthesizeHeyGenVoice({
        text: "Should be rejected in local mode",
        outputWavPath: path.join(tmpDir, "hg_local_reject.wav"),
        config: localConfig,
      }),
    ).rejects.toThrow(/--hf-mode heygen/i);

    const heygenConfig = makeBaseConfig(tmpDir, sfxDir, {
      hyperframesMode: "heygen",
      ttsProvider: "heygen",
      heygenApiKey: "hg_live_key",
      heygenVoiceId: "05f19352e8f74b0392a8f411eba40de1",
    });

    const outWav = path.join(tmpDir, "hg_voice", "seg1.wav");
    const execSpy = vi.fn().mockImplementation(async (_cmd: string, args: string[]) => {
      const outIdx = args.indexOf("-o");
      const wordsIdx = args.indexOf("--words");
      const targetWav = args[outIdx + 1]!;
      const targetWords = args[wordsIdx + 1]!;
      copyFileSync(synthVoiceWavPath, targetWav);
      writeFileSync(
        targetWords,
        JSON.stringify([
          { id: "w0", text: "Unreal", start: 0.05, end: 0.55 },
          { id: "w1", text: "clutch!", start: 0.6, end: 1.35 },
        ]),
        "utf8",
      );
      return { exitCode: 0, stdout: "ok", stderr: "" };
    });

    const result = await synthesizeHeyGenVoice({
      text: "Unreal clutch!",
      outputWavPath: outWav,
      config: heygenConfig,
      execImpl: execSpy,
    });

    expect(execSpy).toHaveBeenCalledTimes(1);
    const [cmd, args, env] = execSpy.mock.calls[0] as [string, string[], NodeJS.ProcessEnv];
    expect(cmd).toBe(process.execPath);
    expect(args[0]).toBe(
      path.join(
        heygenConfig.hyperframesSubmoduleDir,
        "skills",
        "media-use",
        "audio",
        "scripts",
        "heygen-tts.mjs",
      ),
    );
    expect(args).toContain("-o");
    expect(args).toContain("--words");
    expect(args).toContain("--voice");
    expect(args).toContain("05f19352e8f74b0392a8f411eba40de1");
    expect(args.slice(-2)).toEqual(["--", "Unreal clutch!"]);
    expect(env.HEYGEN_API_KEY).toBe("hg_live_key");

    expect(existsSync(result.audioPath)).toBe(true);
    expect(result.durationSec).toBeCloseTo(1.6, 1);
    expect(result.words.map((w) => w.text)).toEqual(["Unreal", "clutch!"]);
    expect(result.words[0]?.startSec).toBeCloseTo(0.05, 2);
    expect(result.words[1]?.endSec).toBeCloseTo(1.35, 2);

    // ttsProvider === "none" skips cleanly and returns []
    const skipped = await synthesizeAllVoiceSegments({
      segments: makeBlueprint().voiceoverSegments,
      outputDir: path.join(tmpDir, "vo_none"),
      config: makeBaseConfig(tmpDir, sfxDir, { ttsProvider: "none" }),
    });
    expect(skipped).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // 5. BGM Priority: Local bgmFilePath -> HeyGen Catalog -> Optional Lyria (402-safe)
  // -------------------------------------------------------------------------
  it("supports local bgmFilePath, HeyGen catalog resolve, optional Lyria 3.5, and graceful HTTP 402 handling", async () => {
    expect(MUSIC_MODEL).toBe("lyria-3.5");
    expect(MUSIC_API_VERSION).toBe("v1beta");
    expect(MUSIC_TIMEOUT_MS).toBe(180_000);

    // 1. Local bgmFilePath takes priority and trims leading silence + fades smoothly
    const lyriaShouldNotRun = vi.fn();
    const localBgm = await synthesizeBgmTrack({
      prompt: "Dark cyber synth",
      targetDurationSec: 4.5,
      outputDir: path.join(tmpDir, "bgm_local"),
      config: makeBaseConfig(tmpDir, sfxDir, {
        bgmFilePath: synthBgmRawPath,
        geminiApiKey: "unused-key",
      }),
      client: { interactions: { create: lyriaShouldNotRun } },
    });
    expect(localBgm).not.toBeNull();
    expect(localBgm?.source).toBe("local_file");
    expect(localBgm?.durationSec).toBeCloseTo(4.5, 1);
    expect(localBgm?.leadingSilenceTrimmedSec).toBeGreaterThan(0.3);
    expect(lyriaShouldNotRun).not.toHaveBeenCalled();

    // 2. HeyGen mode media-use resolve --type bgm
    const runRawSpy = vi.fn().mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify({ path: synthBgmRawPath }),
      stderr: "",
    });
    const fakeRunner = {
      mode: "heygen",
      runRaw: runRawSpy,
    } as unknown as HyperFramesRunner;
    const heygenBgm = await synthesizeBgmTrack({
      prompt: "Energetic esports bassline",
      targetDurationSec: 3.0,
      outputDir: path.join(tmpDir, "bgm_heygen"),
      workDir: tmpDir,
      config: makeBaseConfig(tmpDir, sfxDir, { hyperframesMode: "heygen" }),
      runner: fakeRunner,
    });
    expect(heygenBgm?.source).toBe("heygen_catalog");
    expect(heygenBgm?.durationSec).toBeCloseTo(3.0, 1);
    expect(runRawSpy).toHaveBeenCalledWith(
      "media-use",
      ["resolve", "--type", "bgm", "--intent", "Energetic esports bassline", "--project", tmpDir],
      expect.any(Object),
    );

    // 3. Optional Lyria 3.5 HTTP 402 / depleted credits fails gracefully -> returns null
    const quota402Spy = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("HTTP 402 Payment Required"), { status: 402 }));
    const depletedBgm = await synthesizeBgmTrack({
      prompt: "Aggressive dark synthwave",
      targetDurationSec: 4.0,
      outputDir: path.join(tmpDir, "bgm_402"),
      config: makeBaseConfig(tmpDir, sfxDir, { geminiApiKey: "depleted-key" }),
      client: { interactions: { create: quota402Spy } },
    });
    expect(quota402Spy).toHaveBeenCalledTimes(1);
    expect(depletedBgm).toBeNull();

    // 4. Direct Lyria 3.5 contract check (4-keyframe cap + 48kHz stereo WAV)
    const keyframePaths: string[] = [];
    for (let i = 0; i < 6; i++) {
      const p = path.join(tmpDir, `kf_${i}.png`);
      writeFileSync(p, TINY_PNG_BUFFER);
      keyframePaths.push(p);
    }
    const bgmRawB64 = readFileSync(synthBgmRawPath).toString("base64");
    const lyriaSpy = vi.fn().mockResolvedValue({
      output_audio: { data: bgmRawB64, mime_type: "audio/wav" },
    });
    const lyriaRes = await generateBgmTrack({
      prompt: "Aggressive dark synthwave",
      targetDurationSec: 2.5,
      targetBpm: 138,
      keyframePaths,
      outputDir: path.join(tmpDir, "bgm_lyria_direct"),
      client: { interactions: { create: lyriaSpy } },
    });
    const lyriaReq = lyriaSpy.mock.calls[0]?.[0] as {
      model: string;
      input: Array<{ type: string }>;
    };
    expect(lyriaReq.model).toBe("lyria-3.5");
    expect(lyriaReq.input.filter((p) => p.type === "image")).toHaveLength(4);
    expect(lyriaRes.durationSec).toBeCloseTo(2.5, 1);

    // Direct prepareBgmBedWav check
    const shortBed = await prepareBgmBedWav({
      rawAudioPath: synthBgmRawPath,
      outputWavPath: path.join(tmpDir, "bgm_short.wav"),
      targetDurationSec: 2.0,
    });
    expect(shortBed.durationSec).toBeCloseTo(2.0, 1);
  });

  // -------------------------------------------------------------------------
  // 6. Gated Graphic Badges & HyperFrames Snapshot vs Generative Thumbnails
  // -------------------------------------------------------------------------
  it("gates Nano Banana 3 badges/thumbnails on generativeGraphics and uses HyperFrames snapshots by default", async () => {
    expect(IMAGE_MODEL).toBe("gemini-nano-banana-3");
    expect(IMAGE_API_VERSION).toBe("v1beta");
    expect(IMAGE_TIMEOUT_MS).toBe(300_000);

    const blueprint = makeBlueprint();
    const clip1 = makeSampleClip("clip_with_audio", "clip_audio.mp4", 9.4);
    const solvedScenes: SolvedTimelineScene[] = [
      {
        sceneIndex: 0,
        scene: blueprint.scenes[0]!,
        clip: clip1,
        clipPath: clipWithAudioPath,
        timelineStartSec: 0,
        timelineEndSec: 2.5,
        mediaStartSec: 0.2,
        elementDurationSec: 2.5,
        masterPeakSec: 1.1,
        transitionOut: null,
      },
    ];
    const copy: PublishCopy = {
      youtubeTitle: "INSANE 1v3 Kraber Clutch",
      shortsTitle: "1v3 Kraber Wipe",
      tiktokCaption: "Wait for shot 3",
      description: "Ranked clutch",
      hashtags: ["#apex"],
      chapters: [],
      thumbnailHeadline: "1V3 CLUTCH",
    };

    // A. generativeGraphics=false skips Nano Banana 3 completely for badges
    const neverCalledBadgeSpy = vi.fn();
    const skippedBadges = await synthesizeGraphicBadges({
      badges: blueprint.graphicBadges,
      outputDir: path.join(tmpDir, "badges_disabled"),
      config: makeBaseConfig(tmpDir, sfxDir, {
        generativeGraphics: false,
        geminiApiKey: "test-key",
      }),
      client: { interactions: { create: neverCalledBadgeSpy } },
    });
    expect(skippedBadges).toEqual({});
    expect(neverCalledBadgeSpy).not.toHaveBeenCalled();

    // B. generativeGraphics=true + HTTP 402 fails gracefully returning {}
    const badge402Spy = vi.fn().mockRejectedValue(new Error("HTTP 402 Quota Exhausted"));
    const failedBadges = await synthesizeGraphicBadges({
      badges: blueprint.graphicBadges,
      outputDir: path.join(tmpDir, "badges_402"),
      config: makeBaseConfig(tmpDir, sfxDir, {
        generativeGraphics: true,
        geminiApiKey: "test-key",
      }),
      client: { interactions: { create: badge402Spy } },
    });
    expect(badge402Spy).toHaveBeenCalledTimes(1);
    expect(failedBadges).toEqual({});

    // C. Direct Nano Banana 3 badge payload verification (no max_output_tokens)
    const okBadgeSpy = vi.fn().mockResolvedValue({
      output_image: { data: TINY_PNG_B64, mime_type: "image/png" },
    });
    const badgeRes = await generateGraphicBadge({
      badge: blueprint.graphicBadges[0]!,
      outputDir: path.join(tmpDir, "badges_ok"),
      accentHex: "#FF3B5C",
      client: { interactions: { create: okBadgeSpy } },
    });
    expect(existsSync(badgeRes.assetPath)).toBe(true);
    const badgeReq = okBadgeSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(badgeReq.model).toBe("gemini-nano-banana-3");
    expect(badgeReq.generation_config).toEqual({ thinking_level: "medium" });
    expect("max_output_tokens" in (badgeReq.generation_config as Record<string, unknown>)).toBe(
      false,
    );

    // D. Default thumbnails (!generativeGraphics) capture t=0.6s directly via runner.snapshot(...)
    const snapshotSpy = vi.fn().mockImplementation(async (_dir: string, opts: { outputDir: string }) => ({
      timestampsSec: [0.6],
      framePaths: [snapshotFixturePngPath],
      contactSheetPath: path.join(opts.outputDir, "contact-sheet.jpg"),
    }));
    const mockRunner = {
      mode: "local",
      snapshot: snapshotSpy,
    } as unknown as HyperFramesRunner;
    const mockCompiled = {
      runDir: tmpDir,
      briefPath: "",
      storyboardPath: "",
      scriptPath: "",
      edlPath: "",
      vertical: {
        format: "9x16",
        projectDir: path.join(tmpDir, "proj_9x16"),
        indexHtmlPath: "",
        hyperframesJsonPath: "",
        width: 1080,
        height: 1920,
        fps: 60,
        totalDurationSec: 5.5,
        solvedScenes,
        captionPages: [],
      },
      landscape: {
        format: "16x9",
        projectDir: path.join(tmpDir, "proj_16x9"),
        indexHtmlPath: "",
        hyperframesJsonPath: "",
        width: 1920,
        height: 1080,
        fps: 60,
        totalDurationSec: 5.5,
        solvedScenes,
        captionPages: [],
      },
    } as DualCompiledProjects;

    const nanoNotCalledSpy = vi.fn();
    const snapThumbs = await generateThumbnails({
      blueprint,
      solvedScenes,
      copy,
      outputDir: path.join(tmpDir, "thumbs_snapshot"),
      config: makeBaseConfig(tmpDir, sfxDir, {
        generativeGraphics: false,
        geminiApiKey: "test-key",
      }),
      compiledProjects: mockCompiled,
      runner: mockRunner,
      client: { interactions: { create: nanoNotCalledSpy } },
    });

    expect(nanoNotCalledSpy).not.toHaveBeenCalled();
    expect(snapshotSpy).toHaveBeenCalledTimes(2);
    expect(snapshotSpy.mock.calls[0]?.[1]?.timestampsSec).toEqual([0.6]);
    expect(snapshotSpy.mock.calls[1]?.[1]?.timestampsSec).toEqual([0.6]);

    const probe9 = JSON.parse(
      (
        await runFfprobe([
          "-v",
          "error",
          "-show_entries",
          "stream=width,height",
          "-of",
          "json",
          snapThumbs.thumb9x16Path,
        ])
      ).stdout,
    ) as { streams: Array<{ width: number; height: number }> };
    const probe16 = JSON.parse(
      (
        await runFfprobe([
          "-v",
          "error",
          "-show_entries",
          "stream=width,height",
          "-of",
          "json",
          snapThumbs.thumb16x9Path,
        ])
      ).stdout,
    ) as { streams: Array<{ width: number; height: number }> };
    expect(probe9.streams[0]).toEqual({ width: 1080, height: 1920 });
    expect(probe16.streams[0]).toEqual({ width: 1920, height: 1080 });

    // E. generativeGraphics=true + HTTP 402 falls back cleanly to FFmpeg poster
    const thumb402Spy = vi.fn().mockRejectedValue(new Error("HTTP 402 Payment Required"));
    const fallbackThumbs = await generateThumbnails({
      blueprint,
      solvedScenes,
      copy,
      outputDir: path.join(tmpDir, "thumbs_402_fallback"),
      config: makeBaseConfig(tmpDir, sfxDir, {
        generativeGraphics: true,
        geminiApiKey: "test-key",
      }),
      client: { interactions: { create: thumb402Spy } },
    });
    expect(thumb402Spy).toHaveBeenCalledTimes(2);
    expect(existsSync(fallbackThumbs.thumb9x16Path)).toBe(true);
    expect(existsSync(fallbackThumbs.thumb16x9Path)).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 7. FFmpeg Mixdown & End-to-End synthesizeMediaBundle Orchestration
  // -------------------------------------------------------------------------
  it("orchestrates synthesizeMediaBundle natively (masterAudioPath=null by default, discrete sfxCues) and supports optional master mixdown", async () => {
    expect(buildAtempoFilterChain(1.0)).toEqual([]);
    expect(buildAtempoFilterChain(2.5)).toEqual(["atempo=2.0", "atempo=1.25000"]);

    const blueprint = makeBlueprint();
    const sfxPaths: Record<SfxKind, string> = await ensureBundledSfxAssets(sfxDir);
    const clip1 = makeSampleClip("clip_with_audio", "clip_audio.mp4", 9.4);
    const clip2 = makeSampleClip("clip_silent_video", "clip_silent.mp4", 7.2);

    const solvedScenes: SolvedTimelineScene[] = [
      {
        sceneIndex: 0,
        scene: blueprint.scenes[0]!,
        clip: clip1,
        clipPath: clipWithAudioPath,
        timelineStartSec: 0,
        timelineEndSec: 2.5,
        mediaStartSec: 0.2,
        elementDurationSec: 2.5,
        masterPeakSec: 1.1,
        transitionOut: {
          fromSceneId: "scene_1",
          toSceneId: "scene_2",
          shader: "whip-pan",
          startSec: 2.15,
          durationSec: 0.35,
          sfx: "whoosh_fast",
        },
      },
      {
        sceneIndex: 1,
        scene: blueprint.scenes[1]!,
        clip: clip2,
        clipPath: clipSilentVideoPath,
        timelineStartSec: 2.15,
        timelineEndSec: 4.15,
        mediaStartSec: 0,
        elementDurationSec: 2.0,
        masterPeakSec: 3.05,
        transitionOut: null,
      },
    ];

    const scheduled = scheduleSfxEvents(blueprint, solvedScenes, sfxPaths, 5.15);
    expect(scheduled).toHaveLength(4);

    // Direct FFmpeg mixMasterAudio check
    const masterOut = path.join(tmpDir, "mix_test", "master_audio.wav");
    const mixRes = await mixMasterAudio({
      blueprint,
      solvedScenes,
      voiceClips: [
        {
          id: "vo_hook",
          sceneIndex: 0,
          offsetInSceneSec: 0.1,
          audioPath: synthVoiceWavPath,
          durationSec: 1.6,
          text: "Watch this clutch!",
          words: [],
        },
      ],
      bgmPath: synthBgmRawPath,
      sfxPaths,
      outputWavPath: masterOut,
      totalDurationSec: 5.15,
    });
    expect(existsSync(mixRes.masterAudioPath)).toBe(true);
    expect(mixRes.includedGameplayScenes).toBe(1);
    expect(mixRes.includedVoiceClips).toBe(1);
    expect(mixRes.hasBgm).toBe(true);
    expect(mixRes.filterGraph).toContain("sidechaincompress=");
    expect(mixRes.filterGraph).toContain("alimiter=limit=0.89");

    // End-to-end synthesizeMediaBundle: ElevenLabs + local BGM + discrete sfxCues + masterAudioPath=null
    const bundle: ResolvedStage1Bundle = {
      manifestPath: path.join(tmpDir, "manifest.json"),
      bundleRootDir: tmpDir,
      manifest: {
        schema_version: "1.0.0",
        run_id: "test_run",
        created_at_utc: "2026-12-16T00:00:00Z",
        drive_root_folder_id: "root",
        scenario_prompt: "Best clutch highlights",
        deep_scan_used: false,
        total_source_videos: 1,
        all_videos_verified_100_percent: true,
        clips: [clip1, clip2],
      },
      resolvedClipPaths: {
        clip_with_audio: clipWithAudioPath,
        clip_silent_video: clipSilentVideoPath,
      },
    };

    const mp3B64 = readFileSync(synthVoiceMp3Path).toString("base64");
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          audio_base64: mp3B64,
          alignment: makeCharAlignment("Watch this clutch!"),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const mediaBundle = await synthesizeMediaBundle({
      blueprint,
      solvedScenes,
      bundle,
      workDir: path.join(tmpDir, "e2e_native"),
      config: makeBaseConfig(tmpDir, sfxDir, {
        ttsProvider: "elevenlabs",
        elevenlabsApiKey: "el_key",
        bgmFilePath: synthBgmRawPath,
        generativeGraphics: false,
      }),
      clients: {
        fetch: fetchSpy as unknown as typeof fetch,
      },
    });

    expect(mediaBundle.voiceClips).toHaveLength(1);
    expect(mediaBundle.bgmPath).not.toBeNull();
    expect(existsSync(mediaBundle.bgmPath!)).toBe(true);
    expect(mediaBundle.bgmDurationSec).toBeGreaterThan(4.5);
    expect(mediaBundle.badgeAssetPaths).toEqual({});
    expect(Object.keys(mediaBundle.sfxPaths)).toHaveLength(6);
    expect(mediaBundle.sfxCues).toHaveLength(4);
    expect(mediaBundle.sfxCues?.[0]?.id).toBe("sfx_001");
    expect(mediaBundle.masterAudioPath).toBeNull();
    expect(mediaBundle.masterAudioDurationSec).toBe(0);
    expect(mediaBundle.allWordsTimeline.map((w) => w.text)).toEqual(["Watch", "this", "clutch!"]);
    // Offset in scene 0 is 0.1s
    expect(mediaBundle.allWordsTimeline[0]?.startSec).toBeGreaterThanOrEqual(0.1);

    // Optional bakeMasterAudio=true still builds real master_audio.wav when requested
    const bakedBundle = await synthesizeMediaBundle({
      blueprint,
      solvedScenes,
      bundle,
      workDir: path.join(tmpDir, "e2e_baked"),
      config: makeBaseConfig(tmpDir, sfxDir, {
        ttsProvider: "none",
        bgmFilePath: synthBgmRawPath,
        generativeGraphics: false,
      }),
      bakeMasterAudio: true,
    });
    expect(bakedBundle.voiceClips).toEqual([]);
    expect(bakedBundle.masterAudioPath).not.toBeNull();
    expect(existsSync(bakedBundle.masterAudioPath!)).toBe(true);
    expect(await probeMediaDurationSec(bakedBundle.masterAudioPath!)).toBeCloseTo(5.15, 1);
  }, 60_000);
});
