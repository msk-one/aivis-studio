import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SfxKind } from "../types/core.js";

export const SFX_SAMPLE_RATE = 48_000;
export const SFX_CHANNELS = 2;
export const SFX_BITS_PER_SAMPLE = 16;

export const SFX_KINDS: readonly SfxKind[] = [
  "whoosh_fast",
  "whoosh_heavy",
  "impact_sub_drop",
  "riser_tension",
  "glitch_burst",
  "ui_pop",
] as const;

export interface SfxAssetSpec {
  kind: SfxKind;
  filename: string;
  durationSec: number;
  transientOffsetSec: number;
  description: string;
}

export const SFX_SPECS: Record<SfxKind, SfxAssetSpec> = {
  whoosh_fast: {
    kind: "whoosh_fast",
    filename: "whoosh_fast.wav",
    durationSec: 0.35,
    transientOffsetSec: 0.14,
    description: "Fast bandpass-swept stereo air-whip transition whoosh",
  },
  whoosh_heavy: {
    kind: "whoosh_heavy",
    filename: "whoosh_heavy.wav",
    durationSec: 0.55,
    transientOffsetSec: 0.22,
    description: "Heavy low-mid resonant sweep with saturated sub tail",
  },
  impact_sub_drop: {
    kind: "impact_sub_drop",
    filename: "impact_sub_drop.wav",
    durationSec: 0.85,
    transientOffsetSec: 0.008,
    description: "Punchy transient click + 120Hz->32Hz exponential sub-bass drop",
  },
  riser_tension: {
    kind: "riser_tension",
    filename: "riser_tension.wav",
    durationSec: 1.2,
    transientOffsetSec: 1.15,
    description: "Rising resonant filter sweep with accelerating rhythmic pulse into hard cutoff",
  },
  glitch_burst: {
    kind: "glitch_burst",
    filename: "glitch_burst.wav",
    durationSec: 0.28,
    transientOffsetSec: 0.015,
    description: "Gated micro-chopped bitcrushed noise burst with stereo phase contrast",
  },
  ui_pop: {
    kind: "ui_pop",
    filename: "ui_pop.wav",
    durationSec: 0.14,
    transientOffsetSec: 0.01,
    description: "Crisp damped organic wood/air pop transient for overlay entrances",
  },
};

// ---------------------------------------------------------------------------
// Deterministic DSP Primitives (48 kHz Stereo, 16-bit PCM)
// ---------------------------------------------------------------------------

class XorShift32 {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0 || 0x9e3779b9;
  }

  /** Uniform float in [-1, 1]. */
  nextBipolar(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return (this.state / 0xffffffff) * 2 - 1;
  }

  /** Uniform float in [0, 1]. */
  nextUnit(): number {
    return (this.nextBipolar() + 1) * 0.5;
  }
}

/** Paul Kellet's 7-pole pink noise generator (-3 dB/octave). */
class PinkNoise {
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;
  private b3 = 0;
  private b4 = 0;
  private b5 = 0;
  private b6 = 0;

  constructor(private readonly rng: XorShift32) {}

  next(): number {
    const white = this.rng.nextBipolar();
    this.b0 = 0.99886 * this.b0 + white * 0.0555179;
    this.b1 = 0.99332 * this.b1 + white * 0.0750759;
    this.b2 = 0.96900 * this.b2 + white * 0.1538520;
    this.b3 = 0.86650 * this.b3 + white * 0.3104856;
    this.b4 = 0.55000 * this.b4 + white * 0.5329522;
    this.b5 = -0.7616 * this.b5 - white * 0.0168980;
    const pink =
      this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5 + this.b6 + white * 0.5362;
    this.b6 = white * 0.115926;
    return pink * 0.11;
  }
}

/** Cytomic / Chamberlin-style trapezoidal State Variable Filter for smooth dynamic sweeps. */
class StateVariableFilter {
  private ic1eq = 0;
  private ic2eq = 0;

  process(
    input: number,
    cutoffHz: number,
    q: number,
    sampleRate = SFX_SAMPLE_RATE,
  ): { lp: number; bp: number; hp: number } {
    const clampedFc = Math.max(20, Math.min(sampleRate * 0.44, cutoffHz));
    const clampedQ = Math.max(0.5, Math.min(18, q));
    const g = Math.tan((Math.PI * clampedFc) / sampleRate);
    const k = 1 / clampedQ;
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;

    const v3 = input - this.ic2eq;
    const v1 = a1 * this.ic1eq + a2 * v3;
    const v2 = this.ic2eq + a2 * this.ic1eq + a3 * v3;

    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;

    const lp = v2;
    const bp = v1;
    const hp = input - k * v1 - v2;
    return { lp, bp, hp };
  }
}

