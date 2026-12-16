import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { ASTRA_API_MODEL } from "../directors/astra.js";
import { CARBON_API_MODEL } from "../directors/carbon.js";
import { FABLE_API_MODEL } from "../directors/fable.js";
import {
  resolveEffectiveDirectorAuth,
  synthesizePlaybookViaSubscriptionCli,
} from "../directors/subscription-cli.js";
import { extractJsonObject } from "../directors/types.js";
import {
  createHyperFramesRunner,
  type HyperFramesRunner,
} from "../hyperframes/index.js";
import type {
  BenchmarkVideoEntry,
  DirectorModelId,
  ReferenceVideoGrammar,
  StudioConfig,
  TopicViralPlaybook,
} from "../types/core.js";
import { measureReferenceVideoGrammar } from "./reverse-grammar.js";
import { discoverHighPerformingYouTubeVideos } from "./youtube-discovery.js";

export interface RunViralTopicResearchInput {
  topic: string;
  minViews?: number;
  referenceVideoPaths?: string[];
  outputDir: string;
  config: StudioConfig;
  runner?: HyperFramesRunner;
  fetchImpl?: typeof fetch;
  onProgress?: (msg: string) => void;
}

export interface RunViralTopicResearchResult {
  playbook: TopicViralPlaybook;
  playbookJsonPath: string;
  playbookMarkdownPath: string;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function asStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const cleaned = value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);
  return cleaned.length > 0 ? cleaned : fallback;
}

function buildTopChannelsFromBenchmarks(
  benchmarks: BenchmarkVideoEntry[],
): TopicViralPlaybook["topChannels"] {
  const byChannel = new Map<
    string,
    { count: number; maxViews: number; shortsCount: number; longCount: number }
  >();

  for (const video of benchmarks) {
    const ch = (video.channel || "Unknown Channel").trim();
    if (!ch || ch === "Unknown Channel") continue;
    const prev = byChannel.get(ch) ?? {
      count: 0,
      maxViews: 0,
      shortsCount: 0,
      longCount: 0,
    };
    prev.count += 1;
    prev.maxViews = Math.max(prev.maxViews, video.viewCount);
    if (video.isShort) prev.shortsCount += 1;
    else prev.longCount += 1;
    byChannel.set(ch, prev);
  }

  return Array.from(byChannel.entries())
    .sort((a, b) => b[1].maxViews - a[1].maxViews || b[1].count - a[1].count)
    .slice(0, 8)
    .map(([channel, stats]) => ({
      channel,
      exampleVideoCount: stats.count,
      maxViews: stats.maxViews,
      formatPattern:
        stats.shortsCount > 0 && stats.longCount > 0
          ? "Dual Shorts + widescreen showcase hooks"
          : stats.shortsCount > 0
            ? "Fast vertical Shorts reveal & reaction hooks"
            : "High-curiosity widescreen showcase & breakdown",
    }));
}

