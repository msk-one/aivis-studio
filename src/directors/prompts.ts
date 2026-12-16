import {
  HYPERFRAMES_SHADERS,
  type CatalogClip,
  type ClipMediaPrep,
  type DirectorModelId,
  type DirectorPlanInput,
  type EditBlueprint,
} from "../types/core.js";
import type {
  DiagnoseAndPatchInput,
  EvaluateSnapshotsDirectorInput,
  GeneratePublishCopyInput,
} from "./types.js";

export function buildDirectorSystemPrompt(modelId: DirectorModelId): string {
  return [
    `You are the Lead Editorial Video Director & Motion Graphics Creative Director for AIVIS Studio (model: ${modelId}).`,
    `Your mission is to architect a cohesive, high-craft, broadcast-grade highlight composition for open-source HyperFrames rendering in BOTH 9:16 vertical (1080x1920) and 16:9 landscape (1920x1080).`,
    "",
    "NON-NEGOTIABLE HYPERFRAMES AESTHETIC & EDITORIAL CRAFT RULES:",
    "1. FRAME 0 IS NEVER BLACK: Scene 0 MUST open immediately on clear motion and visual focus at t = 0.0s (no fade-from-black, no dark title card). Open on the strongest visual beat first.",
    "2. BOLD CONCISE HEADLINES (<= 6 WORDS): Every hero overlay headline must be crisp, scannable in < 1.2s, and 6 words or fewer. Use eyebrow/subtext sparingly so gameplay remains the subject.",
    "3. SAFE-ZONE DISCIPLINE: Respect TikTok/Reels/Shorts UI overlays (top 14% status bar, bottom 22% caption/CTA bar, right 16% engagement rail in 9:16). Place hero overlays in top_safe, center_safe, or lower_third_safe without colliding with captions.",
    "4. PER-SCENE ADAPTIVE 9:16 FRAMING (use Stage 1 focal_region_9x16 data):",
    '   - Choose "facecam_split" ONLY when focal_region_9x16.has_facecam is true and facecam_box_norm is present.',
    '   - Choose "cinema_hud_card" when wide HUD/building UI or recommended_crop_width_norm >= 0.55 requires preserving full horizontal gameplay width inside a styled blurred-backdrop card.',
    '   - Choose "focal_crop" for immersive full-bleed vertical crops centered on (focalCenterXNorm, focalCenterYNorm).',
    "5. EDITORIAL PACING:",
    "   - Target 3.0s to 7.0s per scene beat, landing total runtime near targetDurationSec (typically 28-45s).",
    "   - Trigger a visual state change every 3-5 seconds (punch-in zoom 1.06-1.18 at peakOffsetInSceneSec, shader transition, overlay beat, or speed ramp).",
    "   - NEVER exceed actual clip duration: trimStartSec + (durationSec * playbackRate) MUST be <= clip_duration_sec.",
    "   - Set transitionOut.shader = 'none' and transitionOut.durationSec = 0 on the FINAL scene.",
    "6. SCENARIO-ADAPTIVE AUDIO & GRAPHICS:",
    "   - When the scenario prompt requests narration/voiceover (or when clips are mostly silent gameplay/builds that benefit from editorial commentary), set useVoiceover = true and write concise 6-11 word lines (at most 1 segment per scene) so spoken audio lands cleanly inside each scene without colliding across cuts or spilling over the outro card. Otherwise set useVoiceover = false when original vocal reactions should carry the edit.",
    "   - Set useBgm = true with a grounded genre/energy bgmPrompt & bgmTargetBpm matching the visual tone (keep bgmBaseVolume balanced, e.g. 0.16-0.28).",
    "   - Set useGraphicOverlays = true when custom badges/icons elevate storytelling without clutter. Prefer clean native eyebrow/headline/subtext overlays and omit customHtmlFragment/customCss unless genuinely needed.",
    `7. VALID SHADER TRANSITIONS ONLY: Use ONLY names from [${HYPERFRAMES_SHADERS.join(", ")}].`,
    "8. OUTPUT CONTRACT: Return ONLY a single valid JSON object matching the requested schema (no prose outside JSON).",
  ].join("\n");
}