function softClip(x: number, drive = 1.6): number {
  const denom = Math.tanh(drive);
  return denom > 0 ? Math.tanh(drive * x) / denom : x;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function expSweep(startHz: number, endHz: number, progress: number): number {
  const p = clamp(progress, 0, 1);
  return startHz * Math.pow(endHz / startHz, p);
}

/** Equal-power pan gains for pan in [-1 (left), +1 (right)]. */
function equalPowerPan(pan: number): [number, number] {
  const theta = ((clamp(pan, -1, 1) + 1) * 0.25) * Math.PI;
  return [Math.cos(theta), Math.sin(theta)];
}

/**
 * Remove DC offset, apply short edge de-click fades, and normalize peak amplitude
 * cleanly to targetPeak (linear, e.g. 0.85 ~ -1.4 dBFS).
 */
function finalizeStereoBuffers(
  left: Float64Array,
  right: Float64Array,
  targetPeak = 0.85,
  fadeInMs = 2.0,
  fadeOutMs = 6.0,
): void {
  const n = left.length;
  if (n === 0) return;

  // Remove DC offset per channel
  let sumL = 0;
  let sumR = 0;
  for (let i = 0; i < n; i++) {
    sumL += left[i] ?? 0;
    sumR += right[i] ?? 0;
  }
  const meanL = sumL / n;
  const meanR = sumR / n;

  const fadeInSamples = Math.min(n, Math.max(1, Math.round((fadeInMs / 1000) * SFX_SAMPLE_RATE)));
  const fadeOutSamples = Math.min(n, Math.max(1, Math.round((fadeOutMs / 1000) * SFX_SAMPLE_RATE)));

  let maxAbs = 0;
  for (let i = 0; i < n; i++) {
    let l = (left[i] ?? 0) - meanL;
    let r = (right[i] ?? 0) - meanR;

    if (i < fadeInSamples) {
      const g = i / fadeInSamples;
      l *= g;
      r *= g;
    }
    const rem = n - 1 - i;
    if (rem < fadeOutSamples) {
      const g = rem / fadeOutSamples;
      l *= g;
      r *= g;
    }

    left[i] = l;
    right[i] = r;
    const peak = Math.max(Math.abs(l), Math.abs(r));
    if (peak > maxAbs) maxAbs = peak;
  }

  if (maxAbs > 1e-9) {
    const scale = targetPeak / maxAbs;
    for (let i = 0; i < n; i++) {
      left[i] = clamp((left[i] ?? 0) * scale, -0.99, 0.99);
      right[i] = clamp((right[i] ?? 0) * scale, -0.99, 0.99);
    }
  }
}

/** Encode stereo float arrays in [-1, 1] into a canonical 48kHz 16-bit PCM WAV Buffer. */
export function encodeStereoPcm16Wav(
  left: Float64Array,
  right: Float64Array,
  sampleRate = SFX_SAMPLE_RATE,
): Buffer {
  const numFrames = Math.min(left.length, right.length);
  const blockAlign = SFX_CHANNELS * (SFX_BITS_PER_SAMPLE / 8);
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16); // PCM fmt chunk size
  buffer.writeUInt16LE(1, 20); // PCM format = 1
  buffer.writeUInt16LE(SFX_CHANNELS, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(SFX_BITS_PER_SAMPLE, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const lSample = Math.round(clamp(left[i] ?? 0, -1, 1) * 32767);
    const rSample = Math.round(clamp(right[i] ?? 0, -1, 1) * 32767);
    buffer.writeInt16LE(lSample, offset);
    buffer.writeInt16LE(rSample, offset + 2);
    offset += 4;
  }

  return buffer;
}

// ---------------------------------------------------------------------------
// Individual Sound Designers
// ---------------------------------------------------------------------------

function synthesizeWhooshFast(): [Float64Array, Float64Array] {
  const dur = SFX_SPECS.whoosh_fast.durationSec;
  const n = Math.round(dur * SFX_SAMPLE_RATE);
  const left = new Float64Array(n);
  const right = new Float64Array(n);

  const rngL = new XorShift32(0x13579bdf);
  const rngR = new XorShift32(0x2468ace1);
  const pinkL = new PinkNoise(rngL);
  const pinkR = new PinkNoise(rngR);
  const bpL = new StateVariableFilter();
  const bpR = new StateVariableFilter();
  const airFilter = new StateVariableFilter();

  const peakT = 0.14;
  for (let i = 0; i < n; i++) {
    const t = i / SFX_SAMPLE_RATE;
    const norm = t / dur;

    // Asymmetric fast-attack, crisp-tail envelope peaking at 0.14s
    const env =
      t < peakT
        ? Math.pow(t / peakT, 1.7)
        : Math.exp(-((t - peakT) / (dur - peakT)) * 4.4);

    // Filter cutoff sweeps sharply up to 4200Hz at 0.14s then drops cleanly
    const fc =
      t < peakT
        ? expSweep(220, 4200, t / peakT)
        : expSweep(4200, 520, (t - peakT) / (dur - peakT));
    const q = t < peakT ? lerp(1.1, 2.8, t / peakT) : lerp(2.8, 1.3, (t - peakT) / (dur - peakT));

    const srcL = pinkL.next() * 0.72 + rngL.nextBipolar() * 0.28;
    const srcR = pinkR.next() * 0.72 + rngR.nextBipolar() * 0.28;

    const mainL = bpL.process(srcL, fc, q).bp;
    const mainR = bpR.process(srcR, fc * 1.04, q).bp;

    // Crisp transient air snap centered at 0.14s
    const snapEnv = Math.exp(-Math.pow((t - peakT) / 0.014, 2));
    const airSnap = airFilter.process((srcL + srcR) * 0.5, 2900, 0.9).hp * snapEnv * 0.65;

    // Stereo whip pan from left (-0.65) through center at peakT to right (+0.65)
    const pan = lerp(-0.65, 0.65, Math.pow(norm, 0.85));
    const [gL, gR] = equalPowerPan(pan);

    const monoMix = (mainL + mainR) * 0.5;
    left[i] = softClip((monoMix * gL * 0.8 + mainL * 0.35 + airSnap * 0.9) * env, 1.5);
    right[i] = softClip((monoMix * gR * 0.8 + mainR * 0.35 + airSnap * 1.05) * env, 1.5);
  }

  finalizeStereoBuffers(left, right, 0.84, 2.0, 12.0);
  return [left, right];
}

function synthesizeWhooshHeavy(): [Float64Array, Float64Array] {
  const dur = SFX_SPECS.whoosh_heavy.durationSec;
  const n = Math.round(dur * SFX_SAMPLE_RATE);
  const left = new Float64Array(n);
  const right = new Float64Array(n);

  const rngL = new XorShift32(0x51a9c37d);
  const rngR = new XorShift32(0x98b4e113);
  const pinkL = new PinkNoise(rngL);
  const pinkR = new PinkNoise(rngR);
  const midL = new StateVariableFilter();
  const midR = new StateVariableFilter();
  const lowTurb = new StateVariableFilter();

  const peakT = 0.22;
  let subPhase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SFX_SAMPLE_RATE;
    const norm = t / dur;

    const env =
      t < peakT
        ? Math.pow(t / peakT, 1.55)
        : Math.exp(-((t - peakT) / (dur - peakT)) * 3.4);

    // Resonant low-mid body sweep
    const fc =
      t < peakT
        ? expSweep(85, 1450, t / peakT)
        : expSweep(1450, 130, (t - peakT) / (dur - peakT));
    const q = t < peakT ? lerp(1.4, 3.6, t / peakT) : lerp(3.6, 1.5, (t - peakT) / (dur - peakT));

    const srcL = pinkL.next() * 0.82 + rngL.nextBipolar() * 0.18;
    const srcR = pinkR.next() * 0.82 + rngR.nextBipolar() * 0.18;

    const bodyL = midL.process(srcL, fc, q).bp;
    const bodyR = midR.process(srcR, fc * 0.96, q).bp;
    const turb = lowTurb.process((srcL - srcR) * 0.5, 380, 0.8).lp;

    // Deep sub-tail swell peaking slightly after main transient
    const subFreq = expSweep(78, 36, Math.pow(norm, 0.9));
    subPhase += (2 * Math.PI * subFreq) / SFX_SAMPLE_RATE;
    const subEnv = Math.exp(-Math.pow((t - 0.25) / 0.16, 2)) * (1 - norm * 0.35);
    const sub = Math.sin(subPhase) * subEnv * 0.52;

    const pan = lerp(0.5, -0.5, norm);
    const [gL, gR] = equalPowerPan(pan);

    left[i] = softClip(((bodyL * gL + bodyL * 0.3 + turb * 0.25) * env) + sub, 2.0);
    right[i] = softClip(((bodyR * gR + bodyR * 0.3 - turb * 0.25) * env) + sub, 2.0);
  }

  finalizeStereoBuffers(left, right, 0.86, 3.0, 18.0);
  return [left, right];
}

