import { lstat, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { SFX_SPECS, generateSfxWavBuffer } from "../media/sfx.js";
import {
  ELEVENLABS_API_BASE,
  probeMediaDurationSec,
  resolveActiveTtsProvider,
  synthesizeAllVoiceSegments,
} from "../media/voice.js";
import type { SfxKind, StudioConfig } from "../types/core.js";
import { attr, attribute, replace, type Element, type Patch, type Project } from "./source.js";

export const audioRequest = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  kind: z.enum(["voice", "sound"]),
  text: z.string().trim().min(1).max(1500),
  voiceId: z.string().max(80),
});
type Request = z.infer<typeof audioRequest>;

export function audioOptions(config: StudioConfig) {
  const provider = resolveActiveTtsProvider(config);
  const eleven = provider === "elevenlabs" && !!config.elevenlabsApiKey?.trim();
  return {
    voice: provider === "elevenlabs" && !eleven ? "none" : provider,
    sound: eleven ? "elevenlabs" : "none",
    localEffects: Object.values(SFX_SPECS).map(({ kind, durationSec }) => ({ kind, durationSec })),
  };
}

async function generateSound(config: StudioConfig, text: string, seconds: number, path: string) {
  const response = await fetch(ELEVENLABS_API_BASE + "/sound-generation", {
    method: "POST",
    headers: { "Content-Type": "application/json", "xi-api-key": config.elevenlabsApiKey! },
    body: JSON.stringify({ text, duration_seconds: seconds }),
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw Error("Sound generation failed.");
  await writeFile(path, new Uint8Array(await response.arrayBuffer()), { flag: "wx" });
  return probeMediaDurationSec(path);
}

// Check every request before spending credits. Only the server chooses output paths.
export function planAudio(project: Project, audio: Request[], config: StudioConfig) {
  const options = audioOptions(config);
  const jobs = new Map<string, { nodes: Element[]; request?: Request; effect?: SfxKind }>();
  for (const request of audio) {
    if (options[request.kind] === "none")
      throw Error("Configure a " + request.kind + " provider or choose an existing audio clip.");
    if (
      request.voiceId &&
      (request.kind !== "voice" ||
        !(options.voice === "heygen" ? /^[a-f0-9]{24,}$/i : /^[a-z0-9]{15,}$/i).test(
          request.voiceId,
        ))
    )
      throw Error("Use a valid provider voice ID or leave it blank for the configured voice.");
    const src = "generate:" + request.id;
    if (jobs.has(src)) throw Error("Duplicate generated audio ID.");
    jobs.set(src, { nodes: [], request });
  }
  for (const el of project.elements) {
    const src = attr(el, "src") ?? "";
    if (!/^(sfx|generate):/.test(src)) continue;
    if (
      el.tagName !== "audio" ||
      !attr(el, "data-duration") ||
      Number(attr(el, "data-start") ?? 0) >= project.duration ||
      Number(attr(el, "data-media-start") ?? 0) !== 0 ||
      Number(attr(el, "data-playback-rate") ?? 1) !== 1
    )
      throw Error("Generated audio needs a timed audio clip at normal speed.");
    if (src.startsWith("sfx:")) {
      const effect = src.slice(4) as SfxKind;
      if (!Object.hasOwn(SFX_SPECS, effect)) throw Error("Unknown local sound effect.");
      if (!jobs.has(src)) jobs.set(src, { nodes: [], effect });
    }
    const job = jobs.get(src);
    if (!job) throw Error("Missing audio generation request.");
    job.nodes.push(el);
  }
  for (const job of jobs.values()) {
    if (!job.nodes.length) throw Error("Unused audio generation request.");
    if (
      job.request?.kind === "sound" &&
      job.nodes.some((el) => Number(attr(el, "data-duration")) > 30)
    )
      throw Error("Use sound effects up to 30 seconds long.");
  }
  return jobs;
}

export async function renderAudio(
  root: string,
  project: Project,
  jobs: ReturnType<typeof planAudio>,
  config: StudioConfig,
) {
  if (!jobs.size) return { source: project.html, note: "" };
  const assets = join(root, "assets");
  await mkdir(assets, { recursive: true });
  if (!(await lstat(assets)).isDirectory()) throw Error("Use a regular project assets directory.");
  const outputDir = await mkdtemp(join(assets, "aivis-"));
  const patches: Patch[] = [];
  const trimmed: string[] = [];
  let generated = 0;
  let index = 0;
  for (const { nodes, request, effect } of jobs.values()) {
    const id = "clip-" + ++index;
    const filename = id + (request?.kind === "sound" ? ".mp3" : ".wav");
    const path = join(outputDir, filename);
    let seconds: number;
    if (effect) {
      await writeFile(path, generateSfxWavBuffer(effect), { flag: "wx" });
      seconds = SFX_SPECS[effect].durationSec;
    } else if (request) {
      generated++;
      try {
        if (request.kind === "voice") {
          const [clip] = await synthesizeAllVoiceSegments({
            config,
            outputDir,
            segments: [
              {
                id,
                text: request.text,
                sceneIndex: 0,
                offsetInSceneSec: 0,
                stylePrompt: "",
                voiceName: request.voiceId,
              },
            ],
          });
          if (!clip) throw Error("No narration was returned.");
          seconds = clip.durationSec;
        } else {
          const length = Math.max(0.5, ...nodes.map((el) => Number(attr(el, "data-duration"))));
          seconds = await generateSound(config, request.text, length, path);
        }
        if (!Number.isFinite(seconds) || seconds <= 0 || !(await lstat(path)).isFile())
          throw Error("Empty audio.");
      } catch {
        throw Error(
          "Audio generation failed. Check your provider and credits. The timeline is unchanged. Credits may have been used.",
        );
      }
    } else throw Error("Missing audio source.");
    for (const el of nodes) {
      const start = Number(attr(el, "data-start") ?? 0);
      const planned = Number(attr(el, "data-duration"));
      // Lint checked this slot before synthesis. Never extend it into the next clip.
      const length = Math.min(planned, project.duration - start, seconds);
      if (request?.kind === "voice" && seconds - length > 1e-6) trimmed.push(start + "s");
      patches.push(attribute(el, "src", "assets/" + basename(outputDir) + "/" + filename));
      if (length < planned) patches.push(attribute(el, "data-duration", String(length)));
    }
  }
  const note =
    (generated
      ? " Generated " +
        generated +
        (generated === 1 ? " audio clip." : " audio clips.") +
        " Undo keeps the files."
      : "") +
    (trimmed.length
      ? " Trimmed narration at " +
        trimmed.slice(0, 3).join(", ") +
        (trimmed.length > 3 ? " and " + (trimmed.length - 3) + " more positions" : "") +
        ". The project keeps the full audio. Make room on the timeline to play it all."
      : "");
  return { source: replace(project.html, patches), note };
}
