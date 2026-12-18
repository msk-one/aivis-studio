import { gsap } from "gsap";
import { z } from "zod";
import { type Motion } from "../editor/source.js";

export type Curve = Map<number, number>;
export const frameAt = (sec: number, fps: number) => Math.round(sec * fps);
export function curve(points: Curve) {
  const pairs = [...points].sort(([a], [b]) => a - b);
  if (!pairs.length || pairs.some(([f, v]) => !Number.isFinite(f) || !Number.isFinite(v)))
    throw Error("Invalid keyframe.");
  if (pairs.length === 1) return String(pairs[0]![1]);
  // Kino recognizes literal interpolate() expressions directly on JSX properties.
  return `interpolate(frame, [${pairs.map((p) => p[0]).join(", ")}], [${pairs.map((p) => p[1]).join(", ")}], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })`;
}

type Tween = Pick<Motion, "target" | "start" | "duration" | "from" | "to">;
const manual = z.object({
  start: z.number().nonnegative(),
  duration: z.number().positive(),
  ease: z.string().default("none"),
  customEase: z.unknown().optional(),
  from: z.record(z.string(), z.number()),
  to: z.record(z.string(), z.number()),
});
export function studioMotion(raw: string, target: string): Tween {
  const m = manual.parse(JSON.parse(raw));
  if (m.customEase) throw Error("Unsupported custom motion curve on " + target + ".");
  return {
    target,
    start: m.start,
    duration: m.duration,
    from: m.from,
    to: { ...m.to, ease: m.ease },
  };
}

export function motionStyles(motions: Tween[], firstFrame: number, fps: number, savedScale = 1) {
  const tracks = new Map<string, Curve>();
  const styles: Record<string, string> = {};
  for (const m of motions) {
    const start = frameAt(m.start, fps) - firstFrame;
    const end = frameAt(m.start + m.duration, fps) - firstFrame;
    const ease = String(m.to.ease ?? "none");
    if (
      !/^(none|linear|(?:power[1-4]|back|sine|expo|circ|elastic|bounce)\.(?:in|out|inOut)(?:\([0-9., ]+\))?)$/.test(
        ease,
      )
    ) {
      throw Error("Unsupported easing on " + m.target + ".");
    }
    const easing = ease === "none" || ease === "linear" ? undefined : gsap.parseEase(ease);
    for (const [property, value] of Object.entries(m.to)) {
      const name = property === "autoAlpha" ? "opacity" : property;
      if (["ease", "duration"].includes(name)) continue;
      if (name === "visibility") {
        // A title's Sequence ends on its hard-hide frame.
        if (value === "visible") styles.visibility = '"visible"';
        else if (value !== "hidden") throw Error(`Unsupported visibility on ${m.target}`);
        continue;
      }
      if (
        ![
          "x",
          "y",
          "scale",
          "scaleX",
          "scaleY",
          "opacity",
          "rotation",
          "rotate",
          "left",
          "top",
          "width",
          "height",
        ].includes(name) ||
        typeof value !== "number"
      )
        throw Error(`Cannot translate animation of ${name} on ${m.target} to Kino.`);
      const points = tracks.get(name) ?? new Map<number, number>();
      const last = [...points.values()].at(-1);
      const initial = Number(
        m.from?.[property] ?? last ?? (name.startsWith("scale") || name === "opacity" ? 1 : 0),
      );
      points.set(start, initial);
      // Sample the original easing into literal, draggable keyframes, including
      // overshoot. Keep simple linear segments at their two authored endpoints.
      if (easing && initial !== value) {
        const step = Math.max(1, Math.ceil((end - start) / 16));
        for (let i = start + step; i < end; i += step) {
          const sample = initial + (value - initial) * easing((i - start) / (end - start));
          points.set(
            i,
            +(name === "opacity" ? Math.max(0, Math.min(1, sample)) : sample).toFixed(5),
          );
        }
      }
      points.set(end, value);
      tracks.set(name, points);
    }
  }
  for (const [name, points] of tracks) {
    // CSS scale multiplies GSAP's transform. Keep Kino's keyframes directly editable.
    if (name.startsWith("scale") && savedScale !== 1) {
      for (const [frame, v] of points) points.set(frame, +(v * savedScale).toFixed(8));
    }
    const code = curve(points);
    if (name === "x" || name === "y") continue;
    if (name === "rotate" || name === "rotation") styles.rotate = code + ' + "deg"';
    else if (name === "scaleX") styles.scale = `${code} + " ${savedScale}"`;
    else if (name === "scaleY") styles.scale = `"${savedScale} " + ${code}`;
    else styles[name] = code;
  }
  if (tracks.has("x") || tracks.has("y")) {
    const axis = (name: string) => (tracks.has(name) ? curve(tracks.get(name)!) : "0");
    styles.translate = axis("x") + ' + "px " + ' + axis("y") + ' + "px"';
  }
  return styles;
}

