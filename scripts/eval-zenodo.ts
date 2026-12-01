/**
 * Evaluate tracker configurations on the Zenodo "Salsa" dataset (Gómez-Marín et
 * al., TISMIR 2024, CC BY 4.0): 124 × 30 s fragments = the first 30 s of the
 * annotated recordings (checked: onsets sit on the mark grid at offset 0, median
 * −1 ms). Marks are on the half-note level (counts 1, 3, 5, 7).
 *   npm run eval-zenodo -- <dataset dir> [--only <config>] [--json out.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALGORITHM_VERSION } from '../src/audio/analysis-engine';
import { analyzeSamples, decode } from './lib/audio';
import { scoreHalfNoteMarks } from './lib/beat-eval';
import { CONFIGS } from './lib/configs';

const argv = process.argv.slice(2);
const opt = (k: string) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const dir = argv.find((a) => !a.startsWith('--')) ?? '/Users/nil/_Project/salsa-audio/zenodo-salsa';
const only = opt('--only');
const configs = only ? CONFIGS.filter((c) => c.name === only || c.name.includes(only)) : CONFIGS;
const rows: unknown[] = [];
for (let id = 1; id <= 124; id++) {
  const { sr, samples } = decode(join(dir, 'audio', 'audio_fragments', `${id}.wav`));
  const marks = readFileSync(join(dir, 'ann', `${id}.txt`), 'utf8').split(/\s+/).filter(Boolean).map((x) => Number(x) / 1000);
  for (const c of configs) {
    const st = analyzeSamples(samples, sr, c);
    const s = scoreHalfNoteMarks(st, marks);
    rows.push({ id, config: c.name, cpu: st.cpuPct, lockT: st.lockT, downbeatChanges: st.downbeatChanges, ...s });
  }
  if (id % 20 === 0) console.error(`${id}/124`);
}
const out = opt('--json');
if (out) writeFileSync(out, JSON.stringify({ algorithm: ALGORITHM_VERSION, rows }, null, 1));
