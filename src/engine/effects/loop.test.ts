import { beforeEach, describe, expect, it } from 'vitest';
import { EFFECTS, getEffect } from './registry';
import { LOOP_BLEND, effectLoopKind, effectLoopMixes, effectLoops, loopBlendLength, loopBlendMix, loopSpanOf } from './loop';
import { fragmentSource } from './runner';
import { effectPassAt } from '../draw';
import { createEffectClip, createProject } from '../../lib/factory';
import { useEditor } from '../../store/editorStore';
import type { EffectClip } from '../../types';

const def = (id: string) => getEffect(id)!;

describe('effectLoopKind', () => {
  it('fits effects that repeat on their own', () => {
    for (const d of EFFECTS.filter((x) => x.sync && !x.loopMix)) expect(effectLoopKind(d), d.id).toBe('fit');
  });
  it('fits and mixes the ones with a part the rate does not drive', () => {
    expect(effectLoopKind(def('ripple'))).toBe('both');
    expect(effectLoopKind(def('tunnel'))).toBe('both');
  });
  it('mixes effects that move without a cycle', () => {
    for (const id of ['shake', 'drift', 'snow', 'rain', 'mist', 'heat-haze', 'vhs', 'light-leak', 'hologram']) expect(effectLoopKind(def(id)), id).toBe('blend');
  });
  it('leaves still effects, temporal effects, moves spread over the clip and random steps alone', () => {
    for (const id of ['whip', 'whip-spin', 'motion-blur', 'echo', 'strobe', 'grain', 'old-film', 'night-vision', 'rgb-split']) expect(effectLoopKind(def(id)), id).toBeNull();
    const still = EFFECTS.filter((d) => !d.temporal && !/\bu_time\b/.test(d.glsl.replace(/\/\/[^\n]*/g, ' ')));
    expect(still.length).toBeGreaterThan(10);
    for (const d of still) expect(effectLoops(d), d.id).toBe(false);
  });
});

describe('loopBlendMix', () => {
  it('is all of the later look on the first frame and none after the mix', () => {
    expect(loopBlendMix(0, 5)).toBe(1);
    expect(loopBlendMix(LOOP_BLEND, 5)).toBe(0);
    expect(loopBlendMix(3, 5)).toBe(0);
    expect(loopBlendMix(0.5, 5)).toBeCloseTo(0.5, 9);
  });
  it('takes at most a quarter of a short clip', () => {
    expect(loopBlendLength(2)).toBeCloseTo(0.5, 9);
    expect(loopBlendMix(0.5, 2)).toBe(0);
    expect(loopBlendLength(0)).toBe(0);
    expect(loopBlendMix(0, 0)).toBe(0);
  });
  it('falls the whole way without going up', () => {
    let last = 1;
    for (let t = 0; t <= 1; t += 0.05) {
      const m = loopBlendMix(t, 10);
      expect(m).toBeLessThanOrEqual(last + 1e-12);
      last = m;
    }
  });
});

