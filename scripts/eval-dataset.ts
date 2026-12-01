/**
 * Evaluate tracker configurations on annotated recordings (Salsa-dataset).
 *   npm run eval -- <audio dir> <annotation dir> [--only <config substring>] [--json out.json] [--limit N]
 * For each recording: alignment check (does the annotation belong to this
 * version?), then beat accuracy, off-beat share, bar position ("1") accuracy,
 * longest correct run, tempo error, timing error — both against the raw
 * annotation and against the annotation shifted onto the onsets (constant
 * per-track offset, e.g. a different leading silence of the YouTube version).
 */
import { writeFileSync } from 'node:fs';
import { ALGORITHM_VERSION } from '../src/audio/analysis-engine';
import { CONFIGS } from './lib/configs';
import { analyzeSamples, decode } from './lib/audio';
import { scoreBeats } from './lib/beat-eval';
import { alignment, onsetReader, pairs, readAnn, verdictOf } from './lib/dataset';

const argv = process.argv.slice(2);
const opt = (k: string) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const [audioDir, annDir] = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
const only = opt('--only');
const limit = Number(opt('--limit') ?? 1e9);
const configs = only ? CONFIGS.filter((c) => c.name.includes(only)) : CONFIGS;
const rows: unknown[] = [];
for (const p of pairs(audioDir, annDir).slice(0, limit)) {
  const { sr, samples } = decode(p.audio);
  const ann = readAnn(p.ann);
  const al = alignment(onsetReader(samples, sr), ann.map((a) => a.t));
  const verdict = verdictOf(al, samples.length / sr, ann[ann.length - 1].t);
  for (const c of configs) {
    const st = analyzeSamples(samples, sr, c);
    const raw = scoreBeats(st, ann);
    const shifted = scoreBeats(st, ann, 10, al.shiftSec);
    rows.push({ track: p.name, verdict, alignment: al, config: c.name, cpu: st.cpuPct, raw, shifted, downbeatChanges: st.downbeatChanges });
    console.log(
      `${p.name.slice(0, 40).padEnd(40)} ${verdict.padEnd(8)} ${c.name.padEnd(24)} доли ${(100 * shifted.beatAcc).toFixed(0).padStart(3)}% (без поправки ${(100 * raw.beatAcc).toFixed(0)}%) «&» ${(100 * shifted.offbeat).toFixed(0).padStart(3)}% «1» ${(100 * shifted.downbeatAcc).toFixed(0).padStart(3)}% темп ${shifted.tempoErrPct.toFixed(1)}% CPU ${st.cpuPct.toFixed(1)}`,
    );
  }
}
const out = opt('--json');
if (out) writeFileSync(out, JSON.stringify({ algorithm: ALGORITHM_VERSION, rows }, null, 1));