function summarizeClipForPrompt(
  clip: CatalogClip,
  prep: ClipMediaPrep | undefined,
): Record<string, unknown> {
  return {
    clip_id: clip.clip_id,
    rank: clip.rank,
    game: clip.detected_game_title,
    creator_subfolder: clip.source_subfolder,
    clip_duration_sec: clip.clip_duration_sec,
    probed_duration_sec: prep?.durationSec ?? clip.clip_duration_sec,
    resolution: prep ? `${prep.width}x${prep.height}@${prep.fps}fps` : "unknown",
    has_audio: prep?.hasAudio ?? clip.audio_tracks.length > 0,
    audio_rms_summary: prep?.rmsEnvelopeSummary ?? "unavailable",
    in_clip_action_start_sec: clip.in_clip_action_start_sec,
    in_clip_peak_sec: clip.in_clip_peak_sec,
    in_clip_action_end_sec: clip.in_clip_action_end_sec,
    headline: clip.headline,
    visual_description: clip.visual_description,
    scenario_fit_rationale: clip.scenario_fit_rationale,
    editorial_hook_tags: clip.editorial_hook_tags,
    pacing_curve: clip.pacing_curve,
    notable_sound_cues: clip.notable_sound_cues,
    transcript: clip.transcript.slice(0, 8),
    continuity_tags: clip.continuity_tags,
    focal_region_9x16: clip.focal_region_9x16,
    scores: clip.scores,
  };
}

export function buildPlanEditPrompt(input: DirectorPlanInput, modelId: DirectorModelId): string {
  const prepById = new Map(input.clipPreps.map((p) => [p.clipId, p]));
  const selectedClips = [...input.manifest.clips]
    .sort((a, b) => a.rank - b.rank)
    .slice(0, Math.max(1, input.maxClips));

  const catalogPayload = selectedClips.map((c) => summarizeClipForPrompt(c, prepById.get(c.clip_id)));

  return [
    `SCENARIO PROMPT: ${input.scenarioPrompt}`,
    `TARGET RUNTIME: ~${input.targetDurationSec}s at ${input.fps} FPS`,
    `DIRECTOR MODEL ID: ${modelId}`,
    `AVAILABLE CLIPS (${catalogPayload.length} ranked Stage 1 candidates):`,
    JSON.stringify(catalogPayload, null, 2),
    "",
    "VISUAL MEDIA ATTACHED:",
    "Each attached 5-frame horizontal filmstrip shows [start, action_start, mid, peak, action_end] left-to-right for its labeled clip_id (plus uploaded clip videos where provided).",
    "",
    "TASK:",
    "Design the complete EditBlueprint JSON (`schemaVersion: \"1.0.0\"`).",
    "- Select the strongest 4-8 clips (or all available if fewer) and sequence them into an escalating hook -> momentum -> climax -> payoff arc.",
    "- Include rich `briefMarkdown`, `storyboardMarkdown`, and `scriptMarkdown` summarizing the editorial plan.",
    "- Ensure every `clipId` exists in the catalog above and every `trimStartSec + durationSec * playbackRate <= probed_duration_sec`.",
    "- Ensure Scene 0 starts immediately with high visual impact at Frame 0 (no black frames).",
    "- Keep every `heroOverlays[].headline` concise (<= 6 words).",
    "- If `useVoiceover` is true, keep each `voiceoverSegments[].text` concise (6-11 words, <= 1 segment per scene) so spoken lines fit comfortably inside their scene without overlapping adjacent scenes or the outro card.",
    "- Use exact EditBlueprint JSON field names matching this compact contract:",
    "{",
    '  "schemaVersion": "1.0.0", "title": string, "hookOneLiner": string, "narrativeGoal": string,',
    `  "directorModel": "${modelId}", "fps": ${input.fps}, "targetDurationSec": number,`,
    '  "theme": { "groundHex": "#RRGGBB", "surfaceHex": "#RRGGBB", "inkHex": "#RRGGBB", "accentHex": "#RRGGBB", "accentBrightHex": "#RRGGBB", "displayFont": "Anton"|"Space Grotesk"|"Inter", "bodyFont": "Inter"|"Space Grotesk", "captionStyle": "pill_karaoke"|"kinetic_slam"|"clean_highlight", "vignetteOpacity": 0..0.85, "grainOpacity": 0..0.35 },',
    '  "useVoiceover": boolean, "voiceName": string, "useBgm": boolean, "bgmPrompt": string, "bgmTargetBpm": 60..200, "bgmBaseVolume": 0..1, "useGraphicOverlays": boolean,',
    '  "scenes": [{ "sceneId": string, "clipId": string, "trimStartSec": number, "durationSec": number, "playbackRate": 0.5..2.5, "peakOffsetInSceneSec": number, "beatLabel": string, "verticalMode": "focal_crop"|"facecam_split"|"cinema_hud_card", "focalCenterXNorm": 0..1, "focalCenterYNorm": 0..1, "peakPunchZoom": 1.0..1.3, "gameplayVolume": 0..1.5, "transitionOut": { "shader": string, "durationSec": number, "sfx": "whoosh_fast"|"whoosh_heavy"|"impact_sub_drop"|"riser_tension"|"glitch_burst"|"ui_pop"|"none" }, "peakSfx": "whoosh_fast"|"whoosh_heavy"|"impact_sub_drop"|"riser_tension"|"glitch_burst"|"ui_pop"|"none" }],',
    '  "voiceoverSegments": [{ "id": string, "sceneIndex": integer, "offsetInSceneSec": number, "text": string, "stylePrompt": string, "voiceName": string }],',
    '  "heroOverlays": [{ "id": string, "sceneIndex": integer, "startInSceneSec": number, "durationSec": number, "position": "top_safe"|"center_safe"|"lower_third_safe", "eyebrow"?: string, "headline": string, "subtext"?: string, "entranceAnimation": "slam"|"slide_up"|"scale_pop"|"glitch_in" }],',
    '  "graphicBadges": [{ "id": string, "sceneIndex": integer, "prompt": string, "aspectRatio": "1:1"|"4:3"|"16:9", "placement": "top_left_safe"|"top_right_safe"|"above_caption" }],',
    '  "outroCta": { "headline": string, "subtext": string, "durationSec": 2.5..6.0 },',
    '  "briefMarkdown": string, "storyboardMarkdown": string, "scriptMarkdown": string',
    "}",
    "- Return ONLY valid JSON matching the EditBlueprint schema.",
  ].join("\n");
}

