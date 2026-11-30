/**
 * Compare onset functions, hop sizes and trackers on synthetic signals (with
 * ground truth) and on real recordings (stability, no ground truth).
 *   npm run compare -- [audio files...] [--seconds 120]
 * Real recordings may carry beat annotations: "<name>.csv" next to the audio
 * (time,beat-in-bar per line, as in the Salsa-dataset), or the dataset folder
 * via --ann <dir>. With annotations, beat F-measure (±70 ms) and the share of
 * time the grid is within ±70 ms of the annotation are reported too.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ALGORITHM_VERSION, type EngineSettings } from '../src/audio/analysis-engine';
import { renderRhythm, type SynthLayer } from '../src/audio/synth';
import { getPattern } from '../src/rhythm/library';
import { wrapHalf } from '../src/util/math';
import { analyzeSamples, decode, type Stability } from './analyze-file';

type Cfg = Pick<EngineSettings, 'odf' | 'hopMode' | 'tracker'>;
const CONFIGS: Cfg[] = [];
for (const tracker of ['fold', 'barpointer'] as const)
  for (const odf of ['bands3', 'logfilt', 'superflux'] as const)
    for (const hopMode of ['normal', 'fine'] as const) CONFIGS.push({ odf, hopMode, tracker });
const name = (c: Cfg) => `${c.tracker === 'fold' ? 'свёртка' : 'bar-pointer'} · ${c.odf} · ${c.hopMode === 'fine' ? '5,8 мс' : '11,6 мс'}`;

const argv = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};
const seconds = Number(opt('--seconds', '0'));
const annDir = opt('--ann', '');
const only = opt('--only', '');
const VALUED = ['--seconds', '--ann', '--only'];
const files = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.includes(argv[i - 1])));
const configs = only ? CONFIGS.filter((c) => name(c).includes(only)) : CONFIGS;

// ---------------------------------------------------------------- synthetic
const SR = 44100;
const L = (id: string, gain = 1): SynthLayer => ({ pattern: getPattern(id)!, gain });
const FULL = [L('son-clave-3-2'), L('conga-tumbao-basic'), L('bass-tumbao'), L('campana-bongo-bell', 0.7), L('piano-montuno-generic', 0.6)];
const SYN = [
  { name: 'ансамбль 180', bpm: 180, layers: FULL },
  { name: 'джиттер 8 мс, шум', bpm: 180, layers: FULL, jitterMs: 8, dropProb: 0.15, noiseDb: -30 },
  { name: 'только клаве 160', bpm: 160, layers: [L('son-clave-3-2')] },
];

function synthRun(c: Cfg, s: (typeof SYN)[number]) {
  const start = 0.37;
  const r = renderRhythm({ sampleRate: SR, bpm: s.bpm, cycles: Math.ceil((30 * s.bpm) / 480), clave: '3-2', layers: s.layers, startOffset: start, jitterMs: s.jitterMs, dropProb: s.dropProb, noiseDb: s.noiseDb, seed: 7 });
  const st = analyzeSamples(r.samples, SR, c);
  // Ground truth: beat b at start + b * 60 / bpm, count 1 at b = 0 mod 8.
  const errs: number[] = [];
  let dbOk = 0;
  let n = 0;
  for (const g of st.grid) {
    if (!g.locked || g.t < (st.lockT ?? 1e9) + 3) continue;
    const trueBeats = ((g.t - start) * r.bpm) / 60;
    errs.push(Math.abs(wrapHalf(g.beats - trueBeats)) * (60000 / r.bpm));
    const k = Math.round(g.beats + g.offset - trueBeats);
    if (((k % 8) + 8) % 8 === 0) dbOk++;
    n++;
  }
  errs.sort((a, b) => a - b);
  return { st, mean: errs.reduce((a, b) => a + b, 0) / Math.max(1, errs.length), p95: errs[Math.floor(0.95 * errs.length)] ?? NaN, downbeat: n ? dbOk / n : NaN };
}

// ---------------------------------------------------------------- annotations
function loadAnn(audio: string): number[] | null {
  const base = basename(audio).replace(/\.[^.]+$/, '');
  const cands = [join(dirname(audio), base + '.csv')];
  if (annDir) cands.push(join(annDir, base + '.csv'));
  for (const p of cands)
    if (existsSync(p))
      return readFileSync(p, 'utf8')
        .split(/\r?\n/)
        .map((l) => parseFloat(l.split(',')[0]))
        .filter((x) => Number.isFinite(x));
  return null;
}

/** Share of locked snapshots whose beat grid lies within ±70 ms of the annotated beats (any beat, octave-strict). */
function annScore(st: Stability, beats: number[]) {
  let ok = 0;
  let n = 0;
  let j = 0;
  for (const g of st.grid) {
    if (g.t < beats[0] || g.t > beats[beats.length - 1]) continue;
    n++;
    if (!g.locked) continue;
    while (j + 1 < beats.length && beats[j + 1] <= g.t) j++;
    const b0 = beats[j];
    const b1 = beats[Math.min(j + 1, beats.length - 1)];
    const period = b1 - b0 || 0.33;
    // Clock beat time nearest to g.t
    const frac = g.beats - Math.round(g.beats);
    const tBeat = g.t - (frac * period);
    const d = Math.min(Math.abs(tBeat - b0), Math.abs(tBeat - b1));
    if (d < 0.07) ok++;
  }
  return n ? ok / n : NaN;
}