function buildHeuristicPlaybook(input: {
  topic: string;
  minViews: number;
  directorModel: DirectorModelId;
  benchmarkVideos: BenchmarkVideoEntry[];
  referenceGrammar: ReferenceVideoGrammar[];
}): TopicViralPlaybook {
  const { topic, minViews, directorModel, benchmarkVideos, referenceGrammar } = input;
  const topChannels = buildTopChannelsFromBenchmarks(benchmarkVideos);

  const avgMedianShot =
    referenceGrammar.length > 0
      ? referenceGrammar.reduce((sum, g) => sum + (g.medianShotDurationSec || 3.5), 0) /
        referenceGrammar.length
      : 3.4;

  const sceneMin = Math.round(clamp(avgMedianShot * 0.75, 2.0, 4.0) * 10) / 10;
  const sceneMax = Math.round(clamp(avgMedianShot * 1.55, sceneMin + 1.5, 6.5) * 10) / 10;

  const shortsShare =
    benchmarkVideos.length > 0
      ? benchmarkVideos.filter((v) => v.isShort).length / benchmarkVideos.length
      : 0.4;
  const recommendedTargetDurationSec = shortsShare >= 0.55 ? 36 : 45;

  const enrichedBenchmarks = benchmarkVideos.map((v) => ({
    ...v,
    whyItClicked:
      v.whyItClicked ??
      (v.isShort
        ? "Immediate visual payoff in the first 2 seconds with crisp Shorts pacing."
        : "Strong curiosity-gap premise paired with high-contrast showcase visuals."),
  }));

  const playbook: TopicViralPlaybook = {
    schemaVersion: "1.0.0",
    topic,
    minViews,
    generatedAtUtc: new Date().toISOString(),
    directorModel,
    benchmarkVideos: enrichedBenchmarks,
    topChannels,
    ...(referenceGrammar.length > 0 ? { referenceGrammar } : {}),
    platformGuidelines: {
      youtube16x9: [
        "Open on the highest-energy visual reveal at Frame 0 with zero fade-from-black or slow menu setup.",
        "Deliver clean, burn-in-free widescreen frames paired with uploaded .srt/.vtt captions and crisp top-right feature description boxes.",
        "Escalate variety across distinct creators, builds, and mechanics so viewers stay locked past the 30-second retention cliff.",
      ],
      shorts9x16: [
        "Hook inside the first 1.5 seconds with immediate motion, punch-zoom (1.08x-1.14x), and a <=5 word headline.",
        "Keep lower-third themed captions clear of the bottom 22% CTA bar and right 16% engagement rail.",
        "Trigger a visual state change (speed ramp, WebGL shader cut, or top-right feature box) every 2.5-4.5 seconds.",
      ],
      reddit: [
        "Lead with an authentic, non-clickbait mechanical showcase or surprising community build that sparks comments.",
        "Keep titles concrete and specific to the gameplay feat so communities upvote without feeling marketed to.",
        "Front-load the visual payoff so muted autoplay feeds stop scrolling immediately.",
      ],
    },
    directorDirectives: {
      recommendedTargetDurationSec,
      idealSceneDurationRangeSec: [sceneMin, sceneMax],
      minDistinctClipsRatio: 0.85,
      shaderTransitionRatio: 0.65,
      openingHookRule:
        "Start Scene 0 on the peak visual wow-moment at t=0.0s with immediate motion and a <=5 word hook headline.",
      featureBoxRule:
        "Place concise feature/build/mechanic callouts in `kind: \"feature_box\"` at `position: \"top_right\"` so left-side game HUDs stay completely unobstructed.",
      titleFormulas: [
        `This ${topic} Moment Breaks Everything You Expected`,
        `Wait Until You See What ${topic} Can Actually Do`,
        `${topic}: Insane Builds & Clips You Missed`,
        `Why Everyone Is Obsessed With ${topic} Right Now`,
      ],
    },
    summaryMarkdown: "",
  };

  playbook.summaryMarkdown = formatPlaybookMarkdown(playbook);
  return playbook;
}