function synthesizeImpactSubDrop(): [Float64Array, Float64Array] {
  const dur = SFX_SPECS.impact_sub_drop.durationSec;
  const n = Math.round(dur * SFX_SAMPLE_RATE);
  const left = new Float64Array(n);
  const right = new Float64Array(n);

  const rngL = new XorShift32(0x7f4a7c15);
  const rngR = new XorShift32(0x3c6ef372);
  const pinkL = new PinkNoise(rngL);
  const pinkR = new PinkNoise(rngR);
  const clickFilter = new StateVariableFilter();
  const debrisL = new StateVariableFilter();
  const debrisR = new StateVariableFilter();

  let subPhase = 0;
  let punchPhase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SFX_SAMPLE_RATE;
    const norm = t / dur;

    // Layer 1: Crisp transient click & chest punch (0..40ms)
    const clickEnv = Math.exp(-t / 0.0055);
    const clickNoise = clickFilter.process(rngL.nextBipolar(), 2600, 0.85).hp * clickEnv * 0.9;

    const punchFreq = expSweep(560, 95, clamp(t / 0.045, 0, 1));
    punchPhase += (2 * Math.PI * punchFreq) / SFX_SAMPLE_RATE;
    const punchEnv = Math.exp(-t / 0.028);
    const punch = Math.sin(punchPhase) * punchEnv * 0.75;

    // Layer 2: 120Hz -> 32Hz exponential sub-bass drop with warm saturation
    const subFreq = 32 + 88 * Math.exp(-t / 0.16);
    subPhase += (2 * Math.PI * subFreq) / SFX_SAMPLE_RATE;
    const subAttack = clamp(t / 0.006, 0, 1);
    const subDecay = Math.exp(-t / 0.34) * (1 - Math.pow(norm, 5));
    const rawSub = Math.sin(subPhase) + 0.22 * Math.sin(subPhase * 2);
    const sub = softClip(rawSub * subAttack * subDecay * 1.1, 2.3);

    // Layer 3: Wide low-passed air rumble tail
    const debrisEnv = clamp(t / 0.015, 0, 1) * Math.exp(-t / 0.24);
    const debrisCutoff = expSweep(1800, 190, Math.pow(norm, 0.7));
    const dL = debrisL.process(pinkL.next(), debrisCutoff, 1.0).lp * debrisEnv * 0.55;
    const dR = debrisR.process(pinkR.next(), debrisCutoff * 1.06, 1.0).lp * debrisEnv * 0.55;

    const core = sub + punch + clickNoise;
    left[i] = softClip(core + dL, 1.7);
    right[i] = softClip(core + dR, 1.7);
  }

  finalizeStereoBuffers(left, right, 0.89, 1.0, 22.0);
  return [left, right];
}

