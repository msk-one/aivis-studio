import {
  HYPERFRAMES_SHADERS,
  type ShaderTransitionName,
  type SolvedTransition,
} from "../types/core.js";

const WEBGL_SHADER_SET = new Set<string>(HYPERFRAMES_SHADERS.filter((name) => name !== "none"));

export interface HyperShaderTransitionEntry {
  time: number;
  duration: number;
  ease: string;
  /** Omitted for CSS crossfade (`shader === "none"`), matching HyperShader contract. */
  shader?: Exclude<ShaderTransitionName, "none">;
}

export function isValidWebGlShader(name: string): name is Exclude<ShaderTransitionName, "none"> {
  return WEBGL_SHADER_SET.has(name);
}

/**
 * Resolves a `SolvedTransition` into the exact config entry expected by `HyperShader.init()`.
 * Note: HyperShader treats an omitted `shader` field as a clean CSS crossfade, whereas an
 * empty string throws `[HyperShader] Unknown shader: ""`.
 */
export function resolveShaderTransitionConfig(
  transition: SolvedTransition,
): HyperShaderTransitionEntry {
  const time = Math.max(0, Math.round(transition.startSec * 1000) / 1000);
  const duration = Math.max(0.05, Math.round(transition.durationSec * 1000) / 1000);
  const ease = "power2.inOut";

  if (transition.shader === "none" || !isValidWebGlShader(transition.shader)) {
    return { time, duration, ease };
  }

  return {
    time,
    duration,
    ease,
    shader: transition.shader,
  };
}

export interface BuildHyperShaderScriptOptions {
  bgColor: string;
  accentColor: string;
  sceneIds: string[];
  transitions: HyperShaderTransitionEntry[];
  compositionId?: string;
}

/**
 * Generates the deterministic inline JS block calling `HyperShader.init(...)` on the
 * local `assets/vendor/hyperframes-shader-transitions.js` bundle.
 *
 * Enforces HyperShader's strict invariant: `sceneIds.length === transitions.length + 1`.
 */
export function buildHyperShaderInitScript(opts: BuildHyperShaderScriptOptions): string {
  if (opts.sceneIds.length < 2) {
    return "// Single-scene composition: HyperShader transition graph not required.";
  }
  if (opts.sceneIds.length !== opts.transitions.length + 1) {
    throw new Error(
      `HyperShader invariant violated: expected sceneIds.length (${opts.sceneIds.length}) === transitions.length + 1 (${opts.transitions.length + 1}).`,
    );
  }

  const configObj = {
    bgColor: opts.bgColor,
    accentColor: opts.accentColor,
    scenes: opts.sceneIds,
    transitions: opts.transitions,
    compositionId: opts.compositionId ?? "main",
  };

  return [
    `if (typeof HyperShader !== "undefined" && typeof HyperShader.init === "function") {`,
    `  HyperShader.init({`,
    `    bgColor: ${JSON.stringify(configObj.bgColor)},`,
    `    accentColor: ${JSON.stringify(configObj.accentColor)},`,
    `    scenes: ${JSON.stringify(configObj.scenes)},`,
    `    transitions: ${JSON.stringify(configObj.transitions)},`,
    `    timeline: tl,`,
    `    compositionId: ${JSON.stringify(configObj.compositionId)}`,
    `  });`,
    `}`,
  ].join("\n");
}
