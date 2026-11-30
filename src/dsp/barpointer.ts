/**
 * Bar-pointer tracker: online Bayesian filtering of (tempo, position in the
 * 8-count cycle) — Whiteley, Cemgil & Godsill 2006; state space after Krebs,
 * Böck & Widmer 2015 (positions per cycle proportional to the cycle length, so
 * the pointer advances exactly one position per frame).
 *
 * Hidden state: tempo index i (cycle length M_i frames) and position p in
 * [0, M_i). Each frame p -> p + 1; at beat boundaries the probability mass may
 * move to a neighbouring tempo (prob ∝ exp(-λ |M_j / M_i - 1|)), so tempo changes
 * are smooth and tied to the beat. Observation: the onset detection function o;
 * the likelihood of position φ is exp(κ · o · T(φ)), T = the salsa skeleton
 * template (zero mean), i.e. the template is the observation model inside the
 * tracker instead of a separate correlation step.
 *
 * Ambiguities (on-beat vs "&", count 1 vs 5, tempo vs half tempo) stay as several
 * modes of the posterior instead of turning into jumps.
 */

export interface BarPointerOptions {
  /** Frames per second of the ODF. */
  fps: number;
  /** Tempo range, BPM: [bpmLo, bpmHi). */
  bpmLo: number;
  bpmHi: number;
  /** Beats per cycle. */
  beats: number;
  /** Relative tempo grid step (0.01 = 1 %). */
  tempoStep: number;
  /** Tempo transition sharpness (Krebs 2015 uses λ ≈ 100). */
  lambda: number;
  /** Max tempo-index jump at a beat boundary. */
  maxJump: number;
  /** Observation weight. */
  kappa: number;
}

export const DEFAULT_BARPOINTER: Omit<BarPointerOptions, 'fps' | 'bpmLo' | 'bpmHi'> = {
  beats: 8,
  tempoStep: 0.005,
  lambda: 100,
  maxJump: 3,
  kappa: 1.2,
};

export interface BarPointerEstimate {
  bpm: number;
  /** Cycle phase 0..1 (0 = count 1) at the last frame. */
  phase: number;
  /** Concentration of the posterior at beat level (0..1): is the beat grid clear? */
  beatR: number;
  /** Share of the mass on the chosen count-1 beat (1/8 = no idea, 1 = certain). */
  cycleR: number;
  /** Share of probability mass on the best tempo ±1 step. */
  tempoMass: number;
}

export class BarPointer {
  readonly M: Int32Array;
  readonly start: Int32Array;
  readonly states: number;
  private p: Float64Array;
  private q: Float64Array;
  /** Template value per state. */
  private readonly T: Float32Array;
  /** Beat boundary flags per state (the position after which a new beat starts). */
  private readonly beatIdx: Int16Array;
  /** Transition weights from tempo i to i + d, d = -maxJump..maxJump. */
  private readonly trans: Float64Array;
  private readonly cosC: Float32Array;
  private readonly sinC: Float32Array;
  private readonly cosB: Float32Array;
  private readonly sinB: Float32Array;
  readonly opt: BarPointerOptions;

  constructor(template: Float32Array, opt: Partial<BarPointerOptions> & Pick<BarPointerOptions, 'fps' | 'bpmLo' | 'bpmHi'>) {
    this.opt = { ...DEFAULT_BARPOINTER, ...opt };
    const o = this.opt;
    const Ms: number[] = [];
    for (let bpm = o.bpmLo; bpm < o.bpmHi; bpm *= 1 + o.tempoStep) {
      const m = Math.round(((o.beats * 60) / bpm) * o.fps);
      if (!Ms.includes(m)) Ms.push(m);
    }
    Ms.sort((a, b) => b - a); // slow -> fast
    this.M = Int32Array.from(Ms);
    this.start = new Int32Array(Ms.length + 1);
    for (let i = 0; i < Ms.length; i++) this.start[i + 1] = this.start[i] + Ms[i];
    this.states = this.start[Ms.length];
    this.p = new Float64Array(this.states).fill(1 / this.states);
    this.q = new Float64Array(this.states);
    this.T = new Float32Array(this.states);
    this.beatIdx = new Int16Array(this.states).fill(-1);
    this.cosC = new Float32Array(this.states);
    this.sinC = new Float32Array(this.states);
    this.cosB = new Float32Array(this.states);
    this.sinB = new Float32Array(this.states);
    const B = template.length;
    for (let i = 0; i < Ms.length; i++) {
      const M = Ms[i];
      for (let pos = 0; pos < M; pos++) {
        const s = this.start[i] + pos;
        const phi = pos / M;
        const x = phi * B;
        const k = Math.floor(x);
        const f = x - k;
        this.T[s] = template[k % B] * (1 - f) + template[(k + 1) % B] * f;
        this.cosC[s] = Math.cos(2 * Math.PI * phi);
        this.sinC[s] = Math.sin(2 * Math.PI * phi);
        this.cosB[s] = Math.cos(2 * Math.PI * o.beats * phi);
        this.sinB[s] = Math.sin(2 * Math.PI * o.beats * phi);
      }
      // pos is the last frame of beat k when the next position starts beat k+1.
      for (let k = 1; k <= o.beats; k++) {
        const first = k === o.beats ? 0 : this.beatStart(i, k);
        const last = (first - 1 + M) % M;
        this.beatIdx[this.start[i] + last] = k % o.beats;
      }
    }
    const J = o.maxJump;
    this.trans = new Float64Array(Ms.length * (2 * J + 1));
    for (let i = 0; i < Ms.length; i++) {
      let sum = 0;
      for (let d = -J; d <= J; d++) {
        const j = i + d;
        const w = j < 0 || j >= Ms.length ? 0 : Math.exp(-o.lambda * Math.abs(Ms[j] / Ms[i] - 1));
        this.trans[i * (2 * J + 1) + d + J] = w;
        sum += w;
      }
      for (let d = 0; d <= 2 * J; d++) this.trans[i * (2 * J + 1) + d] /= sum;
    }
  }