// ---------------------------------------------------------------- run
console.log(`Алгоритм ${ALGORITHM_VERSION}. CPU — % реального времени одного ядра (Node, этот компьютер).\n`);
const noSynth = argv.includes('--no-synth');
if (!noSynth) {
console.log('## Синтетика (эталон известен)\n');
console.log('| Конфигурация | ' + SYN.map((s) => `${s.name}: фаза ср./95%, «1»`).join(' | ') + ' | CPU |');
console.log('|---|' + SYN.map(() => '---:').join('|') + '|---:|');
for (const c of configs) {
  const res = SYN.map((s) => synthRun(c, s));
  const cpu = Math.max(...res.map((r) => r.st.cpuPct));
  console.log(`| ${name(c)} | ` + res.map((r) => `${r.st.lockT === null ? 'нет захвата' : `${r.mean.toFixed(1)}/${r.p95.toFixed(0)} мс, ${(100 * r.downbeat).toFixed(0)}%`}`).join(' | ') + ` | ${cpu.toFixed(1)} |`);
}
}

for (const f of files) {
  const { sr, samples } = decode(f);
  const cut = seconds > 0 ? samples.subarray(0, Math.min(samples.length, Math.round(seconds * sr))) : samples;
  const ann = loadAnn(f);
  console.log(`\n## ${basename(f)} (${(cut.length / sr).toFixed(0)} с${ann ? ', есть разметка' : ', без разметки'})\n`);
  console.log('| Конфигурация | захват, с | в захвате | BPM медиана (5–95%) | скачки / на «&» | смены «1» | ' + (ann ? 'сетка ±70 мс | ' : '') + 'CPU |');
  console.log('|---|---:|---:|---|---:|---:|' + (ann ? '---:|' : '') + '---:|');
  for (const c of configs) {
    const st = analyzeSamples(cut, sr, c);
    console.log(
      `| ${name(c)} | ${st.lockT?.toFixed(1) ?? '—'} | ${(100 * st.lockedShare).toFixed(0)}% | ${st.bpmMedian.toFixed(1)} (${st.bpm5.toFixed(1)}–${st.bpm95.toFixed(1)}) | ${st.jumps} / ${st.flips} | ${st.downbeatChanges} | ` +
        (ann ? `${(100 * annScore(st, ann)).toFixed(0)}% | ` : '') +
        `${st.cpuPct.toFixed(1)} |`,
    );
  }
}
