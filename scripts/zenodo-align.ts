/**
 * Locate the 30 s audio fragments of the Zenodo "Salsa" dataset (Gómez-Marín et
 * al., TISMIR 2024, CC BY 4.0) inside the full songs, so that the full-song beat
 * annotations can be used with the fragments.
 *   npm run zenodo-align -- <dataset dir>
 * The dataset ships full-song mel spectrograms as matplotlib PNGs (~0.32 s per
 * pixel). Step 1: correlate band-energy contours of the fragment with the image
 * columns (coarse offset and the time scale of the image). Step 2: within
 * ±0.4 s pick the offset at which the annotated marks sit on onsets.
 * Output: <dataset dir>/ann-aligned/<id>.csv (time in the fragment, 0) and a summary.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FFT, hann } from '../src/dsp/fft';
import { decode } from './lib/audio';
import { onsetReader } from './lib/dataset';

const dir = process.argv[2] ?? '/Users/nil/_Project/salsa-audio/zenodo-salsa';
const BANDS = 8;

interface Img {
  w: number;
  h: number;
  px: Uint8Array; // grey 0..255, top-down
}

function readBmp(path: string): Img {
  const b = readFileSync(path);
  const off = b.readUInt32LE(10);
  const w = b.readInt32LE(18);
  const hs = b.readInt32LE(22);
  const h = Math.abs(hs);
  const bpp = b.readUInt16LE(28);
  const comp = b.readUInt32LE(30);
  const masks = comp === 3 ? [b.readUInt32LE(54), b.readUInt32LE(58), b.readUInt32LE(62)] : [0xff0000, 0xff00, 0xff];
  const shift = (m: number) => (m ? Math.log2(m & -m) : 0);
  const bytes = bpp / 8;
  const stride = Math.ceil((w * bytes) / 4) * 4;
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = hs < 0 ? y : h - 1 - y;
    for (let x = 0; x < w; x++) {
      const v = bytes === 4 ? b.readUInt32LE(off + row * stride + x * 4) : b.readUIntLE(off + row * stride + x * 3, 3);
      const r = (v & masks[0]) >>> shift(masks[0]);
      const g = (v & masks[1]) >>> shift(masks[1]);
      const bl = (v & masks[2]) >>> shift(masks[2]);
      px[y * w + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * bl);
    }
  }
  return { w, h, px };
}

/** Plot area: the longest run of non-white columns/rows through the image middle. */
function plotArea(img: Img): { x0: number; x1: number; y0: number; y1: number } {
  const white = (v: number) => v > 245;
  const run = (n: number, get: (i: number) => number) => {
    let best: [number, number] = [0, 0];
    let s = -1;
    for (let i = 0; i <= n; i++) {
      const inside = i < n && !white(get(i));
      if (inside && s < 0) s = i;
      if (!inside && s >= 0) {
        if (i - s > best[1] - best[0]) best = [s, i];
        s = -1;
      }
    }
    return best;
  };
  const ym = img.h >> 1;
  const [x0, x1] = run(img.w, (x) => img.px[ym * img.w + x]);
  const xm = (x0 + x1) >> 1;
  const [y0, y1] = run(img.h, (y) => img.px[y * img.w + xm]);
  // Skip the 1 px axis frame.
  return { x0: x0 + 1, x1: x1 - 1, y0: y0 + 1, y1: y1 - 1 };
}

/** Image columns -> BANDS band brightness (rows split evenly on the mel axis). */
function imageBands(img: Img, a: ReturnType<typeof plotArea>): Float64Array[] {
  const W = a.x1 - a.x0;
  const out = Array.from({ length: BANDS }, () => new Float64Array(W));
  const H = a.y1 - a.y0;
  for (let x = 0; x < W; x++)
    for (let y = 0; y < H; y++) {
      const band = BANDS - 1 - Math.min(BANDS - 1, Math.floor((y / H) * BANDS));
      out[band][x] += img.px[(a.y0 + y) * img.w + a.x0 + x] / (H / BANDS);
    }
  return out;
}

const hz2mel = (f: number) => 2595 * Math.log10(1 + f / 700);

/** Fragment band energies in dB on a fine time grid (10 ms), mel-spaced bands up to 22.05 kHz. */
function audioBands(samples: Float32Array, sr: number): { step: number; bands: Float64Array[] } {
  const N = 2048;
  const hop = Math.round(sr * 0.01);
  const fft = new FFT(N);
  const win = hann(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const melMax = hz2mel(Math.min(22050, sr / 2));
  const edges = Array.from({ length: BANDS + 1 }, (_, i) => (700 * (Math.pow(10, (melMax * i) / BANDS / 2595) - 1)) / (sr / N));
  const frames = Math.floor((samples.length - N) / hop);
  const bands = Array.from({ length: BANDS }, () => new Float64Array(frames));
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) {
      re[i] = samples[f * hop + i] * win[i];
      im[i] = 0;
    }
    fft.forward(re, im);
    for (let b = 0; b < BANDS; b++) {
      let e = 0;
      for (let k = Math.max(1, Math.floor(edges[b])); k < Math.min(N / 2, Math.ceil(edges[b + 1])); k++) e += re[k] * re[k] + im[k] * im[k];
      bands[b][f] = 10 * Math.log10(e + 1e-12);
    }
  }
  return { step: hop / sr, bands };
}

