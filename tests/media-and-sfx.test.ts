import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  CatalogClip,
  EditBlueprint,
  PublishCopy,
  ResolvedStage1Bundle,
  SfxKind,
  SolvedTimelineScene,
  StudioConfig,
} from "../src/types/core.js";
import {
  alignVoiceAudio,
  buildAtempoFilterChain,
  buildProportionalWordTimestamps,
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
  parseTranscriptionWords,
  prepareBgmBedWav,
  probeMediaDurationSec,
  runFfmpeg,
  runFfprobe,
  scheduleSfxEvents,
  SFX_KINDS,
  SFX_SPECS,
  synthesizeMediaBundle,
  synthesizeVoiceSegment,
  TRANSCRIBE_API_VERSION,
  TRANSCRIBE_MODEL,
  TTS_API_VERSION,
  TTS_MODEL,
  TTS_TIMEOUT_MS,
} from "../src/media/index.js";

// Minimal 1x1 transparent PNG bytes for mocked Nano Banana 3 image responses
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
        text: "Watch this unreal one versus three clutch!",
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

describe("Gemini Media Synthesis, DSP SFX & FFmpeg Audio Mixdown", () => {
  let tmpDir: string;
  let clipWithAudioPath: string;
  let clipSilentVideoPath: string;
  let synthVoiceWavPath: string;
  let synthBgmRawPath: string;
  let sfxDir: string;

  beforeAll(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "aivis-media-test-"));
    sfxDir = path.join(tmpDir, "sfx");
    clipWithAudioPath = path.join(tmpDir, "clip_audio.mp4");
    clipSilentVideoPath = path.join(tmpDir, "clip_silent.mp4");
    synthVoiceWavPath = path.join(tmpDir, "voice_fixture.wav");
    synthBgmRawPath = path.join(tmpDir, "bgm_raw_with_silence.wav");

    // 1. Create a real 4s synthetic MP4 WITH video + stereo 48kHz audio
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

    // 2. Create a real 3s synthetic MP4 WITHOUT any audio stream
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

    // 3. Create a 1.6s synthetic voiceover WAV (440Hz tone burst)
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

    // 4. Create a synthetic BGM WAV with 0.6s dead leading silence + 3.0s musical tone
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
  }, 60_000);

  afterAll(() => {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp file lock race
    }
  });

  // -------------------------------------------------------------------------
  // 1. Pure TypeScript DSP SFX Generation & Bundled Assets
  // -------------------------------------------------------------------------
  it("generates all 6 stereo 48kHz 16-bit PCM SFX WAVs deterministically and verifies bundled assets", async () => {
    const generated = await ensureBundledSfxAssets(sfxDir, { overwrite: true });
    const repoSfxDir = path.resolve(process.cwd(), "assets", "sfx");

    for (const kind of SFX_KINDS) {
      const spec = SFX_SPECS[kind];
      const tempWav = generated[kind];
      const bundledWav = path.join(repoSfxDir, spec.filename);

      expect(existsSync(tempWav)).toBe(true);
      expect(existsSync(bundledWav)).toBe(true);

      // Deterministic DSP check: regenerating produces identical bytes
      const bufA = generateSfxWavBuffer(kind);
      const bufB = readFileSync(tempWav);
      expect(bufA.equals(bufB)).toBe(true);
      expect(bufA.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(bufA.subarray(8, 12).toString("ascii")).toBe("WAVE");

      // Real ffprobe stream validation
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

      // Verify audio is non-silent and free of hard clipping
      let maxAbs = 0;
      let sumSq = 0;
      const sampleCount = (bufA.length - 44) / 2;
      for (let off = 44; off < bufA.length; off += 2) {
        const val = bufA.readInt16LE(off) / 32768;
        const abs = Math.abs(val);
        if (abs > maxAbs) maxAbs = abs;
        sumSq += val * val;
      }
      const rms = Math.sqrt(sumSq / sampleCount);
      expect(maxAbs).toBeGreaterThan(0.5);
      expect(maxAbs).toBeLessThanOrEqual(0.99);
      expect(rms).toBeGreaterThan(0.02);
    }
  });

  // -------------------------------------------------------------------------
  // 2. Gemini 3.8 Flash TTS Contract (v1beta)
  // -------------------------------------------------------------------------
  it("calls gemini-3.8-flash-tts on v1beta with speech_metadata and probes WAV duration", async () => {
    expect(TTS_MODEL).toBe("gemini-3.8-flash-tts");
    expect(TTS_API_VERSION).toBe("v1beta");
    expect(TTS_TIMEOUT_MS).toBe(120_000);

    const voiceWavB64 = readFileSync(synthVoiceWavPath).toString("base64");
    const createSpy = vi.fn().mockResolvedValue({
      output_audio: {
        data: voiceWavB64,
        mime_type: "audio/wav",
      },
    });

    const result = await synthesizeVoiceSegment({
      segment: {
        id: "seg_intro",
        sceneIndex: 0,
        offsetInSceneSec: 0.1,
        text: "Watch this unreal clutch!",
        stylePrompt: "excited esports caster",
        voiceName: "Puck",
      },
      outputDir: path.join(tmpDir, "tts_out"),
      client: { interactions: { create: createSpy } },
      maxRetries: 0,
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    const req = createSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(req.model).toBe("gemini-3.8-flash-tts");
    expect(req.response_format).toEqual({ type: "audio" });
    expect(req.generation_config).toEqual({
      speech_config: [{ voice: "Puck" }],
    });
    expect(req.input).toEqual([
      {
        type: "user_input",
        content: [
          {
            type: "text",
            text: "Watch this unreal clutch!",
            annotations: [
              {
                type: "speech_metadata",
                style: "excited esports caster",
              },
            ],
          },
        ],
      },
    ]);

    expect(existsSync(result.audioPath)).toBe(true);
    expect(result.durationSec).toBeCloseTo(1.6, 1);

    // Also test steps fallback extraction when output_audio is absent
    const stepsSpy = vi.fn().mockResolvedValue({
      output_audio: null,
      steps: [
        {
          type: "model_output",
          content: [{ type: "audio", data: voiceWavB64, mime_type: "audio/wav" }],
        },
      ],
    });
    const fallbackRes = await synthesizeVoiceSegment({
      segment: {
        id: "seg_steps",
        sceneIndex: 0,
        offsetInSceneSec: 0,
        text: "Fallback extraction test",
        stylePrompt: "calm",
        voiceName: "",
      },
      defaultVoiceName: "Kore",
      outputDir: path.join(tmpDir, "tts_out"),
      client: { interactions: { create: stepsSpy } },
      maxRetries: 0,
    });
    expect(fallbackRes.durationSec).toBeCloseTo(1.6, 1);
  });

  // -------------------------------------------------------------------------
  // 3. Gemini 3.5 Transcribe Alignment + Deterministic Fallback
  // -------------------------------------------------------------------------
  it("aligns word timestamps via gemini-3.5-transcribe (v1beta) and handles all fallback formats", async () => {
    expect(TRANSCRIBE_MODEL).toBe("gemini-3.5-transcribe");
    expect(TRANSCRIBE_API_VERSION).toBe("v1beta");

    const uploadSpy = vi.fn().mockResolvedValue({
      name: "files/audio_123",
      uri: "https://generativelanguage.googleapis.com/v1beta/files/audio_123",
      mimeType: "audio/wav",
      state: "PROCESSING",
    });
    const getSpy = vi.fn().mockResolvedValue({
      name: "files/audio_123",
      uri: "https://generativelanguage.googleapis.com/v1beta/files/audio_123",
      mimeType: "audio/wav",
      state: "ACTIVE",
    });
    const deleteSpy = vi.fn().mockResolvedValue({});
    const createSpy = vi.fn().mockResolvedValue({
      output_text: "Watch this clutch",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: "Watch this clutch",
              annotations: [
                { type: "word_info", text: "Watch", start_offset: "0.05s", end_offset: "0.42s" },
                { type: "word_info", text: "this", start_offset: "0.45s", end_offset: "0.80s" },
                { type: "word_info", text: "clutch", start_offset: "0.85s", end_offset: "1.45s" },
              ],
            },
          ],
        },
      ],
    });

    const words = await alignVoiceAudio({
      audioPath: synthVoiceWavPath,
      scriptText: "Watch this clutch",
      durationSec: 1.6,
      offsetSec: 1.0,
      idPrefix: "vo0",
      pollIntervalMs: 5,
      client: {
        files: { upload: uploadSpy, get: getSpy, delete: deleteSpy },
        interactions: { create: createSpy },
      },
    });

    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledWith({ name: "files/audio_123" });
    expect(deleteSpy).toHaveBeenCalledWith({ name: "files/audio_123" });

    const req = createSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(req.model).toBe("gemini-3.5-transcribe");
    expect(req.generation_config).toEqual({
      transcription_config: {
        mode: {
          type: "verbatim",
          timestamp_granularities: ["word"],
        },
      },
    });

    expect(words).toHaveLength(3);
    expect(words[0]?.text).toBe("Watch");
    expect(words[0]?.startSec).toBeCloseTo(1.05, 2);
    expect(words[2]?.endSec).toBeCloseTo(2.45, 2);

    // JSON & timestamped line parsing
    const jsonParsed = parseTranscriptionWords(
      { output_text: '```json\n[{"word":"One","start":0.0,"end":0.4},{"word":"shot!","start":0.45,"end":1.0}]\n```' },
      "One shot!",
      1.2,
      0,
    );
    expect(jsonParsed.map((w) => w.text)).toEqual(["One", "shot!"]);
    expect(jsonParsed[1]?.endSec).toBeCloseTo(1.0, 2);

    const lineParsed = parseTranscriptionWords(
      { output_text: "[0.00-0.35] Boom\n[0.40-0.90] headshot" },
      "Boom headshot",
      1.0,
      0,
    );
    expect(lineParsed.map((w) => w.text)).toEqual(["Boom", "headshot"]);

    // Deterministic character/syllable-weighted fallback when API fails
    const failingClient = {
      files: {
        upload: vi.fn().mockRejectedValue(new Error("transient 503")),
        get: vi.fn(),
      },
      interactions: { create: vi.fn() },
    };
    const fallbackWords = await alignVoiceAudio({
      audioPath: synthVoiceWavPath,
      scriptText: "Unbelievable, frame-perfect sniper flick!",
      durationSec: 1.6,
      offsetSec: 2.0,
      idPrefix: "fb",
      client: failingClient,
    });
    expect(fallbackWords.map((w) => w.text)).toEqual([
      "Unbelievable,",
      "frame-perfect",
      "sniper",
      "flick!",
    ]);
    for (let i = 0; i < fallbackWords.length; i++) {
      const w = fallbackWords[i]!;
      expect(w.startSec).toBeGreaterThanOrEqual(2.0);
      expect(w.endSec).toBeLessThanOrEqual(3.6);
      expect(w.endSec).toBeGreaterThan(w.startSec);
      if (i > 0) {
        expect(w.startSec).toBeGreaterThanOrEqual(fallbackWords[i - 1]!.endSec);
      }
    }

    // Determinism check on buildProportionalWordTimestamps
    const detA = buildProportionalWordTimestamps("Alpha beta gamma!", 2.0, 0.5);
    const detB = buildProportionalWordTimestamps("Alpha beta gamma!", 2.0, 0.5);
    expect(detA).toEqual(detB);
  });

  // -------------------------------------------------------------------------
  // 4. Lyria 3.5 Music Generation & FFmpeg BGM Bed Processing
  // -------------------------------------------------------------------------
  it("calls lyria-3.5 with up to 4 keyframe PNGs and trims silence + applies fade-out via FFmpeg", async () => {
    expect(MUSIC_MODEL).toBe("lyria-3.5");
    expect(MUSIC_API_VERSION).toBe("v1beta");
    expect(MUSIC_TIMEOUT_MS).toBe(180_000);

    // Create 6 dummy PNG keyframes to verify capping at 4
    const keyframePaths: string[] = [];
    for (let i = 0; i < 6; i++) {
      const p = path.join(tmpDir, `kf_${i}.png`);
      writeFileSync(p, TINY_PNG_BUFFER);
      keyframePaths.push(p);
    }

    const bgmRawB64 = readFileSync(synthBgmRawPath).toString("base64");
    const createSpy = vi.fn().mockResolvedValue({
      output_audio: {
        data: bgmRawB64,
        mime_type: "audio/wav",
      },
    });

    const result = await generateBgmTrack({
      prompt: "Aggressive dark synthwave gaming montage track",
      targetDurationSec: 4.5,
      targetBpm: 138,
      instrumentalOnly: true,
      keyframePaths,
      outputDir: path.join(tmpDir, "bgm_out"),
      client: { interactions: { create: createSpy } },
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    const req = createSpy.mock.calls[0]?.[0] as {
      model: string;
      input: Array<{ type: string; mime_type?: string }>;
    };
    expect(req.model).toBe("lyria-3.5");
    const imageParts = req.input.filter((p) => p.type === "image");
    expect(imageParts).toHaveLength(4);
    expect(imageParts[0]?.mime_type).toBe("image/png");

    expect(existsSync(result.bgmPath)).toBe(true);
    expect(result.durationSec).toBeCloseTo(4.5, 1);
    expect(result.leadingSilenceTrimmedSec).toBeGreaterThan(0.3);

    // Verify 48kHz stereo PCM WAV output
    const { stdout } = await runFfprobe([
      "-v",
      "error",
      "-show_entries",
      "stream=codec_name,sample_rate,channels",
      "-of",
      "json",
      result.bgmPath,
    ]);
    const probed = JSON.parse(stdout) as {
      streams: Array<{ codec_name: string; sample_rate: string; channels: number }>;
    };
    expect(probed.streams[0]?.sample_rate).toBe("48000");
    expect(probed.streams[0]?.channels).toBe(2);
    expect(probed.streams[0]?.codec_name).toBe("pcm_s16le");

    // Direct prepareBgmBedWav test for short target duration
    const shortBed = await prepareBgmBedWav({
      rawAudioPath: synthBgmRawPath,
      outputWavPath: path.join(tmpDir, "bgm_short.wav"),
      targetDurationSec: 2.0,
    });
    expect(shortBed.durationSec).toBeCloseTo(2.0, 1);
  });

  // -------------------------------------------------------------------------
  // 5. Nano Banana 3 Transparent Badges & Thumbnails (v1beta, no max_output_tokens)
  // -------------------------------------------------------------------------
  it("calls gemini-nano-banana-3 with v1beta, thinking_level medium, transparent PNG, and NO max_output_tokens", async () => {
    expect(IMAGE_MODEL).toBe("gemini-nano-banana-3");
    expect(IMAGE_API_VERSION).toBe("v1beta");
    expect(IMAGE_TIMEOUT_MS).toBe(300_000);

    const createSpy = vi.fn().mockResolvedValue({
      output_image: {
        data: TINY_PNG_B64,
        mime_type: "image/png",
      },
    });

    const badgeRes = await generateGraphicBadge({
      badge: {
        id: "badge_crown",
        sceneIndex: 0,
        prompt: "Golden glowing esports victory crown icon",
        aspectRatio: "1:1",
        placement: "top_right_safe",
      },
      outputDir: path.join(tmpDir, "badges_out"),
      accentHex: "#FF3B5C",
      client: { interactions: { create: createSpy } },
    });

    expect(existsSync(badgeRes.assetPath)).toBe(true);
    const badgeReq = createSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(badgeReq.model).toBe("gemini-nano-banana-3");
    expect(badgeReq.response_modalities).toEqual(["text", "image"]);
    expect(badgeReq.generation_config).toEqual({ thinking_level: "medium" });
    expect("max_output_tokens" in (badgeReq.generation_config as Record<string, unknown>)).toBe(
      false,
    );
    expect(badgeReq.response_format).toEqual({
      type: "image",
      background: "transparent",
      mime_type: "image/png",
      aspect_ratio: "1:1",
      image_size: "2K",
    });

    // Test generateThumbnails with Nano Banana 3 mock (passing top peak keyframe reference)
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
    const copy: PublishCopy = {
      youtubeTitle: "INSANE 1v3 Kraber Clutch",
      shortsTitle: "1v3 Kraber Wipe",
      tiktokCaption: "Wait for shot 3",
      description: "Ranked clutch",
      hashtags: ["#apex"],
      chapters: [],
      thumbnailHeadline: "1V3 CLUTCH",
    };
    const config: StudioConfig = {
      repoRoot: tmpDir,
      aivisSubmoduleDir: tmpDir,
      hyperframesSubmoduleDir: tmpDir,
      hyperframesCliBin: "hyperframes",
      vendorAssetsDir: tmpDir,
      sfxAssetsDir: sfxDir,
      directorModel: "gemini-4-carbon",
      geminiApiKey: "test-key",
      defaultFps: 60,
      criticPassCompositeThreshold: 8.0,
      criticMinCriterionThreshold: 7.0,
      maxRepairIterations: 2,
    };

    const thumbSpy = vi.fn().mockResolvedValue({
      output_image: { data: TINY_PNG_B64, mime_type: "image/png" },
    });
    const thumbs = await generateThumbnails({
      blueprint,
      solvedScenes,
      copy,
      outputDir: path.join(tmpDir, "thumbs_api"),
      config,
      client: { interactions: { create: thumbSpy } },
    });
    expect(existsSync(thumbs.thumb9x16Path)).toBe(true);
    expect(existsSync(thumbs.thumb16x9Path)).toBe(true);
    expect(thumbSpy).toHaveBeenCalledTimes(2);

    const call9x16 = thumbSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    const call16x9 = thumbSpy.mock.calls[1]?.[0] as Record<string, unknown>;
    expect(call9x16.response_format).toMatchObject({
      type: "image",
      background: "opaque",
      mime_type: "image/png",
      aspect_ratio: "9:16",
      image_size: "2K",
    });
    expect(call16x9.response_format).toMatchObject({
      type: "image",
      background: "opaque",
      mime_type: "image/png",
      aspect_ratio: "16:9",
      image_size: "2K",
    });
    expect(Array.isArray(call9x16.input)).toBe(true);
    expect("max_output_tokens" in (call9x16.generation_config as Record<string, unknown>)).toBe(
      false,
    );

    // Test graceful FFmpeg frame-poster fallback when Nano Banana 3 fails
    const failingThumbClient = {
      interactions: { create: vi.fn().mockRejectedValue(new Error("API quota")) },
    };
    const fallbackThumbs = await generateThumbnails({
      blueprint,
      solvedScenes,
      copy,
      outputDir: path.join(tmpDir, "thumbs_fallback"),
      config,
      client: failingThumbClient,
    });
    expect(existsSync(fallbackThumbs.thumb9x16Path)).toBe(true);
    expect(existsSync(fallbackThumbs.thumb16x9Path)).toBe(true);

    // Probe fallback poster dimensions (1080x1920 and 1920x1080)
    const probe9 = JSON.parse(
      (
        await runFfprobe([
          "-v",
          "error",
          "-show_entries",
          "stream=width,height",
          "-of",
          "json",
          fallbackThumbs.thumb9x16Path,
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
          fallbackThumbs.thumb16x9Path,
        ])
      ).stdout,
    ) as { streams: Array<{ width: number; height: number }> };
    expect(probe9.streams[0]).toEqual({ width: 1080, height: 1920 });
    expect(probe16.streams[0]).toEqual({ width: 1920, height: 1080 });
  });

  // -------------------------------------------------------------------------
  // 6. Real FFmpeg Audio Mixdown (Sidechain Ducking, SFX, atempo, Limiter)
  //    & End-to-End synthesizeMediaBundle Orchestration
  // -------------------------------------------------------------------------
  it("mixes gameplay, ducked BGM, voiceover, and frame-exact SFX into 48kHz stereo master_audio.wav", async () => {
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
    expect(scheduled.some((e) => e.kind === "ui_pop" && e.reason === "overlay_entrance")).toBe(
      true,
    );
    expect(scheduled.some((e) => e.kind === "impact_sub_drop" && e.reason === "peak")).toBe(true);
    expect(scheduled.some((e) => e.kind === "glitch_burst" && e.reason === "peak")).toBe(true);
    const transitionHit = scheduled.find((e) => e.reason === "transition");
    expect(transitionHit?.kind).toBe("whoosh_fast");
    expect(transitionHit?.timeSec).toBeCloseTo(2.15 + 1 / 60, 3);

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
          text: "Watch this unreal one versus three clutch!",
          words: [],
        },
      ],
      bgmPath: synthBgmRawPath,
      sfxPaths,
      outputWavPath: masterOut,
      totalDurationSec: 5.15,
    });

    expect(existsSync(mixRes.masterAudioPath)).toBe(true);
    // Scene 2 has no audio stream -> gracefully skipped -> only 1 gameplay scene included
    expect(mixRes.includedGameplayScenes).toBe(1);
    expect(mixRes.includedVoiceClips).toBe(1);
    expect(mixRes.hasBgm).toBe(true);
    expect(mixRes.durationSec).toBeCloseTo(5.15, 1);
    expect(mixRes.filterGraph).toContain("sidechaincompress=");
    expect(mixRes.filterGraph).toContain("alimiter=limit=0.89");
    expect(mixRes.filterGraph).toContain("atempo=1.25000");

    // Probe mixed WAV format
    const probed = JSON.parse(
      (
        await runFfprobe([
          "-v",
          "error",
          "-show_entries",
          "stream=codec_name,sample_rate,channels",
          "-of",
          "json",
          masterOut,
        ])
      ).stdout,
    ) as { streams: Array<{ codec_name: string; sample_rate: string; channels: number }> };
    expect(probed.streams[0]).toEqual({
      codec_name: "pcm_s16le",
      sample_rate: "48000",
      channels: 2,
    });

    // End-to-end synthesizeMediaBundle integration with mocked GenAI clients
    const voiceWavB64 = readFileSync(synthVoiceWavPath).toString("base64");
    const bgmWavB64 = readFileSync(synthBgmRawPath).toString("base64");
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
    const config: StudioConfig = {
      repoRoot: tmpDir,
      aivisSubmoduleDir: tmpDir,
      hyperframesSubmoduleDir: tmpDir,
      hyperframesCliBin: "hyperframes",
      vendorAssetsDir: tmpDir,
      sfxAssetsDir: sfxDir,
      directorModel: "gemini-4-carbon",
      geminiApiKey: "test-key",
      defaultFps: 60,
      criticPassCompositeThreshold: 8.0,
      criticMinCriterionThreshold: 7.0,
      maxRepairIterations: 2,
    };

    const mediaBundle = await synthesizeMediaBundle({
      blueprint,
      solvedScenes,
      bundle,
      workDir: path.join(tmpDir, "e2e_work"),
      config,
      clients: {
        tts: {
          interactions: {
            create: vi.fn().mockResolvedValue({
              output_audio: { data: voiceWavB64, mime_type: "audio/wav" },
            }),
          },
        },
        transcribe: {
          files: {
            upload: vi.fn().mockResolvedValue({
              name: "files/vo_1",
              uri: "https://example.invalid/files/vo_1",
              mimeType: "audio/wav",
              state: "ACTIVE",
            }),
            get: vi.fn(),
            delete: vi.fn().mockResolvedValue({}),
          },
          interactions: {
            create: vi.fn().mockResolvedValue({
              output_text: "Watch this unreal one versus three clutch!",
            }),
          },
        },
        music: {
          interactions: {
            create: vi.fn().mockResolvedValue({
              output_audio: { data: bgmWavB64, mime_type: "audio/wav" },
            }),
          },
        },
        graphics: {
          interactions: {
            create: vi.fn().mockResolvedValue({
              output_image: { data: TINY_PNG_B64, mime_type: "image/png" },
            }),
          },
        },
      },
    });

    expect(mediaBundle.voiceClips).toHaveLength(1);
    expect(mediaBundle.bgmPath).not.toBeNull();
    expect(existsSync(mediaBundle.bgmPath!)).toBe(true);
    expect(mediaBundle.bgmDurationSec).toBeGreaterThan(4.5);
    expect(existsSync(mediaBundle.badgeAssetPaths.badge_skull!)).toBe(true);
    expect(Object.keys(mediaBundle.sfxPaths)).toHaveLength(6);
    expect(mediaBundle.masterAudioPath).not.toBeNull();
    expect(existsSync(mediaBundle.masterAudioPath!)).toBe(true);
    expect(await probeMediaDurationSec(mediaBundle.masterAudioPath!)).toBeCloseTo(5.15, 1);
    expect(mediaBundle.allWordsTimeline.length).toBe(7);
    expect(mediaBundle.allWordsTimeline[0]?.startSec).toBeGreaterThanOrEqual(0.1);
  }, 60_000);
});
