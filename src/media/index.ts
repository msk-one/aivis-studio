import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { HyperFramesRunner } from "../hyperframes/index.js";
import type {
  EditBlueprint,
  PublishCopy,
  ResolvedStage1Bundle,
  ScheduledSfxCue,
  SfxKind,
  SolvedTimelineScene,
  StudioConfig,
  SynthesizedMediaBundle,
  SynthesizedVoiceClip,
  WordTimestamp,
} from "../types/core.js";
import { buildScheduledSfxCues, mixMasterAudio } from "./audio-mix.js";
import {
  generateThumbnails,
  synthesizeGraphicBadges,
  type GraphicsClientLike,
} from "./graphics.js";
import {
  extractClipKeyframePng,
  MAX_MUSIC_KEYFRAMES,
  synthesizeBgmTrack,
  type MusicClientLike,
} from "./music.js";
import { ensureBundledSfxAssets } from "./sfx.js";
import {
  buildProportionalWordTimestamps,
  synthesizeAllVoiceSegments,
  type ExecScriptImpl,
} from "./voice.js";

export * from "./voice.js";
export * from "./music.js";
export * from "./graphics.js";
export * from "./sfx.js";
export * from "./audio-mix.js";

export interface MediaSynthesisClients {
  fetch?: typeof fetch;
  execScript?: ExecScriptImpl;
  music?: MusicClientLike;
  graphics?: GraphicsClientLike;
  runner?: HyperFramesRunner;
}

export interface SynthesizeMediaBundleInput {
  blueprint: EditBlueprint;
  solvedScenes: SolvedTimelineScene[];
  bundle: ResolvedStage1Bundle;
  workDir: string;
  config: StudioConfig;
  clients?: MediaSynthesisClients;
  /**
   * When true, also bakes a pre-mixed FFmpeg `master_audio.wav`.
   * Defaults to `false` because HyperFrames Studio mixes discrete `<video data-has-audio>` +
   * `<audio>` voice/SFX/BGM tracks natively.
   */
  bakeMasterAudio?: boolean;
  /** Optional override for testing `~/.hyperframes/credentials` auto-detection. */
  credentialsPath?: string;
}

/**
 * Sample up to `maxCount` evenly-distributed peak keyframe PNGs across solved scenes
 * to ground optional Lyria 3.5 music generation in the visual tone of the gameplay clips.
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
 * Fallback word timeline builder from Stage 1 clip transcripts when voiceover is disabled
 * or skipped (`ttsProvider === "none"`). Maps overlapping clip transcript segments into
 * master timeline coordinates.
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
 * 1. Ensures bundled CC0 stereo 48kHz SFX assets exist and builds discrete `sfxCues`
 * 2. Synthesizes voiceover clips + word timestamps via ElevenLabs `/with-timestamps`,
 *    HeyGen (`heygen-tts.mjs --words`), or skips cleanly when provider resolves to `"none"`
 * 3. Resolves optional BGM (`config.bgmFilePath` -> HeyGen catalog -> optional Lyria 3.5)
 * 4. Synthesizes optional graphic badges (strictly gated by `config.generativeGraphics`)
 * 5. Leaves `masterAudioPath: null` by default so HyperFrames Studio mixes discrete tracks
 *    natively (unless `bakeMasterAudio: true` is explicitly requested)
 */
