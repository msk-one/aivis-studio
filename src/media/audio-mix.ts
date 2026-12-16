import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  EditBlueprint,
  ScheduledSfxCue,
  SfxKind,
  SolvedTimelineScene,
  SynthesizedVoiceClip,
} from "../types/core.js";
import { SFX_SPECS } from "./sfx.js";
import { probeMediaDurationSec, probeMediaHasAudio, runFfmpeg } from "./voice.js";

export interface ScheduledSfxEvent {
  kind: SfxKind;
  audioPath: string;
  timeSec: number;
  volume: number;
  reason: "transition" | "peak" | "overlay_entrance";
}

export interface MixMasterAudioInput {
  blueprint: EditBlueprint;
  solvedScenes: SolvedTimelineScene[];
  voiceClips: SynthesizedVoiceClip[];
  bgmPath: string | null;
  sfxPaths: Partial<Record<SfxKind, string>>;
  outputWavPath: string;
  totalDurationSec?: number;
}

export interface MixMasterAudioResult {
  masterAudioPath: string;
  durationSec: number;
  scheduledSfx: ScheduledSfxEvent[];
  includedGameplayScenes: number;
  includedVoiceClips: number;
  hasBgm: boolean;
  filterGraph: string;
}

/**
 * Convert an arbitrary playback speed (e.g. 0.5..2.5) into a valid FFmpeg `atempo` chain
 * where each stage stays within `[0.5, 2.0]`.
 */
export function buildAtempoFilterChain(playbackRate: number): string[] {
  const clamped = Math.max(0.25, Math.min(4.0, playbackRate));
  if (Math.abs(clamped - 1.0) < 0.005) return [];

  const stages: string[] = [];
  let remaining = clamped;
  while (remaining > 2.0) {
    stages.push("atempo=2.0");
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    stages.push("atempo=0.5");
    remaining /= 0.5;
  }
  if (Math.abs(remaining - 1.0) >= 0.005) {
    stages.push(`atempo=${remaining.toFixed(5)}`);
  }
  return stages;
}

/**
 * Compute frame-exact SFX placement events:
 * - Transition whooshes/glitches placed 1 frame (`1 / fps`) after `transitionOut.startSec`
 * - Peak impact/glitch hits placed at `scene.masterPeakSec`
 * - Hero overlay `ui_pop` hits placed at `scene.timelineStartSec + overlay.startInSceneSec`
 */
export function scheduleSfxEvents(
  blueprint: EditBlueprint,
  solvedScenes: SolvedTimelineScene[],
  sfxPaths: Partial<Record<SfxKind, string>>,
  totalDurationSec: number,
): ScheduledSfxEvent[] {
  const fps = blueprint.fps || 60;
  const oneFrameSec = 1 / fps;
  const sceneByIndex = new Map<number, SolvedTimelineScene>();
  for (const s of solvedScenes) {
    sceneByIndex.set(s.sceneIndex, s);
  }

  const rawEvents: ScheduledSfxEvent[] = [];

  for (const solved of solvedScenes) {
    // 1. Transition SFX (1 frame after transition start)
    if (solved.transitionOut && solved.transitionOut.sfx !== "none") {
      const kind = solved.transitionOut.sfx;
      const audioPath = sfxPaths[kind];
      if (audioPath && existsSync(audioPath)) {
        rawEvents.push({
          kind,
          audioPath,
          timeSec: Math.max(0, solved.transitionOut.startSec + oneFrameSec),
          volume: 0.55,
          reason: "transition",
        });
      }
    }

    // 2. Peak SFX synced to masterPeakSec
    if (solved.scene.peakSfx && solved.scene.peakSfx !== "none") {
      const kind = solved.scene.peakSfx;
      const audioPath = sfxPaths[kind];
      if (audioPath && existsSync(audioPath)) {
        rawEvents.push({
          kind,
          audioPath,
          timeSec: Math.max(0, solved.masterPeakSec),
          volume: 0.65,
          reason: "peak",
        });
      }
    }
  }

  // 3. Hero overlay entrance ui_pop hits
  const uiPopPath = sfxPaths.ui_pop;
  if (uiPopPath && existsSync(uiPopPath)) {
    for (const overlay of blueprint.heroOverlays) {
      const solved = sceneByIndex.get(overlay.sceneIndex);
      if (!solved) continue;
      const triggerSec = Math.max(0, solved.timelineStartSec + overlay.startInSceneSec);
      rawEvents.push({
        kind: "ui_pop",
        audioPath: uiPopPath,
        timeSec: triggerSec,
        volume: 0.42,
        reason: "overlay_entrance",
      });
    }
  }

  // Sort chronologically, clamp within timeline, and deduplicate same-kind hits within 40ms
  rawEvents.sort((a, b) => a.timeSec - b.timeSec);
  const deduped: ScheduledSfxEvent[] = [];
  for (const evt of rawEvents) {
    if (evt.timeSec > Math.max(0, totalDurationSec - 0.02)) continue;
    const duplicate = deduped.some(
      (existing) => existing.kind === evt.kind && Math.abs(existing.timeSec - evt.timeSec) < 0.04,
    );
    if (!duplicate) {
      deduped.push({
        ...evt,
        timeSec: Number(evt.timeSec.toFixed(4)),
      });
    }
  }

  return deduped;
}

