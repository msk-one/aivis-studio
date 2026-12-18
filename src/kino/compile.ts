import { camel, stylesheet } from "./styles.js";
import { savedScaleInit } from "../compiler/gsap-scale.js";
import { z } from "zod";
import { HYPERFRAMES_SHADERS } from "../types/core.js";
import {
  attr,
  children,
  content,
  key,
  parent,
  parseSource,
  type Element,
} from "../editor/source.js";
import { curve, effectSource, frameAt, motionStyles, studioMotion, volumeCurve } from "./motion.js";

const captionOverride = z.strictObject({
  wordIndex: z.number().int().nonnegative(),
  wordId: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  scale: z.number().optional(),
  rotation: z.number().optional(),
  activeColor: z.string().optional(),
  dimColor: z.string().optional(),
  opacity: z.number().optional(),
  fontSize: z.number().optional(),
  fontWeight: z.number().optional(),
  fontFamily: z.string().optional(),
});
const seconds = z.number().nonnegative();
const captionPages = z.array(
  z.object({
    id: z.string(),
    start: seconds,
    end: seconds,
    words: z.array(
      z.object({ id: z.string(), start: seconds, end: seconds, emphasis: z.boolean().optional() }),
    ),
  }),
);
const shaderGraph = z.object({
  scenes: z.array(z.string()),
  transitions: z.array(
    z.object({
      time: seconds,
      duration: seconds,
      shader: z.string().optional(),
    }),
  ),
});
const literal = (v: unknown) => JSON.stringify(v).replaceAll("<", "\\u003c");
const id = (e: Element) => attr(e, "id") ?? "";
const cls = (e: Element) => attr(e, "class") ?? "";
const allowed = new Set(
  "div section article header aside footer figure figcaption main p h1 h2 h3 h4 h5 h6 span em strong b i u small label ul ol li code br img audio video svg g defs path polygon circle ellipse line polyline rect text tspan linearGradient radialGradient stop clipPath mask filter feGaussianBlur feColorMatrix feOffset feBlend use symbol title".split(
    " ",
  ),
);
const unsupported = (name: string, why: string): never => {
  throw Error(`Cannot transfer ${name} to Kino. ${why}`);
};