export function buildDiagnoseAndPatchPrompt(input: DiagnoseAndPatchInput): string {
  const currentSummary = {
    title: input.blueprint.title,
    theme: input.blueprint.theme,
    scenes: input.blueprint.scenes.map((s) => ({
      sceneId: s.sceneId,
      clipId: s.clipId,
      durationSec: s.durationSec,
      verticalMode: s.verticalMode,
      focalCenterXNorm: s.focalCenterXNorm,
      focalCenterYNorm: s.focalCenterYNorm,
      peakPunchZoom: s.peakPunchZoom,
      transitionShader: s.transitionOut.shader,
    })),
    heroOverlays: input.blueprint.heroOverlays.map((o) => ({
      id: o.id,
      sceneIndex: o.sceneIndex,
      startInSceneSec: o.startInSceneSec,
      durationSec: o.durationSec,
      position: o.position,
      headline: o.headline,
      subtext: o.subtext,
    })),
  };

  return [
    `QUALITY REPAIR ITERATION #${input.iteration} FOR FORMAT: ${input.format}`,
    "",
    "CURRENT BLUEPRINT SUMMARY:",
    JSON.stringify(currentSummary, null, 2),
    "",
    "HYPERFRAMES LINT RESULT:",
    JSON.stringify(
      {
        passed: input.lintResult.passed,
        errorCount: input.lintResult.errorCount,
        warningCount: input.lintResult.warningCount,
        findings: input.lintResult.findings.slice(0, 20),
      },
      null,
      2,
    ),
    "",
    "HYPERFRAMES CHECK RESULT:",
    JSON.stringify(
      {
        passed: input.checkResult.passed,
        errorCount: input.checkResult.errorCount,
        warningCount: input.checkResult.warningCount,
        findings: input.checkResult.findings.slice(0, 20),
      },
      null,
      2,
    ),
    "",
    "VISUAL CRITIC EVALUATION:",
    JSON.stringify(
      {
        passed: input.criticEval.passed,
        scores: input.criticEval.scores,
        failingCriteria: input.criticEval.failingCriteria,
        notes: input.criticEval.notes,
      },
      null,
      2,
    ),
    "",
    "TASK:",
    "Inspect the attached rendered snapshot frame(s)/contact sheet alongside the lint, check, and critic findings above.",
    "Produce a targeted `BlueprintPatch` JSON fixing every failing criterion (safe-zone collisions, contrast/scrim opacity, caption scale/offset, focal framing, overly long headlines, or problematic transitions).",
    "Reference ONLY existing `sceneId` and `heroOverlays[].id` values.",
    "Return ONLY valid JSON matching the BlueprintPatch schema.",
  ].join("\n");
}

export function buildPublishCopyPrompt(input: GeneratePublishCopyInput): string {
  const sceneTimeline = buildSceneChapterPreview(input.blueprint);
  const games = Array.from(
    new Set(input.manifest.clips.map((c) => c.detected_game_title).filter(Boolean)),
  );
  const creators = Array.from(
    new Set(input.manifest.clips.map((c) => c.source_subfolder).filter(Boolean)),
  );

  return [
    "GENERATE PLATFORM-READY PUBLISH COPY (YouTube 16:9, YouTube Shorts / Reels 9:16, TikTok).",
    "",
    `EDIT TITLE: ${input.blueprint.title}`,
    `HOOK ONE-LINER: ${input.blueprint.hookOneLiner}`,
    `NARRATIVE GOAL: ${input.blueprint.narrativeGoal}`,
    `GAMES FEATURED: ${games.join(", ") || "Gaming Highlights"}`,
    `CREATORS FEATURED: ${creators.join(", ") || "Various"}`,
    `SCENES & APPROX TIMESTAMPS:`,
    JSON.stringify(sceneTimeline, null, 2),
    "",
    "RULES:",
    "- `youtubeTitle`: <= 85 chars, clear editorial hook without misleading clickbait.",
    "- `shortsTitle`: <= 70 chars, concise vertical title.",
    "- `tiktokCaption`: <= 220 chars, conversational hook + prompt to comment.",
    "- `thumbnailHeadline`: 2-4 crisp uppercase words (<= 32 chars).",
    "- `hashtags`: 5-10 relevant #hashtags (no spaces).",
    "- `chapters`: ascending `timestampSec` starting at 0 with clean chapter labels matching the scenes.",
    "- Return ONLY valid JSON matching the PublishCopy schema.",
  ].join("\n");
}