  private beatStart(i: number, k: number): number {
    return Math.round((k * this.M[i]) / this.opt.beats) % this.M[i];
  }

  reset(): void {
    this.p.fill(1 / this.states);
  }

  /** Advance one frame and weight by the observation `odf` (normalised, ≥ 0). */
  step(odf: number): void {
    const { M, start, p, q, opt } = this;
    const J = opt.maxJump;
    const W = 2 * J + 1;
    q.fill(0);
    for (let i = 0; i < M.length; i++) {
      const s0 = start[i];
      const m = M[i];
      for (let pos = 0; pos < m; pos++) {
        const mass = p[s0 + pos];
        if (mass === 0) continue;
        const k = this.beatIdx[s0 + pos];
        if (k < 0) {
          q[s0 + (pos + 1 === m ? 0 : pos + 1)] += mass;
          continue;
        }
        // Beat boundary: the next beat may start at a neighbouring tempo.
        for (let d = -J; d <= J; d++) {
          const w = this.trans[i * W + d + J];
          if (w === 0) continue;
          const j = i + d;
          q[start[j] + this.beatStart(j, k)] += mass * w;
        }
      }
    }
    const kx = opt.kappa * Math.min(odf, 6);
    let sum = 0;
    for (let s = 0; s < this.states; s++) {
      const v = q[s] * Math.exp(kx * this.T[s]);
      q[s] = v;
      sum += v;
    }
    // Normalise and keep a small floor so a wrong mode can recover.
    const floor = 1e-9 / this.states;
    const inv = 1 / (sum || 1);
    for (let s = 0; s < this.states; s++) q[s] = q[s] * inv + floor;
    this.p = q;
    this.q = p;
  }

  estimate(): BarPointerEstimate {
    const { M, start, p, opt } = this;
    const tm = new Float64Array(M.length);
    let cr = 0;
    let ci = 0;
    let br = 0;
    let bi = 0;
    for (let i = 0; i < M.length; i++) {
      let s = 0;
      for (let st = start[i]; st < start[i + 1]; st++) {
        const m = p[st];
        s += m;
        cr += m * this.cosC[st];
        ci += m * this.sinC[st];
        br += m * this.cosB[st];
        bi += m * this.sinB[st];
      }
      tm[i] = s;
    }
    let best = 0;
    for (let i = 1; i < M.length; i++) if (tm[i] > tm[best]) best = i;
    // Tempo: mass-weighted mean cycle length around the mode.
    let wsum = 0;
    let msum = 0;
    for (let i = Math.max(0, best - 2); i <= Math.min(M.length - 1, best + 2); i++) {
      wsum += tm[i];
      msum += tm[i] * M[i];
    }
    const Mbar = msum / (wsum || 1);
    let near = 0;
    for (let i = Math.max(0, best - 1); i <= Math.min(M.length - 1, best + 1); i++) near += tm[i];
    // Phase within the beat: circular mean at beat level (precise). Which beat is
    // count 1: the beat slot with the most mass (MAP). A circular mean over the
    // cycle would average the "1" and "5" modes of a bar-periodic pattern into noise.
    void cr;
    void ci;
    const nb = opt.beats;
    const beat = Math.atan2(bi, br) / (2 * Math.PI) / nb;
    const slot = new Float64Array(nb);
    for (let i = 0; i < M.length; i++) {
      const m = M[i];
      for (let pos = 0; pos < m; pos++) {
        let k = Math.round((pos / m - beat) * nb) % nb;
        if (k < 0) k += nb;
        slot[k] += p[start[i] + pos];
      }
    }
    let kBest = 0;
    let total = 0;
    for (let k = 0; k < nb; k++) {
      total += slot[k];
      if (slot[k] > slot[kBest]) kBest = k;
    }
    let phase = beat + kBest / nb;
    phase -= Math.floor(phase);
    return {
      bpm: ((opt.beats * 60) / Mbar) * opt.fps,
      phase,
      beatR: Math.hypot(br, bi),
      cycleR: slot[kBest] / (total || 1),
      tempoMass: near,
    };
  }
}