/**
 * Resolve scheduled SFX events with exact probed WAV durations and discrete asset metadata
 * so HyperFrames Studio can place each SFX hit on its own `<audio>` timeline track lane.
 */
export async function buildScheduledSfxCues(
  blueprint: EditBlueprint,
  solvedScenes: SolvedTimelineScene[],
  sfxPaths: Partial<Record<SfxKind, string>>,
  totalDurationSec: number,
): Promise<ScheduledSfxCue[]> {
  const events = scheduleSfxEvents(blueprint, solvedScenes, sfxPaths, totalDurationSec);
  if (events.length === 0) return [];

  const durationCache = new Map<string, number>();
  const cues: ScheduledSfxCue[] = [];

  for (let idx = 0; idx < events.length; idx++) {
    const evt = events[idx];
    if (!evt) continue;

    let dur = durationCache.get(evt.audioPath);
    if (dur === undefined) {
      try {
        dur = await probeMediaDurationSec(evt.audioPath);
      } catch {
        dur = SFX_SPECS[evt.kind]?.durationSec ?? 0.5;
      }
      durationCache.set(evt.audioPath, dur);
    }

    cues.push({
      id: `sfx_${String(idx + 1).padStart(3, "0")}`,
      kind: evt.kind,
      audioPath: evt.audioPath,
      relAssetName: path.basename(evt.audioPath),
      startSec: evt.timeSec,
      durationSec: Number(dur.toFixed(4)),
      volume: evt.volume,
      reason: evt.reason,
    });
  }

  return cues;
}

/**
 * Build a pre-mixed, sidechain-ducked 48kHz stereo `master_audio.wav` via FFmpeg `filter_complex`.
 * Combines gameplay clip audio, sidechain-ducked BGM, full-clarity TTS voiceovers,
 * and frame-exact SFX hits with a soft brickwall limiter (`alimiter=limit=0.89:level=false`).
 */