export function buildCriticEvaluationPrompt(input: EvaluateSnapshotsDirectorInput): string {
  const { format, project, blueprint, snapshot } = input;
  const formatGuidance =
    format === "9x16"
      ? "vertical 9:16 short-form video (Shorts/TikTok/Reels: top 140px status bar, bottom 340px caption/CTA area, right 140px engagement rail must stay clear of critical text)"
      : "landscape 16:9 widescreen video (YouTube: 5% title-safe perimeter, bottom 12% lower-third area kept unobstructed by player scrubber)";

  const sceneSummary = project.solvedScenes
    .map(
      (s) =>
        `- Scene ${s.sceneIndex + 1} (${s.scene.sceneId}): "${s.scene.beatLabel}" [${s.timelineStartSec.toFixed(2)}s-${s.timelineEndSec.toFixed(2)}s], peak=${s.masterPeakSec.toFixed(2)}s, mode=${s.scene.verticalMode}, transition=${s.scene.transitionOut.shader}`,
    )
    .join("\n");

  return [
    "AIVIS STUDIO VISUAL CRITIC EVALUATION",
    `FORMAT: ${format} (${project.width}x${project.height} @ ${project.fps}fps, duration=${project.totalDurationSec.toFixed(2)}s)`,
    `SAFE-ZONE SPEC: ${formatGuidance}`,
    `TITLE: ${blueprint.title}`,
    `HOOK: ${blueprint.hookOneLiner}`,
    `THEME: captionStyle=${blueprint.theme.captionStyle} | displayFont=${blueprint.theme.displayFont} | accent=${blueprint.theme.accentHex}`,
    `SAMPLED TIMESTAMPS (sec): ${snapshot.timestampsSec.map((t) => t.toFixed(2)).join(", ")}`,
    `SCENES:\n${sceneSummary}`,
    "",
    "ATTACHED IMAGES:",
    "The attached PNG images show the contact sheet followed by sampled chronological frames from the rendered composition.",
    "",
    "SCORING RUBRIC (score each criterion from 0 to 100; 0=broken, 25=weak, 50=passable, 75=strong floor, 100=studio-grade):",
    "1. `hookVisualImpact` (weight 0.20): Opening frame energy, immediate focal subject clarity, non-black frame 0, and opening title hierarchy.",
    "2. `typographyLegibilityAndContrast` (weight 0.20): Contrast scrims, readable font sizing at target viewport, clean wrapping, and active-word caption clarity.",
    "3. `safeZoneCompliance` (weight 0.18): Captions, headlines, badges, and outro CTA stay comfortably within platform safe margins with zero rail/edge collisions.",
    "4. `focalFramingAccuracy` (weight 0.16): Main gameplay subject, action climax, and facecam/HUD layout are accurately framed without distortion or awkward cropping.",
    "5. `visualAestheticCohesion` (weight 0.13): Unified palette, typography, motion-graphics polish, transition styling, and outro end-card consistency.",
    "6. `artifactAndClippingFree` (weight 0.13): Zero black/blank frames, broken images, z-index collisions, WebGL shader artifacts, or clipped containers.",
    "",
    "Also provide:",
    "- `meanConfidence`: calibrated confidence in [0, 1].",
    "- `notes`: 2-6 concise, specific inspection observations citing timestamps or elements (especially any defect scoring below 75).",
    "",
    "Return ONLY a single valid JSON object matching the critic evaluation schema.",
  ].join("\n");
}

function buildSceneChapterPreview(
  blueprint: EditBlueprint,
): Array<{ sceneId: string; approxStartSec: number; beatLabel: string }> {
  let cursor = 0;
  return blueprint.scenes.map((scene) => {
    const entry = {
      sceneId: scene.sceneId,
      approxStartSec: Math.round(cursor * 10) / 10,
      beatLabel: scene.beatLabel,
    };
    const overlap =
      scene.transitionOut.shader !== "none" ? scene.transitionOut.durationSec : 0;
    cursor += Math.max(0.5, scene.durationSec - overlap);
    return entry;
  });
}