export function volumeCurve(
  gain: number,
  automation: string | undefined,
  fadeIn: number,
  fadeOut: number,
  frames: number,
  fps: number,
) {
  const points: Curve = new Map();
  if (automation) {
    const lanes = JSON.parse(automation).lanes;
    if (lanes?.length !== 1 || lanes[0].target !== "volume" || !lanes[0].points.length)
      throw Error("Unsupported audio automation.");
    for (const { t, v } of lanes[0].points) points.set(frameAt(t, fps), v);
  } else points.set(0, gain);
  const last = Math.max(0, frames - 1);
  const a = Math.min(last, frameAt(fadeIn, fps));
  const b = Math.max(0, last - frameAt(fadeOut, fps));
  const sorted = [...points].sort(([x], [y]) => x - y);
  function value(frame: number) {
    const [x, v] = sorted.findLast(([f]) => f <= frame) ?? sorted[0]!;
    const [y, w] = sorted.find(([f]) => f > frame) ?? [x, v];
    const vol = x === y ? v : v + ((w - v) * (frame - x)) / (y - x);
    if (!(vol >= 0 && vol <= 1)) throw Error("Unsupported audio level.");
    return +(
      vol * Math.min(1, a ? frame / a : 1, b < last ? (last - frame) / (last - b) : 1)
    ).toFixed(5);
  }
  if (a) points.set(a, 0);
  if (b < last) points.set(b, 0);
  // A point beyond the clip can still define the ramp at the last playable frame.
  if (b < last || sorted.at(-1)![0] > last) points.set(last, 0);
  for (const f of points.keys()) {
    if (f > last) points.delete(f);
    else points.set(f, value(f));
  }
  return curve(points);
}

// AIVIS dissolves overlap the actual source windows. A native cut transition
// would move the trims. Preserve the windows and expose opacity as keyframes.
// Nonlinear shader treatments are editable approximations in the exported TSX.
export const effectSource = `function transitionStyle(kind: string, progress: number, strength: number) {
  const pulse = Math.sin(Math.PI * progress) * strength;
  const jitter = Math.sin(Math.round(progress * 22) * 71);
  switch (kind) {
    case "glitch": return { translate: jitter * 34 * pulse + "px 0", filter: "hue-rotate(" + (jitter * 75 * pulse) + "deg) contrast(" + (1 + pulse) + ")", scale: 1 + pulse * .08 };
    case "whip-pan": return { translate: (1-progress)*strength*100+"% 0", filter: "blur("+pulse*16+"px)" };
    case "sdf-iris": return { clipPath: "circle("+(75 * (1 - strength*(1-progress)))+"% at center)" };
    case "cinematic-zoom": return { scale:1+pulse*.45, filter:"blur("+pulse*5+"px)" };
    case "chromatic-split": return { filter:"drop-shadow("+pulse*18+"px 0 cyan) drop-shadow("+pulse*-18+"px 0 red) saturate("+(1+pulse)+")" };
    case "flash-through-white": return { filter:"brightness("+(1+9*pulse)+")" };
    case "light-leak": return { filter:"sepia("+pulse+") brightness("+(1+2*pulse)+")" };
    case "swirl-vortex": return { rotate: pulse*25+"deg", scale:1+pulse*.6 };
    case "thermal-distortion": return { filter:"hue-rotate("+pulse*120+"deg) saturate("+(1+3*pulse)+")", translate:"0 "+pulse*jitter*8+"px" };
    case "ridged-burn": return { filter:"sepia("+pulse+") contrast("+(1+pulse*3)+")" };
    case "ripple-waves": return { scale:1+pulse*.08*Math.cos(progress*32), rotate: pulse*Math.sin(progress*15)*2+"deg" };
    case "gravitational-lens": return { scale:1-pulse*.28, borderRadius:pulse*50+"%" };
    case "domain-warp": return { transform:"skew("+pulse*12+"deg, "+pulse*-8+"deg) scale("+(1+pulse*.32)+")" };
    case "cross-warp-morph": return { scale:(1+pulse*.35)+" "+(1-pulse*.17), filter:"blur("+pulse*7+"px)" };
  }
  return {};
}`;
