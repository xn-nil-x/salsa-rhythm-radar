/**
 * Beat-tracking metrics against annotations (online tracker, causal clock).
 * Predicted beats are read from the clock snapshots: within each snapshot
 * interval the clock of that snapshot places the beats it would show.
 */
import type { Stability } from './audio';

export interface Ann {
  t: number;
  /** Position in the 4-beat bar, 1 = downbeat. */
  pos: number;
}

export interface BeatScores {
  /** Share of annotated beats with a predicted beat within 17.5 % of the inter-beat interval. */
  beatAcc: number;
  /** Share where the predicted beat sits on the half-beat ("&") instead. */
  offbeat: number;
  /** Among correctly placed beats: share whose bar position (count 1 / 5 vs annotated 1) matches. */
  downbeatAcc: number;
  /** Longest continuous run of correct beats, as a share of evaluated beats (CMLt-like). */
  longestRun: number;
  /** Median |tempo error| while locked, %. */
  tempoErrPct: number;
  /** Median |timing error| of the correct beats, ms. */
  medErrMs: number;
  evaluated: number;
}

export function predictedBeats(st: Stability): Array<{ t: number; k: number; offset: number }> {
  const out: Array<{ t: number; k: number; offset: number }> = [];
  const g = st.grid;
  for (let i = 0; i + 1 < g.length; i++) {
    const a = g[i];
    if (!a.locked) continue;
    const t1 = g[i + 1].t;
    const b1 = a.beats + ((t1 - a.t) * a.bpm) / 60;
    for (let k = Math.ceil(a.beats); k < b1; k++) out.push({ t: a.t + ((k - a.beats) * 60) / a.bpm, k, offset: a.offset });
  }
  return out;
}

/** `shift` is added to annotation times (per-track alignment correction). */
export function scoreBeats(st: Stability, ann: Ann[], skip = 10, shift = 0): BeatScores {
  const pred = predictedBeats(st);
  const A = ann.map((a) => ({ t: a.t + shift, pos: a.pos })).filter((a) => a.t >= skip && a.t <= st.seconds - 1);
  let ok = 0;
  let off = 0;
  let down = 0;
  let run = 0;
  let best = 0;
  const errs: number[] = [];
  const tempoErr: number[] = [];
  let j = 0;
  for (let i = 0; i < A.length; i++) {
    const a = A[i];
    const ibi = (i + 1 < A.length ? A[i + 1].t : a.t) - (i > 0 ? A[i - 1].t : a.t);
    const period = ibi > 0 ? (i > 0 && i + 1 < A.length ? ibi / 2 : ibi) : 0.33;
    const tol = 0.175 * period;
    while (j + 1 < pred.length && pred[j + 1].t <= a.t) j++;
    let near = pred[j];
    if (j + 1 < pred.length && (!near || Math.abs(pred[j + 1].t - a.t) < Math.abs(near.t - a.t))) near = pred[j + 1];
    if (!near) {
      run = 0;
      continue;
    }
    const d = near.t - a.t;
    if (Math.abs(d) <= tol) {
      ok++;
      run++;
      best = Math.max(best, run);
      errs.push(Math.abs(d) * 1000);
      // Bar position: counts 1 and 5 of the 8-count are bar downbeats.
      const cyc = (((near.k + Math.round(near.offset)) % 4) + 4) % 4;
      if (cyc === a.pos - 1) down++;
    } else {
      run = 0;
      if (Math.abs(Math.abs(d) - period / 2) <= tol) off++;
    }
  }
  for (let i = 0; i + 1 < st.grid.length; i++) {
    const g = st.grid[i];
    if (!g.locked || g.t < skip) continue;
    // Annotated local tempo at g.t
    let k = A.findIndex((a) => a.t > g.t);
    if (k <= 0 || k >= A.length) continue;
    const ibi = A[k].t - A[k - 1].t;
    tempoErr.push(Math.abs(g.bpm / (60 / ibi) - 1) * 100);
  }
  const med = (v: number[]) => (v.length ? [...v].sort((x, y) => x - y)[v.length >> 1] : NaN);
  const n = Math.max(1, A.length);
  return {
    beatAcc: ok / n,
    offbeat: off / n,
    downbeatAcc: ok ? down / ok : NaN,
    longestRun: best / n,
    tempoErrPct: med(tempoErr),
    medErrMs: med(errs),
    evaluated: A.length,
  };
}

export interface MarkScores {
  /** Share of marks with a predicted beat within 17.5 % of a quarter-note period. */
  hit: number;
  /** Among hits: the mark falls on our count 1, 3, 5 or 7 (the half-note pulse of the 8-count). */
  parity: number;
  /** Share of marks that fall on our "&" (half a quarter-note away from a predicted beat). */
  offbeat: number;
  longestRun: number;
  tempoErrPct: number;
  medErrMs: number;
  evaluated: number;
}

/** Marks on the half-note level (salsa in cut time: counts 1, 3, 5, 7), e.g. the Zenodo "Salsa" dataset. */
export function scoreHalfNoteMarks(st: Stability, marks: number[], skip = 10): MarkScores {
  const pred = predictedBeats(st);
  const A = marks.filter((t) => t >= skip && t <= st.seconds - 0.5);
  let hit = 0;
  let par = 0;
  let off = 0;
  let run = 0;
  let best = 0;
  const errs: number[] = [];
  const tempoErr: number[] = [];
  let j = 0;
  for (let i = 0; i < A.length; i++) {
    const t = A[i];
    const nb = marks.findIndex((m) => m > t);
    const half = nb > 0 ? marks[nb] - t : 0.66;
    const q = half / 2;
    const tol = 0.175 * q;
    while (j + 1 < pred.length && pred[j + 1].t <= t) j++;
    let near = pred[j];
    if (j + 1 < pred.length && (!near || Math.abs(pred[j + 1].t - t) < Math.abs(near.t - t))) near = pred[j + 1];
    if (!near) {
      run = 0;
      continue;
    }
    const d = near.t - t;
    if (Math.abs(d) <= tol) {
      hit++;
      run++;
      best = Math.max(best, run);
      errs.push(Math.abs(d) * 1000);
      if ((((near.k + Math.round(near.offset)) % 2) + 2) % 2 === 0) par++;
    } else {
      run = 0;
      if (Math.abs(Math.abs(d) - q / 2) <= tol) off++;
    }
  }
  for (const g of st.grid) {
    if (!g.locked || g.t < skip) continue;
    const k = marks.findIndex((m) => m > g.t);
    if (k <= 0) continue;
    tempoErr.push(Math.abs(g.bpm / (120 / (marks[k] - marks[k - 1])) - 1) * 100);
  }
  const med = (v: number[]) => (v.length ? [...v].sort((x, y) => x - y)[v.length >> 1] : NaN);
  const n = Math.max(1, A.length);
  return { hit: hit / n, parity: hit ? par / hit : NaN, offbeat: off / n, longestRun: best / n, tempoErrPct: med(tempoErr), medErrMs: med(errs), evaluated: A.length };
}
