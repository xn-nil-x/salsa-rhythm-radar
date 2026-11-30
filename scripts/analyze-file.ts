/**
 * Run the analysis engine on a real recording and report tracker stability.
 *   npm run analyze -- <audio file> [out.csv] [--from s] [--to s] [--bpmLo 120]
 * Any format macOS `afconvert` reads (m4a, mp3, aiff, wav) is accepted; the file
 * is decoded to 44.1 kHz mono PCM. Audio never leaves the machine.
 *
 * Without ground truth, stability is measured from the clock itself:
 *  - jumps: how far the beat grid moves between consecutive snapshots at the
 *    same instant (|Δ| ≈ 0.5 beat = flip to the "&", integer = renumbered beats);
 *  - BPM spread after lock; time spent locked; downbeat (count 1) changes.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { AnalysisEngine, ALGORITHM_VERSION, type EngineSettings } from '../src/audio/analysis-engine';
import { wrapHalf } from '../src/util/math';

export function readWav(path: string): { sr: number; samples: Float32Array } {
  const b = readFileSync(path);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let p = 12;
  let fmt = { format: 1, ch: 1, sr: 44100, bits: 16 };
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4);
    const size = b.readUInt32LE(p + 4);
    const body = p + 8;
    if (id === 'fmt ') fmt = { format: b.readUInt16LE(body), ch: b.readUInt16LE(body + 2), sr: b.readUInt32LE(body + 4), bits: b.readUInt16LE(body + 14) };
    if (id === 'data') {
      const bytes = fmt.bits / 8;
      const frames = Math.floor(Math.min(size, b.length - body) / (bytes * fmt.ch));
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < fmt.ch; c++) {
          const o = body + (i * fmt.ch + c) * bytes;
          s += fmt.bits === 16 ? b.readInt16LE(o) / 32768 : fmt.format === 3 ? b.readFloatLE(o) : b.readInt32LE(o) / 2147483648;
        }
        out[i] = s / fmt.ch;
      }
      return { sr: fmt.sr, samples: out };
    }
    p = body + size + (size & 1);
  }
  throw new Error('no data chunk');
}

export function decode(path: string): { sr: number; samples: Float32Array } {
  if (!existsSync(path)) throw new Error(`no such file: ${path}`);
  if (/\.wav$/i.test(path)) return readWav(path);
  const tmp = join(mkdtempSync(join(tmpdir(), 'srr-')), 'decoded.wav');
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@44100', '-c', '1', path, tmp]);
  return readWav(tmp);
}

function arg(name: string, def: number): number {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : def;
}

export interface Stability {
  seconds: number;
  lockT: number | null;
  lockedShare: number;
  bpmMedian: number;
  bpm5: number;
  bpm95: number;
  jumps: number;
  flips: number;
  renumbers: number;
  downbeatChanges: number;
  meanShift: number;
  cpuPct: number;
  rows: string[];
  /** Clock samples (t, beats, offset) for agreement between configurations. */
  grid: Array<{ t: number; beats: number; offset: number; locked: boolean }>;
}

