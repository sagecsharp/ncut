import { describe, expect, it } from 'vitest';
import { fitPeriod, fitRate } from './loopFit';
import { EFFECTS } from './effects/registry';
import { effectPassAt } from './draw';
import { createEffectClip, createTextClip } from '../lib/factory';
import { glyphState, textAnimUnits } from './textAnim';

describe('fitPeriod', () => {
  it('fits a whole number of cycles into the length', () => {
    expect(fitPeriod(1.5, 5)).toBeCloseTo(5 / 3);
    expect(fitPeriod(1, 4)).toBe(1);
    expect(5 / fitPeriod(0.7, 5)).toBeCloseTo(Math.round(5 / 0.7));
  });
  it('plays at least one whole cycle', () => {
    expect(fitPeriod(4, 1)).toBe(1);
  });
  it('leaves odd input alone', () => {
    expect(fitPeriod(1.5, 0)).toBe(1.5);
    expect(fitPeriod(0, 3)).toBe(0);
    expect(fitPeriod(Number.NaN, 3)).toBeNaN();
  });
});

describe('fitRate', () => {
  it('makes rate x scale x length a whole number', () => {
    for (const [rate, scale, len] of [[2.3, 1, 3.7], [0.4, 0.25, 6.1], [-1.1, 0.5, 2.2]]) {
      const f = fitRate(rate, scale, len);
      const cycles = f * scale * len;
      expect(Math.abs(cycles - Math.round(cycles))).toBeLessThan(1e-9);
      expect(Math.sign(f)).toBe(Math.sign(rate));
    }
  });
  it('keeps a still effect still', () => {
    expect(fitRate(0, 1, 3)).toBe(0);
  });
});

describe('effects loop over the clip', () => {
  it('every effect that repeats on its own gets a rate that fits its clip', () => {
    const synced = EFFECTS.filter((d) => d.sync && !d.temporal);
    expect(synced.length).toBeGreaterThan(0);
    for (const def of synced) {
      const clip = createEffectClip(def.id, def.name, 't', 2, { duration: 3.37 });
      const pass = effectPassAt(clip, 3);
      expect(pass, def.id).not.toBeNull();
      const p = def.params.find((x) => x.key === def.sync!.param)!;
      const rate = pass!.params[def.sync!.param] ?? p.default;
      const cycles = rate * def.sync!.cycles * 3.37;
      expect(Math.abs(cycles - Math.round(cycles)), def.id).toBeLessThan(1e-9);
    }
  });
});

describe('text loops fit the clip', () => {
  it('the last frame runs into the first', () => {
    const clip = createTextClip('t', 0, { text: 'hello', duration: 3.3, animLoop: { id: 'wave', duration: 1.5 } });
    const units = textAnimUnits(clip);
    const a = glyphState(clip, 0, 2, 5, 0, 1, 0, 1, units);
    const b = glyphState(clip, clip.duration, 2, 5, 0, 1, 0, 1, units);
    expect(b.dy).toBeCloseTo(a.dy, 6);
    expect(b.dx).toBeCloseTo(a.dx, 6);
  });
});