function synthesizeRiserTension(): [Float64Array, Float64Array] {
  const dur = SFX_SPECS.riser_tension.durationSec;
  const n = Math.round(dur * SFX_SAMPLE_RATE);
  const left = new Float64Array(n);
  const right = new Float64Array(n);

  const rngL = new XorShift32(0xdeadbeef);
  const rngR = new XorShift32(0xcafebabe);
  const pinkL = new PinkNoise(rngL);
  const pinkR = new PinkNoise(rngR);
  const sweepL = new StateVariableFilter();
  const sweepR = new StateVariableFilter();
  const droneFilter = new StateVariableFilter();

  let dronePhase1 = 0;
  let dronePhase2 = 0;
  let pulsePhase = 0;

  const cutoffStartT = dur - 0.025;

  for (let i = 0; i < n; i++) {
    const t = i / SFX_SAMPLE_RATE;
    const norm = t / dur;

    // Exponential tension swell into sudden hard cutoff right before end
    let env = Math.pow(norm, 1.85);
    if (t > cutoffStartT) {
      env *= Math.max(0, 1 - (t - cutoffStartT) / 0.025);
    }

    // Accelerating rhythmic gate pulse (4 Hz -> 22 Hz)
    const pulseRate = expSweep(4.0, 22.0, norm);
    pulsePhase += (2 * Math.PI * pulseRate) / SFX_SAMPLE_RATE;
    const pulseMod = 0.62 + 0.38 * Math.sin(pulsePhase);

    // Rising resonant bandpass noise sweep (140 Hz -> 5600 Hz)
    const fc = expSweep(140, 5600, Math.pow(norm, 1.15));
    const q = lerp(1.3, 5.2, norm);

    const nL = pinkL.next() * 0.65 + rngL.nextBipolar() * 0.35;
    const nR = pinkR.next() * 0.65 + rngR.nextBipolar() * 0.35;

    const sL = sweepL.process(nL, fc, q).bp;
    const sR = sweepR.process(nR, fc * 1.03, q).bp;

    // Dark gritty rising sub-harmonic texture (not a pure cheesy sine)
    const f1 = expSweep(55, 185, norm);
    const f2 = f1 * 1.008;
    dronePhase1 += (2 * Math.PI * f1) / SFX_SAMPLE_RATE;
    dronePhase2 += (2 * Math.PI * f2) / SFX_SAMPLE_RATE;
    // Band-limited saw approximation via odd+even soft-clipped harmonics
    const rawDrone =
      Math.tanh(2.4 * Math.sin(dronePhase1)) * 0.6 +
      Math.tanh(2.4 * Math.sin(dronePhase2 + 0.4)) * 0.4;
    const drone = droneFilter.process(rawDrone, expSweep(160, 1200, norm), 1.6).lp * 0.36;

    // Stereo width expands as tension peaks
    const stereoSpread = lerp(0.25, 1.0, norm);
    const mid = (sL + sR) * 0.5;
    const side = (sL - sR) * 0.5 * stereoSpread;

    left[i] = softClip((mid + side + drone) * pulseMod * env, 1.8);
    right[i] = softClip((mid - side + drone) * pulseMod * env, 1.8);
  }

  finalizeStereoBuffers(left, right, 0.83, 8.0, 6.0);
  return [left, right];
}