describe('effectPassAt loops', () => {
  const at = (clip: EffectClip, t: number) => effectPassAt(clip, t)!;
  it('a moving effect mixes in the look one clip length later on its first frames', () => {
    const clip = createEffectClip('shake', 'shake', 't', 2, { duration: 4 });
    const first = at(clip, 2);
    expect(first.loopMix).toBe(1);
    expect(first.loopTime).toBeCloseTo(first.time + 4, 9);
    // the frame after the last one (time 6, one clip length in) is the first frame's second look
    expect(first.loopTime).toBeCloseTo(6 - 2, 9);
    const later = at(clip, 4);
    expect(later.loopMix).toBeUndefined();
    expect(later.loopTime).toBeUndefined();
  });
  it('a head trimmed clip on its own loops over itself, on its own time', () => {
    const clip = createEffectClip('shake', 'shake', 't', 2, { duration: 4, timeOffset: 3, fullDuration: 7 });
    const first = at(clip, 2);
    expect(first.time).toBeCloseTo(3, 9);
    expect(first.loopTime).toBeCloseTo(7, 9);
  });
  it('split pieces loop as one: the cut is not touched, the head mixes in the end of the run', () => {
    const left = createEffectClip('shake', 'shake', 't', 0, { duration: 5 });
    const right = createEffectClip('shake', 'shake', 't', 5, { duration: 5, timeOffset: 5, fullDuration: 10 });
    const clips = [left, right];
    expect(loopSpanOf(clips, left)).toEqual({ start: 0, length: 10 });
    expect(loopSpanOf(clips, right)).toEqual({ start: 0, length: 10 });
    const span = loopSpanOf(clips, right);
    // the right piece's first frame carries on from the left piece's last one, no mix
    const cut = effectPassAt(right, 5, null, span)!;
    expect(cut.time).toBeCloseTo(5, 9);
    expect(cut.loopMix).toBeUndefined();
    // the head of the run mixes in the look at the end of the whole run
    const head = effectPassAt(left, 0, null, loopSpanOf(clips, left))!;
    expect(head.loopMix).toBe(1);
    expect(head.loopTime).toBeCloseTo(10, 9);
    // a fitted rate is the same on both pieces, so the rhythm does not jump at the cut
    const a = createEffectClip('flash', 'flash', 't', 0, { duration: 2.2, params: { rate: 1.7 } });
    const b = createEffectClip('flash', 'flash', 't', 2.2, { duration: 1.5, timeOffset: 2.2, fullDuration: 3.7, params: { rate: 1.7 } });
    const ab = [a, b];
    expect(effectPassAt(a, 1, null, loopSpanOf(ab, a))!.params.rate).toBeCloseTo(effectPassAt(b, 3, null, loopSpanOf(ab, b))!.params.rate!, 12);
  });
  it('pieces that do not carry on from each other are their own spans', () => {
    const a = createEffectClip('shake', 'shake', 't', 0, { duration: 5 });
    const b = createEffectClip('shake', 'shake', 't', 5, { duration: 5 });
    const c = createEffectClip('drift', 'drift', 't', 10, { duration: 5, timeOffset: 10 });
    const clips = [a, b, c];
    expect(loopSpanOf(clips, a)).toEqual({ start: 0, length: 5 });
    expect(loopSpanOf(clips, b)).toEqual({ start: 5, length: 5 });
    expect(loopSpanOf(clips, c)).toEqual({ start: 10, length: 5 });
  });
  it('a span follows a clip edited in place', () => {
    const a = createEffectClip('shake', 'shake', 't', 0, { duration: 5 });
    const clips = [a];
    expect(loopSpanOf(clips, a).length).toBe(5);
    a.duration = 3;
    expect(loopSpanOf(clips, a).length).toBe(3);
  });
  it('ripple and tunnel fit their rate and mix', () => {
    const clip = createEffectClip('tunnel', 'tunnel', 't', 0, { duration: 3.3 });
    const p = at(clip, 0);
    expect(p.loopMix).toBe(1);
    const cycles = p.params.speed! * 0.5 * 3.3;
    expect(Math.abs(cycles - Math.round(cycles))).toBeLessThan(1e-9);
  });
  it('loop false: no mix and no nudged rate', () => {
    const shake = createEffectClip('shake', 'shake', 't', 2, { duration: 4, loop: false });
    expect(at(shake, 2).loopMix).toBeUndefined();
    const flash = createEffectClip('flash', 'flash', 't', 0, { duration: 3.37, loop: false, params: { rate: 2.3 } });
    expect(at(flash, 1).params.rate).toBe(2.3);
    const fitted = createEffectClip('flash', 'flash', 't', 0, { duration: 3.37, params: { rate: 2.3 } });
    expect(at(fitted, 1).params.rate).not.toBe(2.3);
  });
  it('effects that do not move get neither', () => {
    const blur = createEffectClip('blur', 'blur', 't', 0, { duration: 3 });
    const p = effectPassAt(blur, 0);
    if (p) {
      expect(p.loopMix).toBeUndefined();
      expect(p.loopTime).toBeUndefined();
    }
  });
});

describe('the loop build', () => {
  it('moving effects run effect() through fx_loop, with u_time a variable', () => {
    for (const d of EFFECTS.filter((x) => effectLoopMixes(x))) {
      for (const variant of d.alpha ? (['plain', 'alpha'] as const) : (['plain', 'cut'] as const)) {
        const src = fragmentSource(d, variant);
        expect(src, `${d.id} ${variant}`).toContain('fx_loop(v_uv)');
        expect(src).not.toMatch(/uniform float u_time;/);
        expect(src).toMatch(/\nfloat u_time;/);
        expect(src).toContain('uniform float u_loop_mix;');
        expect(src.match(/void main\(\)/g)?.length).toBe(1);
      }
    }
  });
  it('the others are built as before', () => {
    for (const d of EFFECTS.filter((x) => !x.temporal && !effectLoopMixes(x))) {
      const src = fragmentSource(d);
      expect(src, d.id).not.toContain('fx_loop');
      expect(src).toContain('uniform float u_time;');
    }
  });
});

describe('EffectClip.loop in the store', () => {
  const ed = () => useEditor.getState();
  let trackId = '';
  beforeEach(() => {
    const p = createProject('test');
    ed().openProject(p);
    trackId = p.tracks[0]!.id;
  });
  const fx = (id: string) => ed().project!.clips.find((c) => c.id === id) as EffectClip;
  it('is stored only when off, and on again takes the field away', () => {
    const id = ed().addEffect('shake', { trackId, start: 0, duration: 3 })!;
    expect('loop' in fx(id)).toBe(false);
    ed().updateClip(id, { loop: false });
    expect(fx(id).loop).toBe(false);
    ed().updateClip(id, { loop: true });
    expect('loop' in fx(id)).toBe(false);
    ed().undo();
    expect(fx(id).loop).toBe(false);
  });
});
