// Summarise eval-zenodo / eval-dataset JSON files into Markdown tables.
//   node scripts/summarize-eval.mjs <dir with z*.json and r*.json>
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const load = (prefix) =>
  readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .flatMap((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')).rows);
const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
const med = (v) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : NaN);
const pct = (x) => (Number.isFinite(x) ? `${(100 * x).toFixed(0)}%` : '—');
const order = ['свёртка · 3 полосы', 'свёртка · LogFilt', 'свёртка · SuperFlux', 'bar-pointer · 3 полосы', 'bar-pointer · LogFilt', 'bar-pointer · SuperFlux'];

const z = load('z');
if (z.length) {
  const n = new Set(z.map((r) => r.id)).size;
  console.log(`### Zenodo «Salsa»: ${n} фрагментов по 30 с, оценка с 10-й секунды\n`);
  console.log('| Конфигурация | метка на нашей доле | из них на счёт 1-3-5-7 | на «&» | самый длинный верный отрезок | ошибка темпа (медиана) | время ошибки (медиана) | CPU |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const c of order) {
    const r = z.filter((x) => x.config === c);
    if (!r.length) continue;
    console.log(
      `| ${c} | ${pct(mean(r.map((x) => x.hit)))} | ${pct(mean(r.map((x) => x.parity).filter(Number.isFinite)))} | ${pct(mean(r.map((x) => x.offbeat)))} | ${pct(mean(r.map((x) => x.longestRun)))} | ${med(r.map((x) => x.tempoErrPct).filter(Number.isFinite)).toFixed(1)}% | ${med(r.map((x) => x.medErrMs).filter(Number.isFinite)).toFixed(0)} мс | ${mean(r.map((x) => x.cpu)).toFixed(1)}% |`,
    );
  }
  console.log('');
}

const r = load('r');
if (r.length) {
  const ok = r.filter((x) => x.verdict === 'match' || x.verdict === 'mostly');
  const n = new Set(ok.map((x) => x.track)).size;
  console.log(`### Rapini & Jordanous: ${n} полных треков, где разметка подходит к скачанной версии (оценка с 10-й секунды)\n`);
  console.log('| Конфигурация | доли верно | без поправки сдвига | на «&» | «1» такта (среди верных) | самый длинный верный отрезок | ошибка темпа | CPU |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const c of order) {
    const q = ok.filter((x) => x.config === c);
    if (!q.length) continue;
    console.log(
      `| ${c} | ${pct(mean(q.map((x) => x.shifted.beatAcc)))} | ${pct(mean(q.map((x) => x.raw.beatAcc)))} | ${pct(mean(q.map((x) => x.shifted.offbeat)))} | ${pct(mean(q.map((x) => x.shifted.downbeatAcc).filter(Number.isFinite)))} | ${pct(mean(q.map((x) => x.shifted.longestRun)))} | ${med(q.map((x) => x.shifted.tempoErrPct).filter(Number.isFinite)).toFixed(1)}% | ${mean(q.map((x) => x.cpu)).toFixed(1)}% |`,
    );
  }
}