function styleSource(styles: Record<string, string>) {
  return (
    "style={{ " +
    Object.entries(styles)
      .map(
        ([name, value]) =>
          (/^[A-Za-z][A-Za-z0-9]*$/.test(name) ? name : literal(name)) + ": " + value,
      )
      .join(", ") +
    " }}"
  );
}
function savedScale(style: Record<string, string>) {
  if (style.scale === undefined) return 1;
  const value: string | number = JSON.parse(style.scale);
  if (typeof value === "number") return value;
  if (value === "none") return 1;
  return value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value);
}
export function compileKino(html: string, captionEdits: unknown = []) {
  const project = parseSource(html);
  const { root, elements, duration, motions, data } = project;
  const fps = Number(attr(root, "data-fps") ?? 30);
  const width = Number(attr(root, "data-width")),
    height = Number(attr(root, "data-height"));
  if (
    ![width, height].every((v) => Number.isInteger(v) && v > 0 && v <= 16384) ||
    !(fps > 0 && fps <= 240)
  )
    throw Error("Invalid Kino composition settings.");
  const f = (s: number) => frameAt(s, fps);
  const total = f(duration);
  const warnings = new Set<string>();
  const media = new Map<string, string>();
  const defaults: Record<string, number | string> = Object.create(null);
  const schema: Record<string, string> = Object.create(null);
  const layers: { name: string; from: number; frames: number; kind: string }[] = [];
  const components: string[] = [];
  const sequences: string[] = [];
  const styles = stylesheet(elements, mediaRef);
  const pages = captionPages.parse(data.get("CAPTION_PAGES")?.value ?? []);
  const words = pages.flatMap((page) => page.words);
  const transcript = data.get("TRANSCRIPT")?.value;
  const overrides = new Map<string, z.infer<typeof captionOverride>>();
  for (const edit of z.array(captionOverride).parse(captionEdits)) {
    const found =
      edit.wordId && Array.isArray(transcript)
        ? transcript.findIndex((w) => w.id === edit.wordId)
        : -1;
    const word = words[found >= 0 ? found : edit.wordIndex];
    if (!word) throw Error("Missing word for caption override " + edit.wordIndex + ".");
    overrides.set(word.id, edit);
  }
  const graph = shaderGraph.parse(data.get("shader")?.value ?? { scenes: [], transitions: [] });
  if (project.unsupported.length)
    unsupported(project.unsupported.join(", "), "Unrecognized motion or script.");
  for (const el of elements) {
    if (
      el.tagName === "script" &&
      attr(el, "src") &&
      !/^(?:\.\/)?assets\/vendor\/(gsap|hyperframes-shader-transitions)\.min\.js$/.test(
        attr(el, "src")!,
      )
    )
      unsupported(attr(el, "src")!, "Custom script.");
    if (
      el.tagName === "script" &&
      !attr(el, "src") &&
      content(el).trim() &&
      !attr(el, "type")?.includes("json") &&
      !content(el).includes("gsap.timeline(")
    )
      unsupported("inline script", "Use a compiled GSAP timeline.");
    if (
      el.tagName === "script" &&
      /(?:gsap\.(?!timeline\()|\.animate\(|requestAnimationFrame\()/.test(
        content(el).replace(savedScaleInit, ""),
      )
    )
      unsupported("inline animation", "Use the supported timeline calls.");
    if (attr(el, "data-composition-src")) unsupported(key(el) ?? el.tagName, "Nested composition.");
  }
  for (const word of words)
    if (!elements.some((el) => id(el) === word.id)) unsupported(word.id, "Missing caption word.");
  for (const m of motions)
    if (!elements.some((e) => id(e) === m.target))
      unsupported(m.target, "Missing animated element.");
  for (const [i, tr] of graph.transitions.entries()) {
    if (tr.shader && !(HYPERFRAMES_SHADERS as readonly string[]).includes(tr.shader))
      unsupported(tr.shader, "Unknown transition shader.");
    if (!graph.scenes[i + 1] || !elements.some((el) => id(el) === graph.scenes[i + 1]))
      unsupported("transition " + (i + 1), "Missing incoming scene.");
  }
  const bind = (name: string, value: number | string, definition: string) => {
    defaults[name] = value;
    schema[name] = definition;
    return "p[" + literal(name) + "]";
  };
  function mediaSource(el: Element) {
    const path = attr(el, "src") ?? "";
    if (!path) unsupported(key(el) ?? el.tagName, "Missing media source.");
    return mediaRef(path);
  }
  function mediaRef(path: string) {
    if (!media.has(path)) media.set(path, "aivis-" + String(media.size + 1).padStart(4, "0"));
    return "kino:" + media.get(path);
  }
  const used = new Set<Element>();
  const allLayers = children(root);
  type Page = (typeof pages)[number];
  type Layer = { from: number; frames: number; name: string; page?: Page; only?: Element };
  function render(el: Element, layer: Layer, extraStyle: Record<string, string> = {}): string {
    const { tagName: tag } = el;
    const name = id(el) || key(el) || tag;
    if (!allowed.has(tag)) unsupported(name, "Unknown element " + tag + ".");
    used.add(el);
    const style: Record<string, string> = tag === "audio" ? {} : styles.forElement(el);
    const matching = motions.filter((m) => m.target === id(el));
    const manual = attr(el, "data-hf-studio-motion");
    const tweens = manual ? [...matching, studioMotion(manual, name)] : matching;
    Object.assign(style, extraStyle, motionStyles(tweens, layer.from, fps, savedScale(style)));
    const args: string[] = [];

    if (el.namespaceURI.endsWith("svg") && id(el)) args.push("id={" + literal(id(el)) + "}");
    for (const a of el.attrs) {
      if (
        ["style", "class", "id", "src", "muted", "playsinline"].includes(a.name) ||
        a.name.startsWith("data-")
      )
        continue;
      if (
        /^on/i.test(a.name) ||
        a.name === "srcset" ||
        (a.name === "href" && !a.value.startsWith("#"))
      )
        unsupported(name, "Unsupported attribute " + a.name + ".");
      if (!/^[\w-]+$/.test(a.name)) unsupported(name, "Unsupported attribute.");
      args.push(
        (a.name.startsWith("aria-") ? a.name : camel(a.name)) + "={" + literal(a.value) + "}",
      );
    }
    if (tag === "audio" || tag === "video" || tag === "img") {
      args.push('src="' + mediaSource(el) + '"');
      if (tag !== "img") {
        const start = f(Number(attr(el, "data-start") ?? 0));
        const frames =
          f(Number(attr(el, "data-duration") ?? duration) + Number(attr(el, "data-start") ?? 0)) -
          start;
        const trim = f(Number(attr(el, "data-media-start") ?? 0));
        const rate = Number(attr(el, "data-playback-rate") ?? 1);
        if (!Number.isFinite(trim) || trim < 0 || !(rate > 0 && Number.isFinite(rate)))
          unsupported(name, "Check the trim and speed.");
        if (trim) args.push("trimBefore={" + trim + "}");
        if (rate !== 1) args.push("playbackRate={" + rate + "}");
        if (attr(el, "muted") !== undefined) args.push("muted");
        else
          args.push(
            "volume={" +
              volumeCurve(
                Number(attr(el, "data-volume") ?? 1),
                attr(el, "data-automation"),
                Number(attr(el, "data-fade-in") ?? 0),
                Number(attr(el, "data-fade-out") ?? 0),
                frames,
                fps,
              ) +
              "}",
          );
        if (tag === "video")
          args.push('objectFit="' + (cls(el).includes("contain") ? "contain" : "cover") + '"');
        if (start !== layer.from || frames !== layer.frames)
          unsupported(name, "Video and parent timing differ.");
      }
      if (Object.keys(style).length) args.push(styleSource(style));
      return (
        "<" +
        ({ video: "Video", audio: "Audio", img: "Img" } as const)[tag] +
        " " +
        args.join(" ") +
        " />"
      );
    }
    if (layer.page?.id === id(el)) {
      const last = layer.frames;
      style.visibility = '"visible"';
      style.opacity = curve(
        new Map([
          [0, 0],
          [Math.min(2, Math.floor(last / 3)), 1],
          [Math.max(1, last - 3), 1],
          [last, 0],
        ]),
      );
      style.translate =
        '"0 " + ' +
        curve(
          new Map([
            [0, 8],
            [Math.min(2, last), 0],
          ]),
        ) +
        ' + "px"';
    }
    const word = layer.page?.words.find((w) => w.id === id(el));
    if (word) {
      const a = f(word.start) - layer.from,
        b = Math.max(a + 1, f(word.end) - layer.from);
      const edit = overrides.get(word.id);
      if (edit) {
        for (const k of ["fontSize", "fontWeight", "fontFamily", "opacity"] as const)
          if (edit[k] !== undefined) style[k] = literal(edit[k]);
        if (edit.rotation !== undefined) style.rotate = literal(edit.rotation + "deg");
        if (edit.x !== undefined || edit.y !== undefined)
          style.translate = literal((edit.x ?? 0) + "px " + (edit.y ?? 0) + "px");
      }
      const scale = edit?.scale ?? 1;
      const peak = scale * (word.emphasis ? 1.14 : 1.025);
      style.scale = curve(
        new Map([
          [a, scale],
          [a + 1, peak],
          [Math.max(a + 1, b - 1), peak],
          [b + 1, scale],
        ]),
      );
      style.color = `frame >= ${a} && frame < ${b} ? ${literal(edit?.activeColor ?? styles.vars["--color-accent-bright"] ?? "#ffd166")} : ${literal(edit?.dimColor ?? styles.vars["--color-ink"] ?? "#ffffff")}`;
    }
    if (Object.keys(style).length) args.push(styleSource(style));
    if (tag === "br") return "<br />";
    const body = el.childNodes
      .map((n) => {
        if ("tagName" in n) {
          if (layer.only && el === parent(layer.only) && n !== layer.only) return "";
          return render(n, layer);
        }
        if (!("value" in n) || !n.value.trim()) return "";
        const variable = attr(el, "data-var-text") ?? (word ? id(el) : undefined);
        return "{" + (variable ? bind(variable, n.value, "z.string()") : literal(n.value)) + "}";
      })
      .join("\n");
    return "<" + tag + " " + args.join(" ") + ">" + body + "</" + tag + ">";
  }

  function add(el: Element, start: number, end: number, kind: string, only?: Element, page?: Page) {
    const name = key(only ?? el) ?? (cls(el) || kind);
    const from = f(start),
      frames = f(end) - from;
    if (!Number.isInteger(frames) || frames < 1 || from < 0 || from + frames > total + 1)
      unsupported(name, "The layer falls outside the project or lasts less than a frame.");
    const layer = { name, from, frames, kind };
    layers.push(layer);

    const index = graph.scenes.indexOf(id(el));
    const incoming = graph.transitions[index - 1];
    const component = "Layer" + layers.length;
    const wrap: Record<string, string> = {
      ...styles.base,
      position: '"absolute"',
      inset: "0",
      overflow: '"hidden"',
    };
    let extra = "";
    if (incoming) {
      const first = f(incoming.time) - from;
      const last = Math.max(first + 1, f(incoming.time + incoming.duration) - from);
      wrap.opacity = curve(
        new Map([
          [first, 0],
          [last, 1],
        ]),
      );
      if (incoming.shader && incoming.shader !== "none") {
        const strength = bind(
          "transition" + index + "Strength",
          1,
          "z.number().min(0).max(2).step(0.01)",
        );
        const progress = curve(
          new Map([
            [first, 0],
            [last, 1],
          ]),
        );
        extra = `, ...transitionStyle(${literal(incoming.shader)}, ${progress}, ${strength})`;
        warnings.add(`${name} uses an editable React approximation of ${incoming.shader}.`);
      }
    }
    // Keep a clip-local frame hook in a unique component for editable gain and motion keyframes.
    const motion = children(el)[0];
    const primary = motion && children(motion)[0];
    // Expose a full-frame source directly as a Kino media clip. Composite
    // layouts keep their separate crop windows and source nodes in JSX.
    const direct =
      kind === "video" &&
      !extra &&
      primary?.tagName === "video" &&
      motion &&
      cls(motion) === "scene-motion-wrap" &&
      !attr(motion, "style") &&
      !attr(motion, "data-hf-studio-motion") &&
      !attr(el, "data-hf-studio-motion") &&
      children(motion).length === 1 &&
      children(el).length === 1 &&
      /^z-index:\s*\d+;?$/.test(attr(el, "style") ?? "") &&
      !motions.some((m) => m.target === id(el));
    let jsx: string;
    if (direct) {
      used.add(el);
      used.add(motion);
      const camera = motionStyles(
        motions.filter((m) => m.target === id(motion)),
        from,
        fps,
        savedScale(styles.forElement(motion)) * savedScale(styles.forElement(primary)),
      );
      if (wrap.opacity) camera.opacity = wrap.opacity;
      jsx = render(primary, layer, camera);
    } else jsx = render(el, { ...layer, only, page });
    const body =
      kind === "audio" || direct
        ? jsx
        : `<div ${styleSource(wrap).replace(" }}", extra + " }}")}>${jsx}</div>`;
    components.push(`function ${component}({ p }) {
  const frame = useCurrentFrame();
  return (${body});
}`);
    sequences.push(`    <Sequence name={${literal(name)}} from={${from}} durationInFrames={${frames}} layout="none">
      <${component} p={p} />
    </Sequence>`);
  }
  // DOM paint order includes positioned z-index layers, even when they were emitted earlier.
  function order(el: Element) {
    if (el.tagName === "audio") return -100;
    if (id(el) === "overlay-layer") return 220;
    if (id(el) === "caption-layer") return 300;
    if (id(el) === "brand-bug") return 240;
    if (cls(el) === "atmo-vignette") return 150;
    if (cls(el) === "timeline-progress-track") return 260;
    return Number(attr(el, "style")?.match(/z-index:\s*(-?\d+)/)?.[1] ?? 0);
  }
  for (const el of allLayers.sort((a, b) => order(a) - order(b))) {
    if (id(el) === "overlay-layer") {
      for (const item of children(el)) {
        const ids = children(item).map(id);
        const calls = motions.filter((m) => ids.includes(m.target));
        const hide = calls.find((m) => m.to.visibility === "hidden");
        if (!calls[0] || !hide) unsupported(id(item), "Missing title timing.");
        add(el, calls[0]!.start, hide!.start, "title", item);
      }
    } else if (id(el) === "caption-layer") {
      for (const item of children(el)) {
        const page = pages.find((p) => p.id === id(item));
        if (!page) unsupported(id(item), "Missing caption timing.");
        add(el, page!.start, page!.end, "caption", item, page);
      }
    } else {
      const scene = graph.scenes.indexOf(id(el));
      const video = project.elements.find((e) => e.tagName === "video" && inside(e, el));
      const timed = video ?? el;
      const start = Number(attr(timed, "data-start") ?? graph.transitions[scene - 1]?.time ?? 0);
      const end = start + Number(attr(timed, "data-duration") ?? duration - start);
      add(el, start, end, video ? "video" : el.tagName === "audio" ? "audio" : "graphic");
    }
  }
  for (const e of elements)
    if (
      inside(e, root) &&
      e !== root &&
      !used.has(e) &&
      !["caption-layer", "overlay-layer"].includes(id(e))
    )
      unsupported(key(e) ?? e.tagName, "Layer did not transfer.");
  if (!layers.length) throw Error("No editable layers found.");
  const custom = graph.transitions.some((t) => t.shader && t.shader !== "none");
  const source = `import React from "react";
import { Sequence, Img, interpolate, useCurrentFrame } from "remotion";
import { Audio, Video } from "@remotion/media";
import { z } from "zod";
${styles.imports}
${styles.loads}

export const defaultProps = ${JSON.stringify(defaults, null, 2)};
export const schema = z.object({${Object.entries(schema)
    .map(([k, v]) => literal(k) + ": " + v)
    .join(",\n  ")}});
${custom ? effectSource : ""}

${components.join("\n\n")}

export default function App(props: Partial<typeof defaultProps> = {}) {
  const p = { ...defaultProps, ...props };
  return <>

${sequences.join("\n")}
  </>;
}


`;
  return { width, height, fps, total, media, source, layers, warnings: [...warnings] };
}
function inside(el: Element, container: Element) {
  for (let p: Element | undefined = el; p; p = parent(p)) if (p === container) return true;
  return false;
}