export function analyzeSamples(samples: Float32Array, sr: number, settings: Partial<EngineSettings> = {}): Stability {
  const e = new AnalysisEngine(sr, settings);
  e.setClockMode('auto');
  const rows: string[] = ['t,locked,level,bpm_clock,bpm_tracker,sharpness,margin,phase_method,template_r,depth,offset,jump_beats'];
  const grid: Stability['grid'] = [];
  const step = Math.round(0.25 * sr);
  let prev: { tRef: number; beatRef: number; bpm: number; offset: number } | null = null;
  let lockT: number | null = null;
  const jumps: number[] = [];
  const bpms: number[] = [];
  let flips = 0;
  let renumbers = 0;
  let downbeatChanges = 0;
  let lockedSnaps = 0;
  let snaps = 0;
  let nextSnap = step;
  const t0 = performance.now();
  let work = 0;
  for (let i = 0; i + 1024 <= samples.length; i += 1024) {
    const w0 = performance.now();
    e.push(i, samples.subarray(i, i + 1024));
    work += performance.now() - w0;
    if (i + 1024 < nextSnap) continue;
    nextSnap += step;
    const s = e.snapshot(false);
    const t = s.time;
    const c = s.clock;
    const tr = s.tracker;
    let jump = 0;
    if (prev && tr.locked) {
      const oldB = prev.beatRef + ((t - prev.tRef) * prev.bpm) / 60;
      const newB = c.beatRef + ((t - c.tRef) * c.bpm) / 60;
      const d = newB - oldB;
      jump = wrapHalf(d);
      if (Math.abs(Math.abs(jump) - 0.5) < 0.15) flips++;
      if (Math.abs(d - jump) > 0.5) renumbers++;
      if (Math.abs(wrapHalf((c.offset - prev.offset) / 8) * 8) > 0.5) downbeatChanges++;
      jumps.push(Math.abs(jump));
    }
    if (tr.locked) {
      lockedSnaps++;
      if (lockT === null) lockT = t;
      bpms.push(c.bpm);
    }
    snaps++;
    grid.push({ t, beats: c.beatRef + ((t - c.tRef) * c.bpm) / 60, offset: c.offset, locked: tr.locked });
    prev = { tRef: c.tRef, beatRef: c.beatRef, bpm: c.bpm, offset: c.offset };
    rows.push(
      [t.toFixed(2), tr.locked ? 1 : 0, tr.level, c.bpm.toFixed(3), tr.bpm.toFixed(3), tr.sharpness.toFixed(2), Number.isFinite(tr.margin) ? tr.margin.toFixed(2) : 'inf', tr.phaseMethod, tr.templateR.toFixed(2), tr.depthCycles.toFixed(2), c.offset.toFixed(3), jump.toFixed(4)].join(','),
    );
  }
  void t0;
  const sorted = [...bpms].sort((a, b) => a - b);
  const q = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : NaN);
  const seconds = samples.length / sr;
  return {
    seconds,
    lockT,
    lockedShare: lockedSnaps / Math.max(1, snaps),
    bpmMedian: q(0.5),
    bpm5: q(0.05),
    bpm95: q(0.95),
    jumps: jumps.filter((j) => j > 0.05).length,
    flips,
    renumbers,
    downbeatChanges,
    meanShift: jumps.reduce((a, b) => a + b, 0) / Math.max(1, jumps.length),
    cpuPct: (100 * work) / 1000 / seconds,
    rows,
    grid,
  };
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: npm run analyze -- <audio file> [out.csv] [--from s] [--to s] [--bpmLo 120]');
    process.exit(1);
  }
  const csv = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : null;
  const { sr, samples: all } = decode(file);
  const from = Math.round(arg('--from', 0) * sr);
  const to = Math.min(all.length, Math.round(arg('--to', all.length / sr) * sr));
  const r = analyzeSamples(all.subarray(from, to), sr, { bpmLo: arg('--bpmLo', 120) });
  if (csv) writeFileSync(csv, r.rows.join('\n') + '\n');
  console.log(`Файл: ${basename(file)}; ${r.seconds.toFixed(1)} с; ${sr} Гц; алгоритм ${ALGORITHM_VERSION}`);
  console.log(`Захват: ${r.lockT === null ? 'нет' : r.lockT.toFixed(1) + ' с'}; в захвате ${(100 * r.lockedShare).toFixed(0)}% времени`);
  console.log(`BPM после захвата: медиана ${r.bpmMedian.toFixed(2)}, 5–95% ${r.bpm5.toFixed(2)}…${r.bpm95.toFixed(2)}`);
  console.log(`Скачки сетки > 0,05 доли: ${r.jumps} (из них на «&»: ${r.flips}); перенумерации долей: ${r.renumbers}; смены «1»: ${r.downbeatChanges}`);
  console.log(`Средний |сдвиг сетки| за 0,25 с: ${r.meanShift.toFixed(4)} доли; CPU ${r.cpuPct.toFixed(1)}% реального времени`);
  if (csv) console.log(`Временной ряд: ${csv}`);
}

if (process.argv[1]?.includes('analyze-file')) main();

