import type { EngineSettings } from '../../src/audio/analysis-engine';

export type Cfg = Pick<EngineSettings, 'odf' | 'hopMode' | 'tracker'> & { name: string };
export const CONFIGS: Cfg[] = [
  { name: 'свёртка · 3 полосы', tracker: 'fold', odf: 'bands3', hopMode: 'normal' },
  { name: 'свёртка · LogFilt', tracker: 'fold', odf: 'logfilt', hopMode: 'normal' },
  { name: 'свёртка · SuperFlux', tracker: 'fold', odf: 'superflux', hopMode: 'normal' },
  { name: 'bar-pointer · 3 полосы', tracker: 'barpointer', odf: 'bands3', hopMode: 'normal' },
  { name: 'bar-pointer · LogFilt', tracker: 'barpointer', odf: 'logfilt', hopMode: 'normal' },
  { name: 'bar-pointer · SuperFlux', tracker: 'barpointer', odf: 'superflux', hopMode: 'normal' },
];