function synthesizeGlitchBurst(): [Float64Array, Float64Array] {
  const dur = SFX_SPECS.glitch_burst.durationSec;
  const n = Math.round(dur * SFX_SAMPLE_RATE);
  const left = new Float64Array(n);
  const right = new Float64Array(n);

  const rng = new XorShift32(0x42a19e5f);
  const bpL = new StateVariableFilter();
  const bpR = new StateVariableFilter();

  // Micro-chop gate schedule (6 slices across 0.28s)
  const sliceCount = 7;
  const sliceLen = Math.floor(n / sliceCount);
  const sliceActive = [1, 0.15, 1, 0.85, 0.1, 1, 0.45];
  const sliceHoldSteps = [8, 22, 5, 16, 32, 11, 24];
  const sliceBandHz = [2400, 900, 4600, 1500, 680, 3400, 1900];

  let holdL = 0;
  let holdR = 0;
  let counterL = 0;
  let counterR = 0;
  let carrierPhase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SFX_SAMPLE_RATE;
    const norm = t / dur;
    const sliceIdx = Math.min(sliceCount - 1, Math.floor(i / Math.max(1, sliceLen)));
    const gate = sliceActive[sliceIdx] ?? 0.5;
    const holdStep = sliceHoldSteps[sliceIdx] ?? 10;
    const bandHz = sliceBandHz[sliceIdx] ?? 2200;

    // Sample-and-hold decimation (authentic digital bitcrush texture)
    if (counterL <= 0) {
      const raw = rng.nextBipolar();
      // 4-bit quantization
      holdL = Math.round(raw * 7) / 7;
      counterL = holdStep;
    }
    counterL--;

    if (counterR <= 0) {
      const raw = rng.nextBipolar();
      holdR = Math.round(raw * 7) / 7;
      counterR = Math.max(3, Math.round(holdStep * 1.35));
    }
    counterR--;

    // Brief gritty FM static modulation (noisy, not melodic)
    carrierPhase += (2 * Math.PI * (320 + holdL * 950)) / SFX_SAMPLE_RATE;
    const fmNoise = Math.sin(carrierPhase) * 0.28;

    const env = Math.exp(-norm * 1.45) * gate;
    const filtL = bpL.process(holdL * 0.8 + fmNoise, bandHz, 1.4).bp;
    const filtR = bpR.process(holdR * 0.8 - fmNoise, bandHz * 1.18, 1.4).bp;

    // Alternate stereo contrast on odd slices
    const polarity = sliceIdx % 2 === 0 ? 1 : -1;
    left[i] = softClip((filtL + holdL * 0.22) * env, 2.2);
    right[i] = softClip((filtR * polarity + holdR * 0.22) * env, 2.2);
  }

  finalizeStereoBuffers(left, right, 0.82, 1.0, 8.0);
  return [left, right];
}

