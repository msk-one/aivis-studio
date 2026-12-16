import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type {
  EditBlueprint,
  PublishCopy,
  ResolvedStage1Bundle,
  SfxKind,
  SolvedTimelineScene,
  StudioConfig,
  SynthesizedMediaBundle,
  SynthesizedVoiceClip,
  WordTimestamp,
} from "../types/core.js";
import {
  alignVoiceAudio,
  buildProportionalWordTimestamps,
  type TranscribeClientLike,
} from "./align.js";
import { mixMasterAudio } from "./audio-mix.js";
import {
  generateGraphicBadges,
  generateThumbnails,
  type GraphicsClientLike,
} from "./graphics.js";
import {
  extractClipKeyframePng,
  generateBgmTrack,
  MAX_MUSIC_KEYFRAMES,
  type MusicClientLike,
} from "./music.js";
import { ensureBundledSfxAssets } from "./sfx.js";
import { synthesizeVoiceSegment, type TtsClientLike } from "./tts.js";

export * from "./tts.js";
export * from "./align.js";
export * from "./music.js";
export * from "./graphics.js";
export * from "./sfx.js";
export * from "./audio-mix.js";

export interface MediaSynthesisClients {
  tts?: TtsClientLike;
  transcribe?: TranscribeClientLike;
  music?: MusicClientLike;
  graphics?: GraphicsClientLike;
}

export interface SynthesizeMediaBundleInput {
  blueprint: EditBlueprint;
  solvedScenes: SolvedTimelineScene[];
  bundle: ResolvedStage1Bundle;
  workDir: string;
  config: StudioConfig;
  clients?: MediaSynthesisClients;
}

/**
 * Sample up to `maxCount` evenly-distributed peak keyframe PNGs across solved scenes
 * to ground Lyria 3.5 music generation in the visual tone of the gameplay clips.
 */
async function extractRepresentativeKeyframes(
  solvedScenes: SolvedTimelineScene[],
  keyframesDir: string,
  maxCount = MAX_MUSIC_KEYFRAMES,
): Promise<string[]> {
  if (solvedScenes.length === 0) return [];
  mkdirSync(keyframesDir, { recursive: true });

  const indices: number[] = [];
  if (solvedScenes.length <= maxCount) {
    for (let i = 0; i < solvedScenes.length; i++) indices.push(i);
  } else {
    for (let k = 0; k < maxCount; k++) {
      const idx = Math.round((k * (solvedScenes.length - 1)) / (maxCount - 1));
      if (!indices.includes(idx)) indices.push(idx);
    }
  }

  const paths: string[] = [];
  for (const idx of indices) {
    const solved = solvedScenes[idx];
    if (!solved || !existsSync(solved.clipPath)) continue;
    const peakTs = Math.max(
      0,
      Math.min(
        Math.max(0, solved.clip.clip_duration_sec - 0.1),
        solved.mediaStartSec + solved.scene.peakOffsetInSceneSec,
      ),
    );
    const outPath = path.join(keyframesDir, `scene_${solved.sceneIndex}_keyframe.png`);
    const extracted = await extractClipKeyframePng(solved.clipPath, peakTs, outPath, 960);
    if (extracted) paths.push(extracted);
  }

  return paths;
}

/**
 * Fallback word timeline builder from Stage 1 clip transcripts when voiceover is disabled.
 * Maps overlapping clip transcript segments into master timeline coordinates.
 */
function buildTranscriptFallbackWords(solvedScenes: SolvedTimelineScene[]): WordTimestamp[] {
  const words: WordTimestamp[] = [];
  for (const solved of solvedScenes) {
    const clipStart = solved.mediaStartSec;
    const rate = Math.max(0.5, Math.min(2.5, solved.scene.playbackRate || 1.0));
    const clipEnd = clipStart + solved.elementDurationSec * rate;

    for (let tIdx = 0; tIdx < solved.clip.transcript.length; tIdx++) {
      const seg = solved.clip.transcript[tIdx];
      if (!seg || !seg.text.trim()) continue;
      const overlapStart = Math.max(clipStart, seg.start_in_clip_sec);
      const overlapEnd = Math.min(clipEnd, seg.end_in_clip_sec);
      if (overlapEnd - overlapStart < 0.08) continue;

      const timelineStart = solved.timelineStartSec + (overlapStart - clipStart) / rate;
      const timelineDur = (overlapEnd - overlapStart) / rate;
      const segWords = buildProportionalWordTimestamps(
        seg.text,
        timelineDur,
        timelineStart,
        `clip_${solved.sceneIndex}_tr_${tIdx}`,
      );
      for (const w of segWords) {
        words.push({
          ...w,
          speaker: seg.speaker_or_source || undefined,
        });
      }
    }
  }
  words.sort((a, b) => a.startSec - b.startSec);
  return words;
}

/**
 * End-to-end media synthesis orchestrator:
 * 1. Ensures bundled CC0 stereo 48kHz SFX assets exist
 * 2. Synthesizes TTS voiceovers (`gemini-3.8-flash-tts`) & aligns word timestamps (`gemini-3.5-transcribe` + deterministic fallback)
 * 3. Generates visual-grounded BGM (`lyria-3.5`) & trims/fades to exact duration
 * 4. Generates native-alpha 2K PNG callout badges (`gemini-nano-banana-3`, v1beta)
 * 5. Pre-mixes sidechain-ducked, brickwall-limited 48kHz stereo `master_audio.wav`
 */