function mergeSynthesizedPlaybook(
  raw: unknown,
  fallback: TopicViralPlaybook,
): TopicViralPlaybook {
  if (!raw || typeof raw !== "object") return fallback;
  const rec = raw as Record<string, unknown>;

  const rawPg =
    rec.platformGuidelines && typeof rec.platformGuidelines === "object"
      ? (rec.platformGuidelines as Record<string, unknown>)
      : {};

  const rawDd =
    rec.directorDirectives && typeof rec.directorDirectives === "object"
      ? (rec.directorDirectives as Record<string, unknown>)
      : {};

  const rawRange = Array.isArray(rawDd.idealSceneDurationRangeSec)
    ? rawDd.idealSceneDurationRangeSec
    : null;
  const rMin =
    rawRange && typeof rawRange[0] === "number" && Number.isFinite(rawRange[0])
      ? clamp(rawRange[0], 1.2, 10)
      : fallback.directorDirectives.idealSceneDurationRangeSec[0];
  const rMax =
    rawRange && typeof rawRange[1] === "number" && Number.isFinite(rawRange[1])
      ? clamp(rawRange[1], rMin + 0.5, 15)
      : Math.max(rMin + 1.0, fallback.directorDirectives.idealSceneDurationRangeSec[1]);

  // Merge per-video whyItClicked insights back onto discovered benchmarks
  const insightById = new Map<string, string>();
  if (Array.isArray(rec.benchmarkVideos)) {
    for (const item of rec.benchmarkVideos) {
      if (!item || typeof item !== "object") continue;
      const itemRec = item as Record<string, unknown>;
      if (
        typeof itemRec.videoId === "string" &&
        typeof itemRec.whyItClicked === "string" &&
        itemRec.whyItClicked.trim()
      ) {
        insightById.set(itemRec.videoId.trim(), itemRec.whyItClicked.trim());
      }
    }
  }

  const benchmarkVideos = fallback.benchmarkVideos.map((v) => ({
    ...v,
    whyItClicked: insightById.get(v.videoId) ?? v.whyItClicked,
  }));

  const topChannels = Array.isArray(rec.topChannels)
    ? (rec.topChannels as Array<Record<string, unknown>>)
        .filter((c) => c && typeof c === "object" && typeof c.channel === "string")
        .map((c) => ({
          channel: String(c.channel).trim(),
          exampleVideoCount:
            typeof c.exampleVideoCount === "number" && Number.isFinite(c.exampleVideoCount)
              ? Math.max(1, Math.round(c.exampleVideoCount))
              : 1,
          maxViews:
            typeof c.maxViews === "number" && Number.isFinite(c.maxViews)
              ? Math.max(0, Math.round(c.maxViews))
              : fallback.minViews,
          formatPattern:
            typeof c.formatPattern === "string" && c.formatPattern.trim()
              ? c.formatPattern.trim()
              : "High-retention topic format",
        }))
        .filter((c) => c.channel.length > 0)
    : fallback.topChannels;

  const merged: TopicViralPlaybook = {
    schemaVersion: "1.0.0",
    topic: fallback.topic,
    minViews: fallback.minViews,
    generatedAtUtc: fallback.generatedAtUtc,
    directorModel: fallback.directorModel,
    benchmarkVideos,
    topChannels: topChannels.length > 0 ? topChannels : fallback.topChannels,
    ...(fallback.referenceGrammar ? { referenceGrammar: fallback.referenceGrammar } : {}),
    platformGuidelines: {
      youtube16x9: asStringArray(
        rawPg.youtube16x9,
        fallback.platformGuidelines.youtube16x9,
      ),
      shorts9x16: asStringArray(
        rawPg.shorts9x16,
        fallback.platformGuidelines.shorts9x16,
      ),
      reddit: asStringArray(rawPg.reddit, fallback.platformGuidelines.reddit),
    },
    directorDirectives: {
      recommendedTargetDurationSec:
        typeof rawDd.recommendedTargetDurationSec === "number" &&
        Number.isFinite(rawDd.recommendedTargetDurationSec)
          ? Math.round(clamp(rawDd.recommendedTargetDurationSec, 15, 120))
          : fallback.directorDirectives.recommendedTargetDurationSec,
      idealSceneDurationRangeSec: [
        Math.round(rMin * 10) / 10,
        Math.round(rMax * 10) / 10,
      ],
      minDistinctClipsRatio:
        typeof rawDd.minDistinctClipsRatio === "number" &&
        Number.isFinite(rawDd.minDistinctClipsRatio)
          ? Math.round(clamp(rawDd.minDistinctClipsRatio, 0.5, 1.0) * 100) / 100
          : fallback.directorDirectives.minDistinctClipsRatio,
      shaderTransitionRatio:
        typeof rawDd.shaderTransitionRatio === "number" &&
        Number.isFinite(rawDd.shaderTransitionRatio)
          ? Math.round(clamp(rawDd.shaderTransitionRatio, 0.4, 1.0) * 100) / 100
          : fallback.directorDirectives.shaderTransitionRatio,
      openingHookRule:
        typeof rawDd.openingHookRule === "string" && rawDd.openingHookRule.trim()
          ? rawDd.openingHookRule.trim()
          : fallback.directorDirectives.openingHookRule,
      featureBoxRule:
        typeof rawDd.featureBoxRule === "string" && rawDd.featureBoxRule.trim()
          ? rawDd.featureBoxRule.trim()
          : fallback.directorDirectives.featureBoxRule,
      titleFormulas: asStringArray(
        rawDd.titleFormulas,
        fallback.directorDirectives.titleFormulas,
      ),
    },
    summaryMarkdown:
      typeof rec.summaryMarkdown === "string" && rec.summaryMarkdown.trim()
        ? rec.summaryMarkdown.trim()
        : "",
  };

  if (!merged.summaryMarkdown) {
    merged.summaryMarkdown = formatPlaybookMarkdown(merged);
  }
  return merged;
}

