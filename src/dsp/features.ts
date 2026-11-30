import { FFT, hann } from './fft';

/** Frequency bands for onset analysis. A band is a signal region, not an instrument. */
export const BANDS = [
  { id: 'low', lo: 30, hi: 200 },
  { id: 'mid', lo: 200, hi: 2000 },
  { id: 'high', lo: 2000, hi: 10000 },
] as const;
export const N_BANDS = BANDS.length;

/**
 * Onset detection function (ODF) variants (docs/research/ONSETS.md):
 *  - 'bands3':    log-magnitude flux of raw FFT bins, summed in 3 wide bands (v0.1–0.4).
 *  - 'logfilt':   LogFiltSpecFlux (Böck et al. 2012): ~80 semitone triangular filters,
 *                 log(1 + λX), half-wave difference per filter, combined into two channels
 *                 below/above 250 Hz, each normalised by its running mean and spread
 *                 (Krebs et al. 2013) so the bass cannot dominate by loudness.
 *  - 'superflux': as 'logfilt', but the previous frame is max-filtered across 3
 *                 neighbouring filters first (Böck & Widmer 2013): vibrato and glides of
 *                 voice and horns no longer read as attacks.
 */
export type OdfKind = 'bands3' | 'logfilt' | 'superflux';

export interface FrameFeatures {
  rms: number;
  /** Positive log-magnitude flux per display band (low / mid / high). */
  flux: Float32Array;
  /** Mean energy per band (linear amplitude^2). */
  energy: Float32Array;
  /** Combined onset detection function: the envelope used for tempo and phase. */
  odf: number;
}

const LAMBDA = 1000;
/** Split frequency of the two normalised ODF channels (Krebs et al. 2013). */
const SPLIT_HZ = 250;

/** Triangular filter: bins [lo, hi] with weights. */
interface Filter {
  lo: number;
  w: Float32Array;
  centre: number;
}

/** Semitone-spaced triangular filterbank, unnormalised (Böck et al. 2012). */
function semitoneFilters(sampleRate: number, n: number, fmin = 30, fmax = 16000, perOctave = 12): Filter[] {
  const binHz = sampleRate / n;
  const top = Math.min(fmax, sampleRate / 2 - binHz);
  const freqs: number[] = [];
  for (let f = fmin; f <= top; f *= Math.pow(2, 1 / perOctave)) freqs.push(f);
  // Centre bins, deduplicated (at low frequencies several semitones share a bin).
  const bins = [...new Set(freqs.map((f) => Math.round(f / binHz)))].filter((b) => b >= 1 && b < n / 2);
  const out: Filter[] = [];
  for (let i = 1; i + 1 < bins.length; i++) {
    const a = bins[i - 1];
    const c = bins[i];
    const b = bins[i + 1];
    const w = new Float32Array(b - a + 1);
    for (let k = a; k <= b; k++) w[k - a] = k <= c ? (k - a + 1) / (c - a + 1) : (b - k + 1) / (b - c + 1);
    out.push({ lo: a, w, centre: c * binHz });
  }
  return out;
}

/** Running mean / mean absolute deviation with time constant tau (seconds). */
class RunningNorm {
  private m = 0;
  private d = 0;
  private init = false;
  constructor(private readonly alpha: number) {}
  /** Half-wave rectified (x - mean) / spread. */
  push(x: number): number {
    if (!this.init) {
      this.m = x;
      this.d = Math.abs(x) + 1e-9;
      this.init = true;
    }
    this.m += this.alpha * (x - this.m);
    this.d += this.alpha * (Math.abs(x - this.m) - this.d);
    const v = (x - this.m) / (this.d + 1e-9);
    return v > 0 ? v : 0;
  }
}

/**
 * Short-time spectral features on a fixed hop: RMS, band energies, band-wise
 * spectral flux and the combined ODF (variant `odf`).
 */
export class FeatureExtractor {
  readonly n: number;
  private readonly fft: FFT;
  private readonly win: Float32Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly mag: Float32Array;
  private readonly prevLog: Float32Array;
  private readonly bandBins: Array<[number, number]>;
  private readonly norm: number;
  private first = true;
  // filterbank variants
  private readonly filters: Filter[] = [];
  private readonly filt: Float32Array;
  private readonly prevFilt: Float32Array;
  private readonly prevMax: Float32Array;
  /** Display band of each filter (0..2) and ODF channel (0 = low, 1 = high). */
  private readonly filtBand: Uint8Array;
  private readonly filtCh: Uint8Array;
  private readonly bandCount = new Float32Array(N_BANDS);
  private readonly chNorm: RunningNorm[];