export async function synthesizeMediaBundle(
  input: SynthesizeMediaBundleInput,
): Promise<SynthesizedMediaBundle> {
  const { blueprint, solvedScenes, workDir, config, clients } = input;
  const mediaDir = path.join(workDir, "media");
  const voiceDir = path.join(mediaDir, "voice");
  const bgmDir = path.join(mediaDir, "bgm");
  const badgesDir = path.join(mediaDir, "badges");
  const keyframesDir = path.join(mediaDir, "keyframes");
  mkdirSync(mediaDir, { recursive: true });

  const apiKey = config.geminiApiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;

  // 1. Bundled studio-grade SFX assets
  const sfxPaths: Record<SfxKind, string> = await ensureBundledSfxAssets(config.sfxAssetsDir);

  const sceneByIndex = new Map<number, SolvedTimelineScene>();
  let maxSceneEnd = 0;
  for (const s of solvedScenes) {
    sceneByIndex.set(s.sceneIndex, s);
    if (s.timelineEndSec > maxSceneEnd) maxSceneEnd = s.timelineEndSec;
  }
  const outroDur = Math.max(0, blueprint.outroCta?.durationSec ?? 0);
  const totalDurationSec = Math.max(1.0, maxSceneEnd + outroDur || blueprint.targetDurationSec);

  // 2. Voiceover TTS + word-level alignment
  const voiceClips: SynthesizedVoiceClip[] = [];
  const allWordsTimeline: WordTimestamp[] = [];

  if (
    blueprint.useVoiceover &&
    blueprint.voiceoverSegments.length > 0 &&
    (clients?.tts || apiKey)
  ) {
    for (const seg of blueprint.voiceoverSegments) {
      if (!seg.text.trim()) continue;
      try {
        const audio = await synthesizeVoiceSegment({
          segment: seg,
          outputDir: voiceDir,
          defaultVoiceName: blueprint.voiceName || "Kore",
          apiKey,
          client: clients?.tts,
        });

        const localWords = await alignVoiceAudio({
          audioPath: audio.audioPath,
          scriptText: seg.text,
          durationSec: audio.durationSec,
          offsetSec: 0,
          idPrefix: `vo_${seg.id}`,
          apiKey,
          client: clients?.transcribe,
        });

        voiceClips.push({
          id: seg.id,
          sceneIndex: seg.sceneIndex,
          offsetInSceneSec: seg.offsetInSceneSec,
          audioPath: audio.audioPath,
          durationSec: audio.durationSec,
          text: seg.text,
          words: localWords,
        });

        const sceneStart = sceneByIndex.get(seg.sceneIndex)?.timelineStartSec ?? 0;
        const globalOffset = Math.max(0, sceneStart + seg.offsetInSceneSec);
        for (const w of localWords) {
          allWordsTimeline.push({
            ...w,
            startSec: Number((w.startSec + globalOffset).toFixed(4)),
            endSec: Number((w.endSec + globalOffset).toFixed(4)),
          });
        }
      } catch {
        // Non-fatal: continue synthesizing remaining segments
      }
    }
  }

  if (allWordsTimeline.length > 0) {
    allWordsTimeline.sort((a, b) => a.startSec - b.startSec);
  } else if (!blueprint.useVoiceover) {
    allWordsTimeline.push(...buildTranscriptFallbackWords(solvedScenes));
  }

  // 3. Lyria 3.5 BGM generation grounded by up to 4 clip keyframes
  let bgmPath: string | null = null;
  let bgmDurationSec = 0;

  if (blueprint.useBgm && blueprint.bgmPrompt.trim() && (clients?.music || apiKey)) {
    try {
      const keyframes = await extractRepresentativeKeyframes(
        solvedScenes,
        keyframesDir,
        MAX_MUSIC_KEYFRAMES,
      );
      const generatedBgm = await generateBgmTrack({
        prompt: blueprint.bgmPrompt,
        targetDurationSec: totalDurationSec,
        targetBpm: blueprint.bgmTargetBpm,
        instrumentalOnly: blueprint.useVoiceover,
        keyframePaths: keyframes,
        outputDir: bgmDir,
        apiKey,
        client: clients?.music,
      });
      bgmPath = generatedBgm.bgmPath;
      bgmDurationSec = generatedBgm.durationSec;
    } catch {
      bgmPath = null;
      bgmDurationSec = 0;
    }
  }

  // 4. Nano Banana 3 transparent RGBA 2K PNG graphic badges
  let badgeAssetPaths: Record<string, string> = {};
  if (
    blueprint.useGraphicOverlays &&
    blueprint.graphicBadges.length > 0 &&
    (clients?.graphics || apiKey)
  ) {
    badgeAssetPaths = await generateGraphicBadges({
      badges: blueprint.graphicBadges,
      outputDir: badgesDir,
      accentHex: blueprint.theme.accentHex,
      apiKey,
      client: clients?.graphics,
    });
  }

  // 5. Master pre-mixed sidechain-ducked 48kHz stereo WAV
  const masterAudioOutputPath = path.join(mediaDir, "master_audio.wav");
  const mixed = await mixMasterAudio({
    blueprint,
    solvedScenes,
    voiceClips,
    bgmPath,
    sfxPaths,
    outputWavPath: masterAudioOutputPath,
    totalDurationSec,
  });

  return {
    voiceClips,
    bgmPath,
    bgmDurationSec,
    badgeAssetPaths,
    sfxPaths,
    masterAudioPath: mixed.masterAudioPath,
    masterAudioDurationSec: mixed.durationSec,
    allWordsTimeline,
  };
}

// Re-export explicit top-level contracts for clarity
export { generateThumbnails, ensureBundledSfxAssets };
export type { PublishCopy };