function buildResearchSynthesisPrompt(input: {
  topic: string;
  minViews: number;
  benchmarks: BenchmarkVideoEntry[];
  referenceGrammar: ReferenceVideoGrammar[];
}): string {
  const compactBenchmarks = input.benchmarks.slice(0, 15).map((b) => ({
    videoId: b.videoId,
    title: b.title,
    channel: b.channel,
    viewCount: b.viewCount,
    viewCountText: b.viewCountText,
    durationText: b.durationText,
    isShort: b.isShort,
    url: b.url,
  }));

  return [
    `You are a Senior Viral Video Growth Strategist & Editing Director researching the topic: "${input.topic}".`,
    `MINIMUM BENCHMARK THRESHOLD: ${input.minViews.toLocaleString("en-US")}+ views.`,
    "",
    `DISCOVERED HIGH-PERFORMING YOUTUBE BENCHMARKS (${compactBenchmarks.length} videos):`,
    JSON.stringify(compactBenchmarks, null, 2),
    "",
    ...(input.referenceGrammar.length > 0
      ? [
          "HYPERFRAMES MEASURED REFERENCE VIDEO GRAMMAR:",
          JSON.stringify(input.referenceGrammar, null, 2),
          "",
        ]
      : []),
    "TASK:",
    "Analyze the benchmark videos (and attached thumbnails + any web research on YouTube Shorts, Reddit, and standout channels for this topic) to synthesize an actionable `TopicViralPlaybook` JSON.",
    "Return ONLY a single JSON object with this exact shape:",
    "{",
    '  "benchmarkVideos": [{ "videoId": string, "whyItClicked": string }],',
    '  "topChannels": [{ "channel": string, "exampleVideoCount": number, "maxViews": number, "formatPattern": string }],',
    '  "platformGuidelines": { "youtube16x9": string[], "shorts9x16": string[], "reddit": string[] },',
    '  "directorDirectives": {',
    '    "recommendedTargetDurationSec": number,',
    '    "idealSceneDurationRangeSec": [number, number],',
    '    "minDistinctClipsRatio": number,',
    '    "shaderTransitionRatio": number,',
    '    "openingHookRule": string,',
    '    "featureBoxRule": string,',
    '    "titleFormulas": string[]',
    "  },",
    '  "summaryMarkdown": string',
    "}",
    "Ground every recommendation in the observed >250k-view hooks, pacing cadence, visual thumbnail structure, and community mechanics. Return ONLY valid JSON.",
  ].join("\n");
}

function collectThumbnailPaths(benchmarks: BenchmarkVideoEntry[], maxCount = 4): string[] {
  const paths: string[] = [];
  for (const b of benchmarks) {
    if (b.thumbnailPath && existsSync(b.thumbnailPath)) {
      paths.push(b.thumbnailPath);
      if (paths.length >= maxCount) break;
    }
  }
  return paths;
}

async function synthesizeWithFable(
  prompt: string,
  thumbnailPaths: string[],
  apiKey: string,
): Promise<unknown> {
  const client = new Anthropic({ apiKey });

  const userContent: Array<Record<string, unknown>> = [
    { type: "text", text: prompt },
  ];
  for (const thumbPath of thumbnailPaths) {
    userContent.push({
      type: "text",
      text: `Benchmark thumbnail (${path.basename(thumbPath)}):`,
    });
    userContent.push({
      type: "image",
      source: {
        type: "base64",
        media_type: "image/jpeg",
        data: readFileSync(thumbPath).toString("base64"),
      },
    });
  }

  const runCall = async (effort: "medium" | "low") => {
    // Standard tier ONLY (never pass service_tier: "priority" / "fast").
    // Never pass temperature, top_p, or top_k with adaptive thinking.
    return (client.messages.create as unknown as (
      params: Record<string, unknown>,
    ) => Promise<{ content?: Array<Record<string, unknown>> }>)({
      model: FABLE_API_MODEL,
      max_tokens: 8192,
      thinking: { type: "adaptive" },
      output_config: { effort },
      tools: [
        {
          type: "web_search_20250305",
          name: "web_search",
          max_uses: 3,
        },
      ],
      messages: [
        {
          role: "user",
          content: userContent,
        },
      ],
    });
  };

  let response = await runCall("medium");
  const extractText = (resp: { content?: Array<Record<string, unknown>> }): string =>
    (resp.content ?? [])
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => String(b.text))
      .join("\n")
      .trim();

  let text = extractText(response);
  if (!text) {
    response = await runCall("low");
    text = extractText(response);
  }
  return extractJsonObject(text);
}

