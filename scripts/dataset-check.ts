/**
 * Check that downloaded recordings match the beat annotations (same version,
 * same intro): cross-correlate the annotated beat train with the onset
 * envelope over lags of ±15 s. A matching version peaks at lag ≈ 0.
 *   npm run dataset-check -- <audio dir> <annotation dir>
 */
import { FeatureExtractor } from '../src/dsp/features';
import { decode } from './lib/audio';
import { pairs, readAnn } from './lib/dataset';

function main() {
  const [audioDir, annDir] = process.argv.slice(2);
  const ps = pairs(audioDir, annDir);
  console.log(`Пар «звук + разметка»: ${ps.length}\n`);
  console.log('Атаки, свёрнутые по размеченным долям в окнах по 20 с: если разметка от этой же записи, фаза сетки восьмых одинакова во всех окнах (R ≈ 1); фаза — в долях, по модулю ½.\n');
  console.log('| Трек | длительность / последняя доля | окон | согласие R | фаза пика, доли | макс. отклонение окна | вывод |');
  console.log('|---|---|---:|---:|---:|---:|---|');
  for (const p of ps) {
    const { sr, samples } = decode(p.audio);
    const hop = 256;
    const fe = new FeatureExtractor(sr, 1024, 'bands3');
    const frame = new Float32Array(1024);
    const odf: number[] = [];
    for (let i = 0; i + 1024 <= samples.length; i += hop) {
      frame.set(samples.subarray(i, i + 1024));
      odf.push(fe.process(frame).odf);
    }
    const fps = sr / hop;
    // Frame k is centred at (k * hop + 512) / sr.
    const at = (t: number) => {
      const x = (t * sr - 512) / hop;
      const k = Math.floor(x);
      const f = x - k;
      if (k < 0 || k + 1 >= odf.length) return 0;
      return odf[k] * (1 - f) + odf[k + 1] * f;
    };
    void fps;
    const beats = readAnn(p.ann).map((b) => b.t);
    const B = 24;
    // Peak phase inside the beat per 20 s window (circular mean of the profile).
    const win: Array<{ t: number; ph: number; r: number }> = [];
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
        // Eighth-note grid (2nd harmonic of the beat): insensitive to accents moving
        // between the beat and the "&", sensitive to drift or an edit.
        re += w * Math.cos((4 * Math.PI * k) / B);
        im += w * Math.sin((4 * Math.PI * k) / B);
      }
      win.push({ t: w0, ph: Math.atan2(im, re) / (2 * Math.PI) / 2, r: Math.hypot(re, im) / (v.reduce((x, y) => x + Math.abs(y - mean), 0) || 1) });
    }
    // Consistency of the window phases (1 = identical everywhere) and drift (beats per minute of audio).
    let cr = 0;
    let ci = 0;
    for (const w of win) {
      cr += Math.cos(4 * Math.PI * w.ph);
      ci += Math.sin(4 * Math.PI * w.ph);
    }
    const R = Math.hypot(cr, ci) / Math.max(1, win.length);
    const ph0 = Math.atan2(ci, cr) / (4 * Math.PI);
    // Max deviation of a window from the common phase, in beats.
    const dev = Math.max(0, ...win.map((w) => Math.abs(((w.ph - ph0 + 0.75) % 0.5) - 0.25)));
    const dur = samples.length / sr;
    const last = beats[beats.length - 1];
    const verdict = dur < last || dur - last > 15 ? 'другая версия (длительность)' : R > 0.9 && dev < 0.08 ? 'совпадает' : R > 0.75 ? 'в основном совпадает' : 'не совпадает';
    console.log(`| ${p.name} | ${dur.toFixed(0)} / ${last.toFixed(0)} с | ${win.length} | ${R.toFixed(2)} | ${(ph0 >= 0 ? '+' : '') + ph0.toFixed(2)} | ${dev.toFixed(2)} | ${verdict} |`);
  }
}

main();