  constructor(
    sampleRate: number,
    n = 1024,
    readonly odfKind: OdfKind = 'bands3',
    hopSeconds = n / 2 / sampleRate,
  ) {
    this.n = n;
    this.fft = new FFT(n);
    this.win = hann(n);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.mag = new Float32Array(n / 2);
    this.prevLog = new Float32Array(n / 2);
    let s = 0;
    for (let i = 0; i < n; i++) s += this.win[i];
    this.norm = 2 / s;
    const binHz = sampleRate / n;
    this.bandBins = BANDS.map((b) => [Math.max(1, Math.round(b.lo / binHz)), Math.min(n / 2 - 1, Math.round(b.hi / binHz))]);
    if (odfKind !== 'bands3') this.filters = semitoneFilters(sampleRate, n);
    const F = this.filters.length;
    this.filt = new Float32Array(F);
    this.prevFilt = new Float32Array(F);
    this.prevMax = new Float32Array(F);
    this.filtBand = new Uint8Array(F);
    this.filtCh = new Uint8Array(F);
    this.filters.forEach((f, i) => {
      const b = BANDS.findIndex((x) => f.centre >= x.lo && f.centre < x.hi);
      this.filtBand[i] = b < 0 ? (f.centre < BANDS[0].lo ? 0 : N_BANDS - 1) : b;
      this.bandCount[this.filtBand[i]]++;
      this.filtCh[i] = f.centre < SPLIT_HZ ? 0 : 1;
    });
    // ~1 s memory for the per-channel normalisation (Krebs et al. 2013).
    const alpha = Math.min(1, hopSeconds / 1.0);
    this.chNorm = [new RunningNorm(alpha), new RunningNorm(alpha)];
  }

  /** Number of filters in the filterbank variants (0 for 'bands3'). */
  get filterCount(): number {
    return this.filters.length;
  }

  /** `frame` must hold `n` samples. */
  process(frame: Float32Array): FrameFeatures {
    const { n, re, im, win } = this;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      sq += frame[i] * frame[i];
      re[i] = frame[i] * win[i];
      im[i] = 0;
    }
    this.fft.forward(re, im);
    const flux = new Float32Array(N_BANDS);
    const energy = new Float32Array(N_BANDS);
    for (let k = 1; k < n / 2; k++) this.mag[k] = Math.hypot(re[k], im[k]) * this.norm;
    for (let b = 0; b < N_BANDS; b++) {
      const [lo, hi] = this.bandBins[b];
      let e = 0;
      for (let k = lo; k <= hi; k++) e += this.mag[k] * this.mag[k];
      energy[b] = e / (hi - lo + 1);
    }
    let odf = 0;
    if (this.odfKind === 'bands3') {
      for (let b = 0; b < N_BANDS; b++) {
        const [lo, hi] = this.bandBins[b];
        let f = 0;
        for (let k = lo; k <= hi; k++) {
          const l = Math.log1p(LAMBDA * this.mag[k]);
          const d = l - this.prevLog[k];
          if (d > 0) f += d;
          this.prevLog[k] = l;
        }
        flux[b] = this.first ? 0 : f / (hi - lo + 1);
        odf += flux[b];
      }
    } else {
      const F = this.filters.length;
      for (let i = 0; i < F; i++) {
        const { lo, w } = this.filters[i];
        let s = 0;
        for (let j = 0; j < w.length; j++) s += w[j] * this.mag[lo + j];
        this.filt[i] = Math.log1p(LAMBDA * s);
      }
      const ref = this.odfKind === 'superflux' ? this.prevMax : this.prevFilt;
      const ch = [0, 0];
      for (let i = 0; i < F; i++) {
        const d = this.filt[i] - ref[i];
        if (d > 0 && !this.first) {
          flux[this.filtBand[i]] += d;
          ch[this.filtCh[i]] += d;
        }
      }
      for (let b = 0; b < N_BANDS; b++) flux[b] /= this.bandCount[b] || 1;
      for (let i = 0; i < F; i++) {
        this.prevFilt[i] = this.filt[i];
        // Max filter across 3 neighbouring filters (SuperFlux vibrato suppression).
        const a = i > 0 ? this.filt[i - 1] : this.filt[i];
        const c = i + 1 < F ? this.filt[i + 1] : this.filt[i];
        this.prevMax[i] = Math.max(a, this.filt[i], c);
      }
      odf = this.first ? 0 : this.chNorm[0].push(ch[0]) + this.chNorm[1].push(ch[1]);
    }
    this.first = false;
    return { rms: Math.sqrt(sq / n), flux, energy, odf };
  }
}
