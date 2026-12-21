import postcss from "postcss";
import { z } from "zod";
import { isValidWebGlShader } from "../compiler/shaders.js";
import { assetFile, localPath, mediaKind, type Asset } from "./assets.js";
import { attr, attribute, content, parent, replace, type Element, type Project } from "./source.js";

type Finding = { severity: string; code: string; message: string };
export type NativeLint = (html: string) => Promise<{ findings: Finding[] }>;

// Run HyperFrames' own isolated linter before generation. The final file names
// do not exist yet, so give each pending audio clip a project-relative source.
export async function checkNativeLint(before: Project, after: Project, lint: NativeLint) {
  const pending = after.elements.filter(
    (el) => el.tagName === "audio" && /^(sfx|generate):/.test(attr(el, "src") ?? ""),
  );
  const page = replace(
    after.html,
    pending.map((el, i) => attribute(el, "src", "assets/pending-" + i + ".wav")),
  );
  const errors = (await lint(page)).findings.filter((f) => f.severity === "error");
  if (!errors.length) return;
  if (errors.some((f) => f.code === "lint_aborted"))
    throw Error("HyperFrames could not check this composition. Try a smaller edit.");
  const existing = (await lint(before.html)).findings.filter((f) => f.severity === "error");
  for (const error of errors) {
    const index = existing.findIndex((f) => f.code === error.code && f.message === error.message);
    if (index < 0) throw Error("HyperFrames " + error.code + ": " + error.message.slice(0, 240));
    existing.splice(index, 1);
  }
}

function unique(project: Project, field: string) {
  const values = new Set<string>();
  for (const el of project.elements) {
    const value = attr(el, field);
    if (!value) continue;
    if (values.has(value)) throw Error("Duplicate " + field + " in the composition: " + value);
    values.add(value);
  }
  return values;
}

const shader = z.object({
  scenes: z.array(z.string()).min(2),
  transitions: z.array(
    z.object({
      time: z.number().nonnegative(),
      duration: z.number().positive(),
      shader: z.string().refine(isValidWebGlShader).optional(),
    }),
  ),
});

function checkTimeline(before: Project, after: Project, ids: Set<string>) {
  if (!Number.isFinite(after.duration)) throw Error("Invalid composition length.");
  for (const field of ["data-composition-id", "data-fps", "data-width", "data-height"]) {
    if (attr(before.root, field) !== attr(after.root, field))
      throw Error("Keep the open format, frame rate and composition ID.");
  }
  if (
    (before.data.has("TOTAL_DURATION") || after.data.has("TOTAL_DURATION")) &&
    after.data.get("TOTAL_DURATION")?.value !== after.duration
  )
    throw Error("TOTAL_DURATION must match the root data-duration.");
  const compositionId = attr(before.root, "data-composition-id")!;
  if (before.timelines.has(compositionId) && !after.timelines.has(compositionId))
    throw Error("Keep the HyperFrames timeline registration.");
  for (const motion of after.motions) {
    if (/^[\w-]+$/.test(motion.target) && !ids.has(motion.target))
      throw Error("Missing GSAP target #" + motion.target + ".");
    if (motion.duration < 0 || motion.start + motion.duration > after.duration + 0.04)
      throw Error("Animation outside the timeline: #" + motion.target);
  }
  if (!after.data.has("shader")) return;
  const graph = shader.safeParse(after.data.get("shader")?.value);
  if (!graph.success) throw Error("Use a supported shader or omit shader for a crossfade.");
  const { scenes, transitions } = graph.data;
  if (
    scenes.length !== transitions.length + 1 ||
    new Set(scenes).size !== scenes.length ||
    scenes.some((id) => !ids.has(id))
  )
    throw Error("HyperShader needs existing scenes and one transition per cut.");
  let last = -1;
  for (const transition of transitions) {
    if (transition.time < last || transition.time + transition.duration > after.duration + 0.01)
      throw Error("Check HyperShader transition timing.");
    last = transition.time;
  }
}

function time(el: Element, field: string, fallback: number) {
  const raw = attr(el, "data-" + field);
  if (raw === undefined) return fallback;
  if (!raw.trim() || !Number.isFinite(Number(raw)) || Number(raw) < 0)
    throw Error("Invalid data-" + field + " on " + (attr(el, "id") ?? el.tagName));
  return Number(raw);
}

function checkClip(el: Element, project: Project, asset?: Asset) {
  const clip = attr(el, "class")?.split(/\s+/).includes("clip");
  if (!clip && !attr(el, "data-duration") && !["video", "audio"].includes(el.tagName)) return;
  const start = time(el, "start", 0);
  const duration = time(el, "duration", 0);
  const offset = time(el, "media-start", 0);
  const rate = time(el, "playback-rate", 1);
  const id = attr(el, "id") ?? el.tagName;
  if (clip && (!attr(el, "data-start") || !Number.isInteger(time(el, "track-index", NaN))))
    throw Error("Give clip " + id + " a start and track index.");
  if (duration <= 0 || !rate || start + duration > project.duration + 0.01)
    throw Error("Clip " + id + " needs a positive duration within the timeline.");
  if (time(el, "volume", 1) > 1) throw Error("Use audio volume between 0 and 1.");
  if (
    asset?.seconds &&
    attr(el, "loop") === undefined &&
    attr(el, "data-loop") !== "true" &&
    offset + duration * rate > asset.seconds + 0.08
  )
    throw Error("Clip " + id + " exceeds its source length of " + asset.seconds + "s.");
  let container = parent(el);
  while (container && container !== project.root) container = parent(container);
  if (!container) throw Error("Place timed clips inside the composition root.");
}