async function synthesizeWithAstra(
  prompt: string,
  thumbnailPaths: string[],
  apiKey: string,
): Promise<unknown> {
  const client = new OpenAI({ apiKey });

  const userContent: Array<Record<string, unknown>> = [
    { type: "input_text", text: prompt },
  ];
  for (const thumbPath of thumbnailPaths) {
    const b64 = readFileSync(thumbPath).toString("base64");
    userContent.push({
      type: "input_text",
      text: `Benchmark thumbnail (${path.basename(thumbPath)}):`,
    });
    userContent.push({
      type: "input_image",
      image_url: `data:image/jpeg;base64,${b64}`,
      detail: "high",
    });
  }

  // Standard tier ONLY (never pass service_tier: "priority" / "fast").
  const response = await (client.responses.create as unknown as (
    params: Record<string, unknown>,
  ) => Promise<{ output_text?: string; output?: Array<Record<string, unknown>> }>)({
    model: ASTRA_API_MODEL,
    reasoning: { effort: "medium" },
    input: [
      {
        role: "user",
        type: "message",
        content: userContent,
      },
    ],
  });

  const text =
    typeof response.output_text === "string" && response.output_text.trim()
      ? response.output_text.trim()
      : "";
  return extractJsonObject(text);
}

async function synthesizeWithCarbon(
  prompt: string,
  thumbnailPaths: string[],
  apiKey: string,
): Promise<unknown> {
  const client = new GoogleGenAI({ apiKey }) as unknown as {
    interactions: {
      create(params: Record<string, unknown>): Promise<{
        outputs?: Array<{ type?: string; text?: string }>;
      }>;
    };
  };

  const contentBlocks: Array<Record<string, unknown>> = [
    { type: "text", text: prompt },
  ];
  for (const thumbPath of thumbnailPaths) {
    contentBlocks.push({
      type: "text",
      text: `Benchmark thumbnail (${path.basename(thumbPath)}):`,
    });
    contentBlocks.push({
      type: "image",
      data: readFileSync(thumbPath).toString("base64"),
      mime_type: "image/jpeg",
    });
  }

  const response = await client.interactions.create({
    model: CARBON_API_MODEL,
    input: contentBlocks,
    generation_config: {
      thinking_level: "medium",
    },
  });

  const text = (response.outputs ?? [])
    .filter((o) => o.type === "text" && typeof o.text === "string")
    .map((o) => String(o.text))
    .join("\n")
    .trim();
  return extractJsonObject(text);
}

/**
 * Loads a previously generated `TopicViralPlaybook` from a JSON file path (or directory containing `playbook.json`).
 */
export async function loadViralPlaybook(
  playbookPath: string,
): Promise<TopicViralPlaybook> {
  const resolved = path.resolve(playbookPath);
  const candidate =
    existsSync(resolved) && resolved.toLowerCase().endsWith(".json")
      ? resolved
      : path.join(resolved, "playbook.json");

  const targetPath = existsSync(candidate) ? candidate : resolved;
  const raw = await readFile(targetPath, "utf8");
  const parsed = JSON.parse(raw) as TopicViralPlaybook;
  if (!parsed || typeof parsed !== "object" || !parsed.topic || !parsed.directorDirectives) {
    throw new Error(`Invalid TopicViralPlaybook file at "${targetPath}".`);
  }
  return parsed;
}

/**
 * Renders a human-readable Markdown summary (`PLAYBOOK.md`) for a `TopicViralPlaybook`.
 */