export async function synthesizeMediaBundle(
  input: SynthesizeMediaBundleInput,
): Promise<SynthesizedMediaBundle> {
  const { blueprint, solvedScenes, workDir, config, clients, bakeMasterAudio = false } = input;
  const mediaDir = path.join(workDir, "media");
  const voiceDir = path.join(mediaDir, "voice");
  const bgmDir = path.join(mediaDir, "bgm");
  const badgesDir = path.join(mediaDir, "badges");
  const keyframesDir = path.join(mediaDir, "keyframes");
  mkdirSync(mediaDir, { recursive: true });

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

  // 2. Voiceover synthesis (ElevenLabs | HeyGen | none) + master timeline word coordinates
  let voiceClips: SynthesizedVoiceClip[] = [];
  const allWordsTimeline: WordTimestamp[] = [];

  if (blueprint.useVoiceover && blueprint.voiceoverSegments.length > 0) {
    const rawVoiceClips = await synthesizeAllVoiceSegments({
      segments: blueprint.voiceoverSegments,
      outputDir: voiceDir,
      config,
      fetchImpl: clients?.fetch,
      execImpl: clients?.execScript,
      credentialsPath: input.credentialsPath,
    });

    // Schedule voiceover clips monotonically on Lane 4 so spoken lines never overlap each other
    // or start on top of the Outro CTA card.
    const sortedVoiceClips = [...rawVoiceClips].sort((a, b) => {
      const aStart = (sceneByIndex.get(a.sceneIndex)?.timelineStartSec ?? 0) + Math.max(0, a.offsetInSceneSec);
      const bStart = (sceneByIndex.get(b.sceneIndex)?.timelineStartSec ?? 0) + Math.max(0, b.offsetInSceneSec);
      return aStart - bStart;
    });

    const maxVoiceWindowEnd =
      outroDur > 0 && maxSceneEnd > 1.0 ? maxSceneEnd : totalDurationSec;
    const minVoiceGapSec = 0.12;
    let voiceCursorSec = 0;

    for (const vc of sortedVoiceClips) {
      const sceneStart = sceneByIndex.get(vc.sceneIndex)?.timelineStartSec ?? 0;
      const desiredStart = Math.max(0, sceneStart + Math.max(0, vc.offsetInSceneSec));
      const effectiveStart = Number(Math.max(desiredStart, voiceCursorSec).toFixed(3));
      if (effectiveStart >= maxVoiceWindowEnd - 0.25) {
        continue;
      }

      const adjustedClip: SynthesizedVoiceClip = {
        ...vc,
        offsetInSceneSec: Number((effectiveStart - sceneStart).toFixed(3)),
      };
      voiceClips.push(adjustedClip);
      voiceCursorSec = Number((effectiveStart + vc.durationSec + minVoiceGapSec).toFixed(3));

      for (const w of vc.words) {
        const wStart = Number((w.startSec + effectiveStart).toFixed(4));
        const wEnd = Number(
          Math.min(maxVoiceWindowEnd - 0.02, Math.max(wStart + 0.02, w.endSec + effectiveStart)).toFixed(4),
        );
        if (wStart >= maxVoiceWindowEnd - 0.08) continue;
        allWordsTimeline.push({
          ...w,
          startSec: wStart,
          endSec: wEnd,
        });
      }
    }
  }

  if (allWordsTimeline.length > 0) {
    allWordsTimeline.sort((a, b) => a.startSec - b.startSec);
  } else {
    allWordsTimeline.push(...buildTranscriptFallbackWords(solvedScenes));
  }

  // 3. Optional BGM (local bgmFilePath -> HeyGen catalog -> optional Lyria 3.5)
  let bgmPath: string | null = null;
  let bgmDurationSec = 0;

  const hasLocalBgm = Boolean(config.bgmFilePath && existsSync(config.bgmFilePath));
  if (blueprint.useBgm && (hasLocalBgm || blueprint.bgmPrompt.trim())) {
    const needsKeyframes =
      !hasLocalBgm &&
      Boolean(clients?.music || config.geminiApiKey?.trim()) &&
      Boolean(blueprint.bgmPrompt.trim());
    const keyframes = needsKeyframes
      ? await extractRepresentativeKeyframes(solvedScenes, keyframesDir, MAX_MUSIC_KEYFRAMES)
      : [];

    const bgmResult = await synthesizeBgmTrack({
      prompt: blueprint.bgmPrompt,
      targetDurationSec: totalDurationSec,
      targetBpm: blueprint.bgmTargetBpm,
      instrumentalOnly: blueprint.useVoiceover && voiceClips.length > 0,
      keyframePaths: keyframes,
      outputDir: bgmDir,
      workDir,
      config,
      client: clients?.music,
      runner: clients?.runner,
    });

    if (bgmResult) {
      bgmPath = bgmResult.bgmPath;
      bgmDurationSec = bgmResult.durationSec;
    }
  }

  // 4. Optional graphic badges (strictly gated by config.generativeGraphics)
  let badgeAssetPaths: Record<string, string> = {};
  if (blueprint.useGraphicOverlays && blueprint.graphicBadges.length > 0) {
    badgeAssetPaths = await synthesizeGraphicBadges({
      badges: blueprint.graphicBadges,
      outputDir: badgesDir,
      config,
      accentHex: blueprint.theme.accentHex,
      client: clients?.graphics,
    });
  }

  // 5. Discrete scheduled SFX cues for native HyperFrames Studio timeline lanes
  const sfxCues: ScheduledSfxCue[] = await buildScheduledSfxCues(
    blueprint,
    solvedScenes,
    sfxPaths,
    totalDurationSec,
  );

  // 6. Optional pre-mixed master audio WAV (null by default; HyperFrames mixes tracks natively)
  let masterAudioPath: string | null = null;
  let masterAudioDurationSec = 0;

  if (bakeMasterAudio) {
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
    masterAudioPath = mixed.masterAudioPath;
    masterAudioDurationSec = mixed.durationSec;
  }

  return {
    voiceClips,
    bgmPath,
    bgmDurationSec,
    badgeAssetPaths,
    sfxPaths,
    sfxCues,
    masterAudioPath,
    masterAudioDurationSec,
    allWordsTimeline,
  };
}

// Re-export explicit top-level contracts for clarity
export { generateThumbnails, ensureBundledSfxAssets };
export type { PublishCopy };