// Guard against accidental external dependencies. Custom code still runs as trusted
// project code in HyperFrames. Static checks do not provide a JavaScript sandbox.
function dependencies(project: Project) {
  const values: string[] = [];
  for (const el of project.elements) {
    const { tagName } = el;
    if (["base", "iframe", "embed", "object", "form", "link", "meta", "template"].includes(tagName))
      values.push(
        project.html.slice(el.sourceCodeLocation!.startOffset, el.sourceCodeLocation!.endOffset),
      );
    for (const { name, value } of el.attrs) {
      if (
        /^(on\w+|srcdoc|srcset|action|formaction|data-composition-src)$/.test(name) ||
        (name === "src" && !["audio", "img", "video", "source"].includes(tagName)) ||
        (name === "href" && !value.startsWith("#"))
      )
        values.push(tagName + ":" + name + "=" + value);
    }
    const code = content(el);
    if (
      tagName === "script" &&
      /\b(?:fetch|XMLHttpRequest|sendBeacon|import|Worker|WebSocket|EventSource|eval|Function|localStorage|sessionStorage|cookie|postMessage|location|parent|opener|require)\b|(?:https?|file|javascript):/.test(
        code,
      )
    )
      values.push(code);
  }
  return values;
}

function cssFiles(css: string) {
  return Array.from(css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi), (m) => m[1]!.trim()).filter(
    (path) => !path.startsWith("#"),
  );
}

export async function checkComposition(
  root: string,
  before: Project,
  after: Project,
  assets: Asset[],
) {
  const errors = [...before.errors];
  for (const message of after.errors) {
    const index = errors.indexOf(message);
    if (index === -1) throw Error("Invalid HTML or JavaScript: " + message);
    errors.splice(index, 1);
  }
  if (!after.root.sourceCodeLocation?.endTag) throw Error("Close the composition root.");
  const ids = unique(after, "id");
  unique(after, "data-hf-id");
  unique(after, "data-composition-id");
  checkTimeline(before, after, ids);
  if (JSON.stringify(dependencies(before)) !== JSON.stringify(dependencies(after)))
    throw Error("Keep the original dependencies. Use local media and inline animation code.");
  const byName = new Map(assets.map((a) => [a.path, a]));
  // The prompt inventory is bounded. Preserve references already in the cut
  // even when that inventory is full. local() still verifies each file on disk.
  for (const el of before.elements) {
    const css = el.tagName === "style" ? content(el) : attr(el, "style");
    for (const ref of [attr(el, "src"), attr(el, "poster"), ...cssFiles(css ?? "")]) {
      if (!ref) continue;
      const path = ref.replace(/^\.\//, "");
      const kind = mediaKind(path);
      if (kind && !byName.has(path)) byName.set(path, { kind, path });
    }
  }
  const checked = new Set<string>();
  async function local(src: string) {
    const path = localPath(src);
    const asset = byName.get(path);
    if (!asset && !/^assets\/vendor\/fonts\/.+\.(?:woff2?|otf|ttf)$/i.test(path))
      throw Error("Choose a media file from the project: " + path);
    if (!checked.has(path)) {
      await assetFile(root, path);
      checked.add(path);
    }
    return asset;
  }
  for (const el of after.elements) {
    const css = el.tagName === "style" ? content(el) : attr(el, "style");
    if (css) {
      try {
        postcss.parse(css);
      } catch {
        throw Error("Invalid CSS in " + (attr(el, "id") ?? el.tagName));
      }
      if (/@import\b/i.test(css)) throw Error("Use existing project styles.");
      for (const ref of cssFiles(css)) await local(ref);
    }
    for (const field of ["data-automation", "data-composition-variables"]) {
      const json = attr(el, field);
      if (json !== undefined) {
        try {
          JSON.parse(json);
        } catch {
          throw Error("Invalid JSON in " + field);
        }
      }
    }
    const poster = attr(el, "poster");
    if (poster) await local(poster);
    const src = attr(el, "src");
    let asset: Asset | undefined;
    if (["audio", "img", "source", "video"].includes(el.tagName)) {
      if (!src && !el.childNodes.some((n) => n.nodeName === "source"))
        throw Error("Missing media source.");
      if (src && !/^(?:generate|sfx):/.test(src)) {
        asset = await local(src);
        if (
          (el.tagName === "video" && asset?.kind !== "video") ||
          (el.tagName === "audio" && !["audio", "video"].includes(asset?.kind ?? "")) ||
          (el.tagName === "img" && asset?.kind !== "image")
        )
          throw Error("Wrong media type for " + el.tagName + ".");
      }
    }
    if (el !== after.root) checkClip(el, after, asset);
  }
}
