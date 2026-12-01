import { FeatureExtractor } from '../../src/dsp/features';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

export function pairs(audioDir: string, annDir: string): Array<{ name: string; audio: string; ann: string }> {
  const audio = readdirSync(audioDir).filter((f) => /\.(m4a|mp3|wav|aiff?|flac)$/i.test(f));
  const out: Array<{ name: string; audio: string; ann: string }> = [];
  for (const a of readdirSync(annDir).filter((f) => f.endsWith('.csv'))) {
    const key = norm(a.replace(/\.csv$/, ''));
    const m = audio.find((f) => norm(f.replace(/\.[^.]+$/, '')) === key);
    if (m) out.push({ name: a.replace(/\.csv$/, ''), audio: join(audioDir, m), ann: join(annDir, a) });
  }
  return out;
}

export function readAnn(path: string): Array<{ t: number; pos: number }> {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.split(','))
    .filter((c) => c.length >= 2 && Number.isFinite(parseFloat(c[0])))
    .map((c) => ({ t: parseFloat(c[0]), pos: parseInt(c[1], 10) }));
}


export interface Alignment {
  /** Consistency of the eighth-note phase over 20 s windows (1 = same everywhere). */
  R: number;
  /** Max deviation of a window from the common phase, beats (mod ½). */
  dev: number;
  /** Common eighth-grid phase of the onsets relative to the annotated beats, beats (−¼..¼). */
  phase: number;
  /** Shift to add to the annotation times so they sit on the onsets, seconds. */
  shiftSec: number;
  windows: number;
}

/** Onset envelope (3-band flux) at hop 256 and an interpolating reader. */
export function onsetReader(samples: Float32Array, sr: number): (t: number) => number {
  const hop = 256;
  const fe = new FeatureExtractor(sr, 1024, 'bands3');
  const frame = new Float32Array(1024);
  const odf: number[] = [];
  for (let i = 0; i + 1024 <= samples.length; i += hop) {
    frame.set(samples.subarray(i, i + 1024));
    odf.push(fe.process(frame).odf);
  }
  return (t: number) => {
    const x = (t * sr - 512) / hop;
    const k = Math.floor(x);
    const f = x - k;
    if (k < 0 || k + 1 >= odf.length) return 0;
    return odf[k] * (1 - f) + odf[k + 1] * f;
  };
}

/**
 * Do the annotations belong to this recording? Fold the onsets on the annotated
 * beats in 20 s windows and compare the eighth-note-grid phase between windows
 * (insensitive to accents moving between the beat and the "&").
 */
export function alignment(at: (t: number) => number, beats: number[]): Alignment {
  const B = 24;
  const win: number[] = [];
  for (let w0 = beats[0]; w0 < beats[beats.length - 1]; w0 += 20) {
    const v = new Float64Array(B);
    let n = 0;
    for (let j = 0; j + 1 < beats.length; j++) {
      if (beats[j] < w0 || beats[j] >= w0 + 20) continue;
      const d = beats[j + 1] - beats[j];
      for (let k = 0; k < B; k++) v[k] += at(beats[j] + (k / B) * d);
      n++;
    }
    if (n < 20) continue;
    const mean = v.reduce((x, y) => x + y, 0) / B;
    let re = 0;
    let im = 0;
    for (let k = 0; k < B; k++) {
      const w = Math.max(0, v[k] - mean);
      re += w * Math.cos((4 * Math.PI * k) / B);
      im += w * Math.sin((4 * Math.PI * k) / B);
    }
    win.push(Math.atan2(im, re) / (4 * Math.PI));
  }
  let cr = 0;
  let ci = 0;
  for (const ph of win) {
    cr += Math.cos(4 * Math.PI * ph);
    ci += Math.sin(4 * Math.PI * ph);
  }
  const R = Math.hypot(cr, ci) / Math.max(1, win.length);
  const phase = Math.atan2(ci, cr) / (4 * Math.PI);
  const dev = Math.max(0, ...win.map((ph) => Math.abs(((ph - phase + 0.75) % 0.5) - 0.25)));
  const ibis = beats.slice(1).map((b, i) => b - beats[i]).sort((x, y) => x - y);
  const ibi = ibis[ibis.length >> 1] ?? 0.33;
  return { R, dev, phase, shiftSec: phase * ibi, windows: win.length };
}

export function verdictOf(a: Alignment, dur: number, last: number): 'match' | 'mostly' | 'mismatch' | 'version' {
  if (dur < last) return 'version';
  if (a.R > 0.9 && a.dev < 0.08) return 'match';
  if (a.R > 0.75) return 'mostly';
  return 'mismatch';
}