function zcorr(a: number[], b: number[]): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) ** 2;
    sbb += (b[i] - mb) ** 2;
  }
  return sab / Math.sqrt(saa * sbb + 1e-12);
}

const tmp = join(dir, 'bmp');
const outDir = join(dir, 'ann-aligned');
mkdirSync(tmp, { recursive: true });
mkdirSync(outDir, { recursive: true });
const ids = readdirSync(join(dir, 'ann'))
  .map((f) => parseInt(f, 10))
  .filter(Number.isFinite)
  .sort((a, b) => a - b)
  .slice(0, Number(process.env.LIMIT ?? 1e9));
const summary: string[] = ['id,offset_s,coarse_corr,fine_score,second_fine,img_seconds'];
for (const id of ids) {
  const bmp = join(tmp, `${id}.bmp`);
  execFileSync('sips', ['-s', 'format', 'bmp', join(dir, 'mel', 'mel_spectrograms', `${id}.png`), '--out', bmp], { stdio: 'ignore' });
  const img = readBmp(bmp);
  const area = plotArea(img);
  const ib = imageBands(img, area);
  const W = area.x1 - area.x0;
  const { sr, samples } = decode(join(dir, 'audio', 'audio_fragments', `${id}.wav`));
  const ab = audioBands(samples, sr);
  const marks = readFileSync(join(dir, 'ann', `${id}.txt`), 'utf8')
    .split(/\s+/)
    .filter(Boolean)
    .map((x) => Number(x) / 1000);
  const last = marks[marks.length - 1];
  const fragDur = samples.length / sr;
  // Coarse: scale (song duration D -> seconds per image column) and offset.
  let best = { r: -2, D: 0, o: 0 };
  for (let D = last; D <= last + 25; D += 0.25) {
    const spc = D / W;
    const cols = Math.floor(fragDur / spc);
    // Fragment series resampled to image columns.
    const fr = ab.bands.map((band) =>
      Array.from({ length: cols }, (_, c) => {
        const i0 = Math.floor((c * spc) / ab.step);
        const i1 = Math.min(band.length, Math.floor(((c + 1) * spc) / ab.step));
        let s = 0;
        for (let i = i0; i < i1; i++) s += band[i];
        return s / Math.max(1, i1 - i0);
      }),
    );
    for (let x = 0; x + cols <= W; x++) {
      let r = 0;
      for (let b = 0; b < BANDS; b++) r += zcorr(fr[b], Array.from(ib[b].subarray(x, x + cols)));
      r /= BANDS;
      if (r > best.r) best = { r, D, o: x * spc };
    }
  }
  // Fine: annotated marks on onsets within ±0.45 s of the coarse offset.
  const at = onsetReader(samples, sr);
  const score = (o: number) => {
    let on = 0;
    let off = 0;
    let n = 0;
    for (let i = 0; i + 1 < marks.length; i++) {
      const t = marks[i] - o;
      if (t < 0.3 || t > fragDur - 0.3) continue;
      const q = (marks[i + 1] - marks[i]) / 4;
      on += Math.max(at(t - 0.01), at(t), at(t + 0.01));
      off += Math.max(at(t + q - 0.01), at(t + q), at(t + q + 0.01));
      n++;
    }
    return n > 10 ? on / Math.max(1e-9, off) : 0;
  };
  const fine: Array<[number, number]> = [];
  for (let o = Math.max(0, best.o - 0.45); o <= best.o + 0.45; o += 0.002) fine.push([o, score(o)]);
  fine.sort((a, b) => b[1] - a[1]);
  const o = fine[0][0];
  // Second-best fine candidate at least 0.1 s away (ambiguity indicator).
  const second = fine.find(([x]) => Math.abs(x - o) > 0.1)?.[1] ?? 0;
  const local = marks.map((t) => t - o).filter((t) => t >= 0 && t <= fragDur);
  writeFileSync(join(outDir, `${id}.csv`), local.map((t) => `${t.toFixed(4)},0`).join('\n') + '\n');
  summary.push(`${id},${o.toFixed(3)},${best.r.toFixed(3)},${fine[0][1].toFixed(3)},${second.toFixed(3)},${best.D.toFixed(2)}`);
  console.log(`${id}: смещение ${o.toFixed(2)} с, грубая корреляция ${best.r.toFixed(2)}, точная ${fine[0][1].toFixed(2)} (вторая ${second.toFixed(2)}), меток ${local.length}`);
}
writeFileSync(join(outDir, 'summary.csv'), summary.join('\n') + '\n');