export function formatPlaybookMarkdown(playbook: TopicViralPlaybook): string {
  const lines: string[] = [
    `# Viral Playbook — ${playbook.topic}`,
    "",
    `- **Generated**: ${playbook.generatedAtUtc}`,
    `- **Director Model**: \`${playbook.directorModel}\``,
    `- **Minimum Views Filter**: ${playbook.minViews.toLocaleString("en-US")}+`,
    `- **Benchmark Videos Analyzed**: ${playbook.benchmarkVideos.length}`,
    "",
    "## Director Directives",
    `- **Recommended Target Duration**: ~${playbook.directorDirectives.recommendedTargetDurationSec}s`,
    `- **Ideal Scene Duration Range**: ${playbook.directorDirectives.idealSceneDurationRangeSec[0]}s–${playbook.directorDirectives.idealSceneDurationRangeSec[1]}s`,
    `- **Minimum Distinct Clips Ratio**: ${Math.round(playbook.directorDirectives.minDistinctClipsRatio * 100)}%`,
    `- **Shader Transition Ratio**: ${Math.round(playbook.directorDirectives.shaderTransitionRatio * 100)}%`,
    `- **Opening Hook Rule**: ${playbook.directorDirectives.openingHookRule}`,
    `- **Feature Box Rule**: ${playbook.directorDirectives.featureBoxRule}`,
    "",
    "### Proven Title Formulas",
    ...playbook.directorDirectives.titleFormulas.map((f) => `- ${f}`),
    "",
    "## Platform Guidelines",
    "### YouTube 16:9",
    ...playbook.platformGuidelines.youtube16x9.map((g) => `- ${g}`),
    "",
    "### Shorts / TikTok / Reels 9:16",
    ...playbook.platformGuidelines.shorts9x16.map((g) => `- ${g}`),
    "",
    "### Reddit & Community Clips",
    ...playbook.platformGuidelines.reddit.map((g) => `- ${g}`),
    "",
  ];

  if (playbook.topChannels.length > 0) {
    lines.push("## Top Benchmark Channels", "");
    lines.push("| Channel | Videos >= Threshold | Max Views | Format Pattern |");
    lines.push("| :--- | :---: | :---: | :--- |");
    for (const ch of playbook.topChannels) {
      lines.push(
        `| ${ch.channel} | ${ch.exampleVideoCount} | ${ch.maxViews.toLocaleString("en-US")} | ${ch.formatPattern} |`,
      );
    }
    lines.push("");
  }

  if (playbook.benchmarkVideos.length > 0) {
    lines.push("## Benchmark Videos", "");
    for (const v of playbook.benchmarkVideos.slice(0, 15)) {
      const kind = v.isShort ? "Short" : v.durationText;
      lines.push(
        `- **${v.title}** (${v.viewCount.toLocaleString("en-US")} views, ${kind}, ${v.channel}) — ${v.url}${v.whyItClicked ? `\n  - *Why it clicked*: ${v.whyItClicked}` : ""}`,
      );
    }
    lines.push("");
  }

  if (playbook.referenceGrammar && playbook.referenceGrammar.length > 0) {
    lines.push("## Measured Reference Video Grammar (`reverse-any-video`)", "");
    for (const ref of playbook.referenceGrammar) {
      lines.push(`### ${path.basename(ref.videoPath)}`);
      lines.push(
        `- **Dimensions / Clock**: ${ref.width}x${ref.height} @ ${ref.fps}fps (${ref.durationSec.toFixed(1)}s)`,
      );
      lines.push(
        `- **Pacing**: ${ref.cutCount} cuts (${ref.cutsPerMinute.toFixed(1)} cuts/min), median shot ${ref.medianShotDurationSec.toFixed(2)}s, first-3s events=${ref.first3sEventCount}`,
      );
      for (const note of ref.notes) {
        lines.push(`- ${note}`);
      }
      lines.push("");
    }
  }

  return `${lines.join("\n").trim()}\n`;
}

/**
 * Runs end-to-end viral topic research:
 * 1. Discovers high-performing YouTube long-form & Shorts videos (`>= minViews`, default 250k) + top thumbnails.
 * 2. Measures any local `--reference-video` files via HyperFrames `measure` (`reverse-any-video` grammar).
 * 3. Synthesizes an actionable `TopicViralPlaybook` via the configured Director model (standard tier, with Fable web_search + thumbnails) or deterministic heuristic fallback when offline.
 * 4. Writes `playbook.json` and `PLAYBOOK.md` into `outputDir`.
 */
