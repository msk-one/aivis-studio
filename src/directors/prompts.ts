import { selectVarietyBalancedClips } from "../aivis/variety.js";
import {
  HYPERFRAMES_SHADERS,
  type BrandStyleKit,
  type CatalogClip,
  type ClipMediaPrep,
  type DirectorModelId,
  type DirectorPlanInput,
  type EditBlueprint,
  type TopicViralPlaybook,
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
    "2. SPARSE, ULTRA-CONCISE HUD CALLOUTS & TOP-RIGHT FEATURE CHIPS:",
    "   - Less is more: emit at most 2–3 heroOverlays across a short cut (<= 30s), or at most 1 overlay every 2–3 scenes. NEVER put a callout box on every cut — let the footage and captions breathe.",
    "   - Keep copy punchy and scannable in < 1.0s: `headline` MUST be 2–4 words max (<= 28 chars); `eyebrow` optional 1–2 uppercase tag words (<= 18 chars); OMIT `subtext` by default (only include `subtext` for a concrete metric/stat not spoken in voiceover, <= 5 words / <= 36 chars — NEVER write full descriptive sentences).",
    '   - For feature, build, or mechanic callouts, emit `kind: "feature_box"` with `position: "top_right"` so the compact HUD chip sits cleanly in the top-right corner clear of left-side game UI and lower-third captions.',
    '   - Use `kind: "hook_title"` (top_safe/top_center/center_safe) for opening hooks, `kind: "stat_callout"` for numeric/score pops, and `kind: "lower_third"` for creator/context tags.',
    "   - Keep `outroCta.headline` <= 4 words and `outroCta.subtext` <= 6 words.",
    "3. SAFE-ZONE DISCIPLINE: Respect TikTok/Reels/Shorts UI overlays (top 14% status bar, bottom 22% caption/CTA bar, right 16% engagement rail in 9:16). Place hero overlays in `top_right`, `top_left`, `top_center`, `lower_left`, `top_safe`, `center_safe`, or `lower_third_safe` without colliding with captions or HUDs.",
    "4. PER-SCENE ADAPTIVE 9:16 FRAMING (use Stage 1 focal_region_9x16 data):",
    '   - Choose "facecam_split" ONLY when focal_region_9x16.has_facecam is true and facecam_box_norm is present.',
    '   - Choose "cinema_hud_card" when wide HUD/building UI or recommended_crop_width_norm >= 0.55 requires preserving full horizontal gameplay width inside a styled blurred-backdrop card.',
    '   - Choose "focal_crop" for immersive full-bleed vertical crops centered on (focalCenterXNorm, focalCenterYNorm).',
    "5. VFX, SPEED-RAMPING & MOTION DESIGN STEERING:",
    "   - Apply deliberate, dynamic speed-ramping: use `playbackRate` of `1.35`–`2.0` on setup/building/traversal sweeps to accelerate momentum, and `0.75`–`0.9` on dramatic impact/ignition/climax reveals.",
    "   - Use varied, physics-matched WebGL `transitionOut.shader` choices on >= 60% of scene cuts (NEVER strip all transitions to `none`!). Match shader physics to on-screen energy (e.g., `whip-pan` for camera swings, `cinematic-zoom` for reveals, `ridged-burn` or `thermal-distortion` for fire/explosions, `chromatic-split`/`glitch` for high-energy flicks, `cross-warp-morph`/`light-leak` for atmospheric shifts).",
    "   - Layer beat-synced `peakPunchZoom` (`1.06`–`1.14`) with purposeful `peakSfx` (e.g. `impact_sub_drop`, `ui_pop`, `glitch_burst`) and `transitionOut.sfx` (`whoosh_fast`, `whoosh_heavy`, `riser_tension`).",
    "   - Target 3.0s to 7.0s per scene beat, landing total runtime near targetDurationSec (typically 28-45s), with a visual state change every 3-5 seconds.",
    "   - NEVER exceed actual clip duration: trimStartSec + (durationSec * playbackRate) MUST be <= clip_duration_sec.",
    "   - Set transitionOut.shader = 'none' and transitionOut.durationSec = 0 on the FINAL scene.",
    "6. VARIETY MANDATE:",
    "   - Draw from multiple creators/subfolders (`source_subfolder`), distinct source VODs, and varied gameplay mechanics/settings so the montage feels rich and escalating.",
    "   - Do NOT reuse the same `clipId` across multiple scenes whenever >= 4 distinct candidate clips exist in the catalog.",
    "7. SCENARIO-ADAPTIVE AUDIO & GRAPHICS:",
    "   - When the scenario prompt requests narration/voiceover (or when clips are mostly silent gameplay/builds that benefit from editorial commentary), set useVoiceover = true and write concise 6-11 word lines (at most 1 segment per scene) so spoken audio lands cleanly inside each scene without colliding across cuts or spilling over the outro card. Otherwise set useVoiceover = false when original vocal reactions should carry the edit.",
    "   - Set useBgm = true with a grounded genre/energy bgmPrompt & bgmTargetBpm matching the visual tone (keep bgmBaseVolume balanced, e.g. 0.16-0.28).",
    "   - Set useGraphicOverlays = true when custom badges/icons elevate storytelling without clutter. Prefer clean native eyebrow/headline/subtext overlays and omit customHtmlFragment/customCss unless genuinely needed.",
    `8. VALID SHADER TRANSITIONS ONLY: Use ONLY names from [${HYPERFRAMES_SHADERS.join(", ")}].`,
    "9. OUTPUT CONTRACT: Return ONLY a single valid JSON object matching the requested schema (no prose outside JSON).",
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
    source_file_id: clip.source_file_id,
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

function formatBrandKitPromptSection(brandKit: BrandStyleKit): string {
  const t = brandKit.themeOverrides;
  const lockedColors = [
    t.groundHex ? `groundHex=${t.groundHex}` : null,
    t.surfaceHex ? `surfaceHex=${t.surfaceHex}` : null,
    t.inkHex ? `inkHex=${t.inkHex}` : null,
    t.accentHex ? `accentHex=${t.accentHex}` : null,
    t.accentBrightHex ? `accentBrightHex=${t.accentBrightHex}` : null,
    t.borderHex ? `borderHex=${t.borderHex}` : null,
  ].filter(Boolean);

  const lockedFonts = [
    t.displayFont ? `displayFont=${t.displayFont}` : null,
    t.bodyFont ? `bodyFont=${t.bodyFont}` : null,
    ...brandKit.fonts.map((f) => `${f.family} (${f.weight} ${f.style})`),
  ].filter(Boolean);

  return [
    "",
    `BRAND STYLE KIT LOCKED: ${brandKit.brandName}`,
    ...(lockedColors.length > 0 ? [`- Locked Palette: ${lockedColors.join(", ")}`] : []),
    ...(lockedFonts.length > 0 ? [`- Locked Typography: ${lockedFonts.join(", ")}`] : []),
    ...(brandKit.watermarkTag ? [`- Watermark Tag: ${brandKit.watermarkTag}`] : []),
    "- Honor these exact palette hexes, font choices, and visual hierarchy in `theme` and `heroOverlays`.",
    ...(brandKit.editorialGuidelines.trim()
      ? ["- Brand Editorial Guidelines:", brandKit.editorialGuidelines.trim()]
      : []),
  ].join("\n");
}

function formatViralPlaybookPromptSection(playbook: TopicViralPlaybook): string {
  const topVideos = playbook.benchmarkVideos.slice(0, 6).map((v) => ({
    title: v.title,
    channel: v.channel,
    views: v.viewCount,
    isShort: v.isShort,
    whyItClicked: v.whyItClicked,
  }));

  const dd = playbook.directorDirectives;
  const pg = playbook.platformGuidelines;

  return [
    "",
    `VIRAL TOPIC PLAYBOOK ("${playbook.topic}" | >=${playbook.minViews.toLocaleString("en-US")} views benchmark):`,
    `- Recommended Target Duration: ~${dd.recommendedTargetDurationSec}s | Ideal Scene Range: ${dd.idealSceneDurationRangeSec[0]}s-${dd.idealSceneDurationRangeSec[1]}s`,
    `- Min Distinct Clips Ratio: ${Math.round(dd.minDistinctClipsRatio * 100)}% | Min Shader Transition Ratio: ${Math.round(dd.shaderTransitionRatio * 100)}%`,
    `- Opening Hook Rule: ${dd.openingHookRule}`,
    `- Feature Box Rule: ${dd.featureBoxRule}`,
    ...(pg.youtube16x9.length > 0
      ? [`- YouTube 16:9 Guidelines: ${pg.youtube16x9.join(" | ")}`]
      : []),
    ...(pg.shorts9x16.length > 0
      ? [`- Shorts / TikTok 9:16 Guidelines: ${pg.shorts9x16.join(" | ")}`]
      : []),
    ...(pg.reddit.length > 0
      ? [`- Reddit Community Guidelines: ${pg.reddit.join(" | ")}`]
      : []),
    ...(topVideos.length > 0
      ? [`- Top Benchmark References:\n${JSON.stringify(topVideos, null, 2)}`]
      : []),
    ...(playbook.referenceGrammar && playbook.referenceGrammar.length > 0
      ? [
          `- Measured Reference Video Grammar:\n${JSON.stringify(
            playbook.referenceGrammar.map((g) => ({
              video: g.videoPath,
              cutsPerMinute: g.cutsPerMinute,
              medianShotDurationSec: g.medianShotDurationSec,
              first3sEventCount: g.first3sEventCount,
              notes: g.notes.slice(0, 4),
            })),
            null,
            2,
          )}`,
        ]
      : []),
  ].join("\n");
}

export function buildPlanEditPrompt(input: DirectorPlanInput, modelId: DirectorModelId): string {
  const prepById = new Map(input.clipPreps.map((p) => [p.clipId, p]));
  const selectedClips = selectVarietyBalancedClips(
    input.manifest.clips,
    Math.max(1, input.maxClips),
  );

  const catalogPayload = selectedClips.map((c) => summarizeClipForPrompt(c, prepById.get(c.clip_id)));
  const distinctCreators = Array.from(
    new Set(selectedClips.map((c) => c.source_subfolder).filter(Boolean)),
  );

  return [
    `SCENARIO PROMPT: ${input.scenarioPrompt}`,
    `TARGET RUNTIME: ~${input.targetDurationSec}s at ${input.fps} FPS`,
    `DIRECTOR MODEL ID: ${modelId}`,
    `AVAILABLE CLIPS (${catalogPayload.length} variety-balanced Stage 1 candidates across ${Math.max(1, distinctCreators.length)} creator folder(s)):`,
    JSON.stringify(catalogPayload, null, 2),
    ...(input.brandKit ? [formatBrandKitPromptSection(input.brandKit)] : []),
    ...(input.viralPlaybook ? [formatViralPlaybookPromptSection(input.viralPlaybook)] : []),
    "",
    "VISUAL MEDIA ATTACHED:",
    "Each attached 5-frame horizontal filmstrip shows [start, action_start, mid, peak, action_end] left-to-right for its labeled clip_id (plus uploaded clip videos where provided).",
    "",
    "TASK:",
    "Design the complete EditBlueprint JSON (`schemaVersion: \"1.0.0\"`).",
    "- Select the strongest 4-8 distinct clips (or all available if fewer) and sequence them into an escalating hook -> momentum -> climax -> payoff arc.",
    "- VARIETY RULE: Span multiple creators/subfolders and mechanics, and DO NOT reuse the same `clipId` across multiple scenes when >= 4 distinct candidate clips exist.",
    "- VFX & PACING RULE: Use dynamic speed-ramping (`1.35x-2.0x` on setup/building sweeps, `0.75x-0.9x` on dramatic impact/ignition reveals), varied physics-matched WebGL `transitionOut.shader` on >= 60% of cuts (never strip all cuts to `none`), and beat-synced `peakPunchZoom` (`1.06-1.14`) + `peakSfx`/`transitionOut.sfx`.",
    '- FEATURE BOX RULE: Emit `kind: "feature_box"` with `position: "top_right"` selectively (at most 2–3 compact HUD chips in a <= 30s cut, never on every scene) with 2–4 word headlines (<= 28 chars) and omit `subtext` unless citing a short <= 5 word stat.',
    "- Include rich `briefMarkdown`, `storyboardMarkdown`, and `scriptMarkdown` summarizing the editorial plan.",
    "- Ensure every `clipId` exists in the catalog above and every `trimStartSec + durationSec * playbackRate <= probed_duration_sec`.",
    "- Ensure Scene 0 starts immediately with high visual impact at Frame 0 (no black frames).",
    "- Keep every `heroOverlays[].headline` ultra-concise (2–4 words, <= 28 chars) and `outroCta` tight (`headline` <= 4 words, `subtext` <= 6 words).",
    "- If `useVoiceover` is true, keep each `voiceoverSegments[].text` concise (6-11 words, <= 1 segment per scene) so spoken lines fit comfortably inside their scene without overlapping adjacent scenes or the outro card.",
    "- Use exact EditBlueprint JSON field names matching this compact contract:",
    "{",
    '  "schemaVersion": "1.0.0", "title": string, "hookOneLiner": string, "narrativeGoal": string,',
    `  "directorModel": "${modelId}", "fps": ${input.fps}, "targetDurationSec": number,`,
    '  "theme": { "groundHex": "#RRGGBB", "surfaceHex": "#RRGGBB", "inkHex": "#RRGGBB", "accentHex": "#RRGGBB", "accentBrightHex": "#RRGGBB", "displayFont": "Anton"|"Space Grotesk"|"Inter", "bodyFont": "Inter"|"Space Grotesk", "captionStyle": "pill_karaoke"|"kinetic_slam"|"clean_highlight", "vignetteOpacity": 0..0.85, "grainOpacity": 0..0.35 },',
    '  "useVoiceover": boolean, "voiceName": string, "useBgm": boolean, "bgmPrompt": string, "bgmTargetBpm": 60..200, "bgmBaseVolume": 0..1, "useGraphicOverlays": boolean,',
    '  "scenes": [{ "sceneId": string, "clipId": string, "trimStartSec": number, "durationSec": number, "playbackRate": 0.5..2.5, "peakOffsetInSceneSec": number, "beatLabel": string, "verticalMode": "focal_crop"|"facecam_split"|"cinema_hud_card", "focalCenterXNorm": 0..1, "focalCenterYNorm": 0..1, "peakPunchZoom": 1.0..1.3, "gameplayVolume": 0..1.5, "transitionOut": { "shader": string, "durationSec": number, "sfx": "whoosh_fast"|"whoosh_heavy"|"impact_sub_drop"|"riser_tension"|"glitch_burst"|"ui_pop"|"none" }, "peakSfx": "whoosh_fast"|"whoosh_heavy"|"impact_sub_drop"|"riser_tension"|"glitch_burst"|"ui_pop"|"none" }],',
    '  "voiceoverSegments": [{ "id": string, "sceneIndex": integer, "offsetInSceneSec": number, "text": string, "stylePrompt": string, "voiceName": string }],',
    '  "heroOverlays": [{ "id": string, "sceneIndex": integer, "startInSceneSec": number, "durationSec": number, "kind": "feature_box"|"hook_title"|"stat_callout"|"lower_third", "position": "top_right"|"top_left"|"top_center"|"lower_left"|"top_safe"|"center_safe"|"lower_third_safe", "eyebrow"?: string, "headline": string, "subtext"?: string, "entranceAnimation": "slam"|"slide_up"|"scale_pop"|"glitch_in" }],',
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
      kind: o.kind,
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
    "- Do NOT use `customHtmlFragment` or `customCss` merely to repeat or restyle the existing `eyebrow`, `headline`, or `subtext` card; edit `eyebrow`, `headline`, `subtext`, `position`, or `visualTweaks` directly instead.",
    "- Do NOT strip WebGL `transitionOut.shader` cuts to `none` unless a specific cut shows an actual WebGL artifact.",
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
  const playbook = input.viralPlaybook;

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
    ...(playbook
      ? [
          "",
          `VIRAL PLAYBOOK TITLE FORMULAS ("${playbook.topic}"):`,
          ...playbook.directorDirectives.titleFormulas.map((f) => `- ${f}`),
          ...(playbook.platformGuidelines.youtube16x9.length > 0
            ? [`YOUTUBE 16:9 ANGLES: ${playbook.platformGuidelines.youtube16x9.join(" | ")}`]
            : []),
          ...(playbook.platformGuidelines.shorts9x16.length > 0
            ? [`SHORTS/TIKTOK 9:16 ANGLES: ${playbook.platformGuidelines.shorts9x16.join(" | ")}`]
            : []),
        ]
      : []),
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
      ? "vertical 9:16 short-form video (Shorts/TikTok/Reels: top 140px status bar, bottom 320px description/CTA area, and lower-half right engagement rail below y=840px stay clear of critical text; centered lower-third captions around bottom ~20% / 384px, top-left brand bug watermarks, and upper-right feature description boxes above y=520px are INTENTIONAL studio HUD placements and must NOT be penalized as safe-zone violations unless clipped or overlapping captions)"
      : "landscape 16:9 widescreen video (YouTube/Reddit: clean unburned gameplay with NO on-screen captions is INTENTIONAL by default because subtitles ship via .srt/.vtt sidecars — never penalize 16:9 for lacking burned-in subtitles; compact top-left brand bugs and top-right corner feature description boxes clear of left-side game UI are INTENTIONAL studio HUD placements and must NOT be penalized as safe-zone violations unless clipped)";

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