function synthesizeUiPop(): [Float64Array, Float64Array] {
  const dur = SFX_SPECS.ui_pop.durationSec;
  const n = Math.round(dur * SFX_SAMPLE_RATE);
  const left = new Float64Array(n);
  const right = new Float64Array(n);

  const rng = new XorShift32(0x88112233);
  const airFilter = new StateVariableFilter();
  const bodyFilter = new StateVariableFilter();

  let popPhase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SFX_SAMPLE_RATE;

    // Fast organic cavity pop (peaks right at ~10ms, rapidly damped in ~38ms)
    const attack = clamp(t / 0.008, 0, 1);
    const freq = 155 + 310 * Math.exp(-t / 0.012);
    popPhase += (2 * Math.PI * freq) / SFX_SAMPLE_RATE;
    const bodyEnv = attack * Math.exp(-Math.max(0, t - 0.006) / 0.019);
    const body = bodyFilter.process(Math.sin(popPhase), 950, 0.9).lp * bodyEnv;

    // Short filtered air-puff click transient centered at 0.010s
    const airEnv = Math.exp(-Math.pow((t - 0.01) / 0.006, 2));
    const airL = airFilter.process(rng.nextBipolar(), 2200, 1.4).bp * airEnv * 0.45;
    const airR = airFilter.process(rng.nextBipolar(), 2350, 1.4).bp * airEnv * 0.45;

    left[i] = softClip(body * 0.95 + airL, 1.4);
    right[i] = softClip(body * 0.92 + airR, 1.4);
  }

  finalizeStereoBuffers(left, right, 0.78, 0.8, 10.0);
  return [left, right];
}

/** Synthesize one CC0 editorial gaming SFX into a complete 48kHz stereo 16-bit WAV Buffer. */
export function generateSfxWavBuffer(kind: SfxKind): Buffer {
  let stereo: [Float64Array, Float64Array];
  switch (kind) {
    case "whoosh_fast":
      stereo = synthesizeWhooshFast();
      break;
    case "whoosh_heavy":
      stereo = synthesizeWhooshHeavy();
      break;
    case "impact_sub_drop":
      stereo = synthesizeImpactSubDrop();
      break;
    case "riser_tension":
      stereo = synthesizeRiserTension();
      break;
    case "glitch_burst":
      stereo = synthesizeGlitchBurst();
      break;
    case "ui_pop":
      stereo = synthesizeUiPop();
      break;
  }
  return encodeStereoPcm16Wav(stereo[0], stereo[1], SFX_SAMPLE_RATE);
}

/**
 * Ensure all 6 bundled CC0 editorial gaming SFX WAV files exist inside `sfxDir`.
 * Generates any missing (or empty) WAV file deterministically via pure TypeScript DSP.
 */
export async function ensureBundledSfxAssets(
  sfxDir: string,
  options: { overwrite?: boolean } = {},
): Promise<Record<SfxKind, string>> {
  mkdirSync(sfxDir, { recursive: true });
  const overwrite = options.overwrite ?? false;

  const result = {} as Record<SfxKind, string>;
  for (const kind of SFX_KINDS) {
    const spec = SFX_SPECS[kind];
    const filePath = path.join(sfxDir, spec.filename);
    const needsWrite =
      overwrite || !existsSync(filePath) || statSync(filePath).size <= 44;

    if (needsWrite) {
      const wavBuffer = generateSfxWavBuffer(kind);
      writeFileSync(filePath, wavBuffer);
    }
    result[kind] = filePath;
  }
  return result;
}