export async function runViralTopicResearch(
  input: RunViralTopicResearchInput,
): Promise<RunViralTopicResearchResult> {
  const minViews = Math.max(0, Math.floor(input.minViews ?? 250_000));
  const outputDir = path.resolve(input.outputDir);
  const thumbnailsDir = path.join(outputDir, "thumbnails");
  const grammarDir = path.join(outputDir, "reference_grammar");
  await mkdir(outputDir, { recursive: true });

  input.onProgress?.(
    `YouTube Discovery: searching "${input.topic}" benchmarks with >= ${minViews.toLocaleString("en-US")} views...`,
  );
  const benchmarkVideos = await discoverHighPerformingYouTubeVideos({
    topic: input.topic,
    minViews,
    maxResults: 20,
    thumbnailsDir,
    fetchImpl: input.fetchImpl,
  });

  const referenceGrammar: ReferenceVideoGrammar[] = [];
  const refPaths = (input.referenceVideoPaths ?? []).filter((p) => Boolean(p?.trim()));
  if (refPaths.length > 0) {
    const runner = input.runner ?? createHyperFramesRunner(input.config);
    input.onProgress?.(
      `Reverse Grammar: measuring ${refPaths.length} reference video(s) with HyperFrames measure...`,
    );
    for (const refPath of refPaths) {
      const grammar = await measureReferenceVideoGrammar({
        videoPath: refPath,
        runner,
        outDir: grammarDir,
      });
      referenceGrammar.push(grammar);
    }
  }

  const fallbackPlaybook = buildHeuristicPlaybook({
    topic: input.topic,
    minViews,
    directorModel: input.config.directorModel,
    benchmarkVideos,
    referenceGrammar,
  });

  let finalPlaybook = fallbackPlaybook;
  const thumbPaths = collectThumbnailPaths(benchmarkVideos, 4);
  const synthesisPrompt = buildResearchSynthesisPrompt({
    topic: input.topic,
    minViews,
    benchmarks: benchmarkVideos,
    referenceGrammar,
  });

  try {
    const effectiveAuth = await resolveEffectiveDirectorAuth(input.config).catch(() => null);
    if (
      effectiveAuth?.mode === "subscription" &&
      (input.config.directorModel === "fable-5.2" || input.config.directorModel === "astra-6.3")
    ) {
      input.onProgress?.(
        `Playbook Synthesis (${input.config.directorModel}, ${effectiveAuth.detail}): analyzing ${benchmarkVideos.length} benchmarks & ${thumbPaths.length} thumbnails...`,
      );
      const raw = await synthesizePlaybookViaSubscriptionCli({
        modelId: input.config.directorModel,
        prompt: synthesisPrompt,
        thumbnailPaths: thumbPaths,
        config: input.config,
      });
      finalPlaybook = mergeSynthesizedPlaybook(raw, fallbackPlaybook);
    } else if (input.config.directorModel === "fable-5.2" && input.config.anthropicApiKey) {
      input.onProgress?.(
        `Playbook Synthesis (fable-5.2): analyzing ${benchmarkVideos.length} benchmarks, ${thumbPaths.length} thumbnails & web insights...`,
      );
      const raw = await synthesizeWithFable(
        synthesisPrompt,
        thumbPaths,
        input.config.anthropicApiKey,
      );
      finalPlaybook = mergeSynthesizedPlaybook(raw, fallbackPlaybook);
    } else if (input.config.directorModel === "astra-6.3" && input.config.openaiApiKey) {
      input.onProgress?.(
        `Playbook Synthesis (astra-6.3): analyzing ${benchmarkVideos.length} benchmarks & ${thumbPaths.length} thumbnails...`,
      );
      const raw = await synthesizeWithAstra(
        synthesisPrompt,
        thumbPaths,
        input.config.openaiApiKey,
      );
      finalPlaybook = mergeSynthesizedPlaybook(raw, fallbackPlaybook);
    } else if (
      input.config.directorModel === "gemini-4-carbon" &&
      input.config.geminiApiKey
    ) {
      input.onProgress?.(
        `Playbook Synthesis (gemini-4-carbon): analyzing ${benchmarkVideos.length} benchmarks & ${thumbPaths.length} thumbnails...`,
      );
      const raw = await synthesizeWithCarbon(
        synthesisPrompt,
        thumbPaths,
        input.config.geminiApiKey,
      );
      finalPlaybook = mergeSynthesizedPlaybook(raw, fallbackPlaybook);
    }
  } catch {
    // Gracefully keep deterministic heuristic playbook when offline or API/CLI call fails
    finalPlaybook = fallbackPlaybook;
  }

  const playbookMarkdown = formatPlaybookMarkdown(finalPlaybook);
  finalPlaybook = {
    ...finalPlaybook,
    summaryMarkdown: playbookMarkdown,
  };

  const playbookJsonPath = path.join(outputDir, "playbook.json");
  const playbookMarkdownPath = path.join(outputDir, "PLAYBOOK.md");

  await Promise.all([
    writeFile(playbookJsonPath, `${JSON.stringify(finalPlaybook, null, 2)}\n`, "utf8"),
    writeFile(playbookMarkdownPath, playbookMarkdown, "utf8"),
  ]);

  return {
    playbook: finalPlaybook,
    playbookJsonPath,
    playbookMarkdownPath,
  };
}
