/**
 * Run the analysis engine on a real recording and report tracker stability.
 *   npm run analyze -- <audio file> [out.csv] [--from s] [--to s] [--bpmLo 120]
 */
import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { ALGORITHM_VERSION } from '../src/audio/analysis-engine';
import { analyzeSamples, decode } from './lib/audio';

function arg(name: string, def: number): number {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : def;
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

main();