export async function mixMasterAudio(
  input: MixMasterAudioInput,
): Promise<MixMasterAudioResult> {
  const { blueprint, solvedScenes, voiceClips, bgmPath, sfxPaths, outputWavPath } = input;
  mkdirSync(path.dirname(outputWavPath), { recursive: true });

  const sceneByIndex = new Map<number, SolvedTimelineScene>();
  let maxSceneEnd = 0;
  for (const s of solvedScenes) {
    sceneByIndex.set(s.sceneIndex, s);
    if (s.timelineEndSec > maxSceneEnd) maxSceneEnd = s.timelineEndSec;
  }

  let maxVoiceEnd = 0;
  for (const vo of voiceClips) {
    const startBase = sceneByIndex.get(vo.sceneIndex)?.timelineStartSec ?? 0;
    const voEnd = startBase + Math.max(0, vo.offsetInSceneSec) + vo.durationSec;
    if (voEnd > maxVoiceEnd) maxVoiceEnd = voEnd;
  }

  const outroDur = Math.max(0, blueprint.outroCta?.durationSec ?? 0);
  const derivedTotal = Math.max(maxSceneEnd + outroDur, maxVoiceEnd, blueprint.targetDurationSec);
  const totalDurationSec = Math.max(1.0, input.totalDurationSec ?? derivedTotal);
  const totalDurStr = totalDurationSec.toFixed(4);

  // Probe which scenes actually have playable audio tracks
  const gameplayInputs: Array<{ scene: SolvedTimelineScene; inputIdx: number }> = [];
  const ffmpegInputArgs: string[] = [];
  let nextInputIdx = 0;

  for (const scene of solvedScenes) {
    if (scene.scene.gameplayVolume <= 0.001) continue;
    if (!existsSync(scene.clipPath)) continue;
    const hasAudio = await probeMediaHasAudio(scene.clipPath);
    if (!hasAudio) continue;

    ffmpegInputArgs.push("-i", scene.clipPath);
    gameplayInputs.push({ scene, inputIdx: nextInputIdx++ });
  }

  // Register BGM input
  let bgmInputIdx: number | null = null;
  if (bgmPath && existsSync(bgmPath) && (await probeMediaHasAudio(bgmPath))) {
    ffmpegInputArgs.push("-i", bgmPath);
    bgmInputIdx = nextInputIdx++;
  }

  // Register voiceover inputs
  const voiceInputs: Array<{
    clip: SynthesizedVoiceClip;
    placeSec: number;
    inputIdx: number;
  }> = [];
  for (const vo of voiceClips) {
    if (!existsSync(vo.audioPath)) continue;
    const startBase = sceneByIndex.get(vo.sceneIndex)?.timelineStartSec ?? 0;
    const placeSec = Math.max(0, startBase + vo.offsetInSceneSec);
    ffmpegInputArgs.push("-i", vo.audioPath);
    voiceInputs.push({ clip: vo, placeSec, inputIdx: nextInputIdx++ });
  }

  // Schedule & register unique SFX asset inputs (reused via asplit when triggered multiple times)
  const scheduledSfx = scheduleSfxEvents(blueprint, solvedScenes, sfxPaths, totalDurationSec);
  const sfxByPath = new Map<string, { inputIdx: number; events: ScheduledSfxEvent[] }>();
  for (const evt of scheduledSfx) {
    const existing = sfxByPath.get(evt.audioPath);
    if (existing) {
      existing.events.push(evt);
    } else {
      ffmpegInputArgs.push("-i", evt.audioPath);
      sfxByPath.set(evt.audioPath, { inputIdx: nextInputIdx++, events: [evt] });
    }
  }

  // Edge case: zero audio streams -> generate clean 48kHz stereo silence WAV
  if (nextInputIdx === 0) {
    const silenceFilter = `anullsrc=r=48000:cl=stereo,atrim=0:${totalDurStr}[master_out]`;
    await runFfmpeg(
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=stereo",
        "-t",
        totalDurStr,
        "-ar",
        "48000",
        "-ac",
        "2",
        "-t",
        totalDurStr,
        "-c:a",
        "pcm_s16le",
        outputWavPath,
      ],
      60_000,
    );
    const probedDur = await probeMediaDurationSec(outputWavPath);
    return {
      masterAudioPath: outputWavPath,
      durationSec: probedDur,
      scheduledSfx: [],
      includedGameplayScenes: 0,
      includedVoiceClips: 0,
      hasBgm: false,
      filterGraph: silenceFilter,
    };
  }

  const filterLines: string[] = [];
  const hasVoice = voiceInputs.length > 0;
  const hasGameplay = gameplayInputs.length > 0;
  const hasBgm = bgmInputIdx !== null;
  const hasSfx = scheduledSfx.length > 0;

  // 1. Voiceover bus (+ sidechain split copies if BGM or gameplay also exist)
  let voMixLabel: string | null = null;
  let voScBgmLabel: string | null = null;
  let voScGpLabel: string | null = null;

  if (hasVoice) {
    const voLabels: string[] = [];
    for (let i = 0; i < voiceInputs.length; i++) {
      const entry = voiceInputs[i];
      if (!entry) continue;
      const delayMs = Math.max(0, Math.round(entry.placeSec * 1000));
      const label = `vo_seg_${i}`;
      filterLines.push(
        `[${entry.inputIdx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,highpass=f=70,adelay=${delayMs}|${delayMs}[${label}]`,
      );
      voLabels.push(`[${label}]`);
    }

    const voCombine =
      voLabels.length === 1
        ? `${voLabels[0]}apad=whole_dur=${totalDurStr},atrim=0:${totalDurStr}[vo_bus]`
        : `${voLabels.join("")}amix=inputs=${voLabels.length}:duration=longest:normalize=0,apad=whole_dur=${totalDurStr},atrim=0:${totalDurStr}[vo_bus]`;
    filterLines.push(voCombine);

    const splitTargets: string[] = ["[vo_mix]"];
    voMixLabel = "[vo_mix]";
    if (hasBgm) {
      splitTargets.push("[vo_sc_bgm]");
      voScBgmLabel = "[vo_sc_bgm]";
    }
    if (hasGameplay) {
      splitTargets.push("[vo_sc_gp]");
      voScGpLabel = "[vo_sc_gp]";
    }

    if (splitTargets.length === 1) {
      filterLines.push(`[vo_bus]anull[vo_mix]`);
    } else {
      filterLines.push(`[vo_bus]asplit=${splitTargets.length}${splitTargets.join("")}`);
    }
  }

  // 2. Gameplay audio bus (trimmed, atempo-adjusted, 80ms de-click fades, gently ducked under VO)
  let gpBusLabel: string | null = null;
  if (hasGameplay) {
    const gpLabels: string[] = [];
    for (let i = 0; i < gameplayInputs.length; i++) {
      const entry = gameplayInputs[i];
      if (!entry) continue;
      const { scene, inputIdx } = entry;
      const rate = Math.max(0.5, Math.min(2.5, scene.scene.playbackRate || 1.0));
      const elemDur = Math.max(0.05, scene.elementDurationSec);
      const sourceStart = Math.max(0, scene.mediaStartSec);
      const sourceDur = Math.max(0.05, elemDur * rate);
      const vol = Math.max(0, Math.min(2.0, scene.scene.gameplayVolume));
      const fadeDur = Math.min(0.08, elemDur * 0.25);
      const fadeOutStart = Math.max(0, elemDur - fadeDur);
      const delayMs = Math.max(0, Math.round(Math.max(0, scene.timelineStartSec) * 1000));

      const chain: string[] = [
        `atrim=start=${sourceStart.toFixed(4)}:duration=${sourceDur.toFixed(4)}`,
        `asetpts=PTS-STARTPTS`,
        ...buildAtempoFilterChain(rate),
        `atrim=0:${elemDur.toFixed(4)}`,
        `asetpts=PTS-STARTPTS`,
        `aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo`,
        `volume=${vol.toFixed(4)}`,
        `afade=t=in:st=0:d=${fadeDur.toFixed(4)}`,
        `afade=t=out:st=${fadeOutStart.toFixed(4)}:d=${fadeDur.toFixed(4)}`,
        `adelay=${delayMs}|${delayMs}`,
      ];

      const label = `gp_seg_${i}`;
      filterLines.push(`[${inputIdx}:a]${chain.join(",")}[${label}]`);
      gpLabels.push(`[${label}]`);
    }

    const gpSum =
      gpLabels.length === 1
        ? `${gpLabels[0]}apad=whole_dur=${totalDurStr},atrim=0:${totalDurStr}[gp_raw]`
        : `${gpLabels.join("")}amix=inputs=${gpLabels.length}:duration=longest:normalize=0,apad=whole_dur=${totalDurStr},atrim=0:${totalDurStr}[gp_raw]`;
    filterLines.push(gpSum);

    if (voScGpLabel) {
      filterLines.push(
        `[gp_raw]${voScGpLabel}sidechaincompress=threshold=0.025:ratio=4:attack=25:release=260:makeup=1:knee=3[gp_bus]`,
      );
    } else {
      filterLines.push(`[gp_raw]anull[gp_bus]`);
    }
    gpBusLabel = "[gp_bus]";
  }

  // 3. BGM bus (scaled by bgmBaseVolume, sidechain-ducked under voiceover)
  let bgmBusLabel: string | null = null;
  if (hasBgm && bgmInputIdx !== null) {
    const defaultVol = hasVoice ? 0.16 : 0.26;
    const rawBaseVol =
      Number.isFinite(blueprint.bgmBaseVolume) && blueprint.bgmBaseVolume > 0
        ? blueprint.bgmBaseVolume
        : defaultVol;
    const effectiveBgmVol = Math.max(0.02, Math.min(1.0, rawBaseVol));

    filterLines.push(
      `[${bgmInputIdx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${totalDurStr},atrim=0:${totalDurStr},volume=${effectiveBgmVol.toFixed(4)}[bgm_pre]`,
    );

    if (voScBgmLabel) {
      filterLines.push(
        `[bgm_pre]${voScBgmLabel}sidechaincompress=threshold=0.02:ratio=6:attack=20:release=320:makeup=1:knee=3[bgm_bus]`,
      );
    } else {
      filterLines.push(`[bgm_pre]anull[bgm_bus]`);
    }
    bgmBusLabel = "[bgm_bus]";
  }

  // 4. SFX bus (frame-exact transition, peak, and overlay entrance hits)
  let sfxBusLabel: string | null = null;
  if (hasSfx) {
    const sfxHitLabels: string[] = [];
    let sfxGroupCounter = 0;

    for (const group of sfxByPath.values()) {
      const groupId = sfxGroupCounter++;
      const count = group.events.length;
      const srcLabels: string[] = [];

      if (count === 1) {
        const srcLbl = `sfx_src_${groupId}_0`;
        filterLines.push(
          `[${group.inputIdx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[${srcLbl}]`,
        );
        srcLabels.push(`[${srcLbl}]`);
      } else {
        for (let c = 0; c < count; c++) {
          srcLabels.push(`[sfx_src_${groupId}_${c}]`);
        }
        filterLines.push(
          `[${group.inputIdx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asplit=${count}${srcLabels.join("")}`,
        );
      }

      for (let c = 0; c < count; c++) {
        const evt = group.events[c];
        const srcLbl = srcLabels[c];
        if (!evt || !srcLbl) continue;
        const delayMs = Math.max(0, Math.round(evt.timeSec * 1000));
        const hitLbl = `sfx_hit_${groupId}_${c}`;
        filterLines.push(
          `${srcLbl}volume=${evt.volume.toFixed(4)},adelay=${delayMs}|${delayMs}[${hitLbl}]`,
        );
        sfxHitLabels.push(`[${hitLbl}]`);
      }
    }

    if (sfxHitLabels.length === 1) {
      filterLines.push(
        `${sfxHitLabels[0]}apad=whole_dur=${totalDurStr},atrim=0:${totalDurStr}[sfx_bus]`,
      );
    } else {
      filterLines.push(
        `${sfxHitLabels.join("")}amix=inputs=${sfxHitLabels.length}:duration=longest:normalize=0,apad=whole_dur=${totalDurStr},atrim=0:${totalDurStr}[sfx_bus]`,
      );
    }
    sfxBusLabel = "[sfx_bus]";
  }

  // 5. Final master bus + brickwall soft limiter (preventing clipping, auto-level disabled)
  const masterInputs = [gpBusLabel, bgmBusLabel, voMixLabel, sfxBusLabel].filter(
    (x): x is string => x !== null,
  );

  if (masterInputs.length === 1) {
    filterLines.push(
      `${masterInputs[0]}apad,atrim=0:${totalDurStr},asetpts=PTS-STARTPTS,alimiter=limit=0.89:attack=5:release=50:level=false[master_out]`,
    );
  } else {
    filterLines.push(
      `${masterInputs.join("")}amix=inputs=${masterInputs.length}:duration=longest:normalize=0,apad,atrim=0:${totalDurStr},asetpts=PTS-STARTPTS,alimiter=limit=0.89:attack=5:release=50:level=false[master_out]`,
    );
  }

  const filterGraph = filterLines.join(";");
  const useFileArg = filterGraph.length > 16_000;
  const filterScriptPath = `${outputWavPath}.filtergraph.txt`;
  if (useFileArg) {
    writeFileSync(filterScriptPath, filterGraph, "utf8");
  }

  try {
    await runFfmpeg(
      [
        "-y",
        ...ffmpegInputArgs,
        useFileArg ? "-/filter_complex" : "-filter_complex",
        useFileArg ? filterScriptPath : filterGraph,
        "-map",
        "[master_out]",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-t",
        totalDurStr,
        "-c:a",
        "pcm_s16le",
        outputWavPath,
      ],
      180_000,
    );
  } finally {
    if (useFileArg) {
      try {
        unlinkSync(filterScriptPath);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  const finalDurationSec = await probeMediaDurationSec(outputWavPath);
  return {
    masterAudioPath: outputWavPath,
    durationSec: finalDurationSec,
    scheduledSfx,
    includedGameplayScenes: gameplayInputs.length,
    includedVoiceClips: voiceInputs.length,
    hasBgm,
    filterGraph,
  };
}
