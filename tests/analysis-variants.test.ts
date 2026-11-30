/** Experimental onset functions and the bar-pointer tracker (docs/research/ONSETS.md). */
import { describe, expect, it } from 'vitest';
import { AnalysisEngine } from '../src/audio/analysis-engine';
import { renderRhythm, type SynthLayer } from '../src/audio/synth';
import { FeatureExtractor } from '../src/dsp/features';
import { getPattern } from '../src/rhythm/library';
import { wrapHalf } from '../src/util/math';

const SR = 44100;
const layer = (id: string, gain = 1): SynthLayer => ({ pattern: getPattern(id)!, gain });
const FULL = [layer('son-clave-3-2'), layer('conga-tumbao-basic'), layer('bass-tumbao'), layer('campana-bongo-bell', 0.7), layer('piano-montuno-generic', 0.6)];

describe('onset functions', () => {
  it.each(['logfilt', 'superflux'] as const)('%s: ~80 semitone filters, ODF peaks on attacks, silent between', (kind) => {
    const fe = new FeatureExtractor(SR, 2048, kind, 512 / SR);
    expect(fe.filterCount).toBeGreaterThan(60);
    const frame = new Float32Array(2048);
    const odf: number[] = [];
    // 1 s of silence-level noise, then a click every 0.5 s.
    for (let h = 0; h < 200; h++) {
      for (let i = 0; i < 2048; i++) frame[i] = 1e-4 * Math.sin(i * 0.37 + h);
      if (h > 90 && h % 43 === 0) for (let i = 1500; i < 1600; i++) frame[i] = Math.sin(i * 0.9) * Math.exp(-(i - 1500) / 30);
      odf.push(fe.process(frame).odf);
    }
    const onHit = odf.filter((_, h) => h > 90 && h % 43 === 0);
    const between = odf.filter((_, h) => h > 100 && h % 43 > 5 && h % 43 < 38);
    expect(Math.min(...onHit)).toBeGreaterThan(5 * Math.max(1e-6, ...between.map((x) => x / 4)));
  });
});

describe('bar-pointer tracker', () => {
  it('locks on a salsa ensemble: tempo, beat phase and count 1', () => {
    const start = 0.37;
    const bpm = 180;
    const r = renderRhythm({ sampleRate: SR, bpm, cycles: 12, clave: '3-2', layers: FULL, startOffset: start, seed: 7 });
    const e = new AnalysisEngine(SR, { tracker: 'barpointer', odf: 'superflux' });
    e.setClockMode('auto');
    for (let i = 0; i + 1024 <= r.samples.length; i += 1024) e.push(i, r.samples.subarray(i, i + 1024));
    const s = e.snapshot(false);
    const c = s.clock;
    const trueBeats = ((s.time - start) * bpm) / 60;
    const beats = c.beatRef + ((s.time - c.tRef) * c.bpm) / 60;
    expect(s.tracker.locked).toBe(true);
    expect(s.tracker.method).toBe('barpointer');
    expect(Math.abs(c.bpm - bpm)).toBeLessThan(1.5);
    expect(Math.abs(wrapHalf(beats - trueBeats)) * (60000 / bpm)).toBeLessThan(15);
    const k = Math.round(beats + c.offset - trueBeats);
    expect(((k % 8) + 8) % 8).toBe(0);
    expect(s.tracker.bp!.beatR).toBeGreaterThan(0.8);
  });
});
