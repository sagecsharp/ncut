/**
 * how an effect that moves loops over its clip (EffectClip.loop, on unless false). pure: no dom.
 *  - 'fit': it repeats on its own (EffectDef.sync). its rate is nudged so a whole number of cycles fits the loop span
 *    (fitRate in engine/loopFit.ts): the end runs into the start exactly.
 *  - 'blend': it moves without a cycle of its own (noise, drifting particles). at the start of the span the look is
 *    mixed with the look one span length later, fading out over the first LOOP_BLEND seconds (a quarter of a short
 *    span). the first frame is then exactly the frame after the last one, and from there it plays on as before. the
 *    shader runs effect() a second time only while the mix is on (the loop build, see fragmentSource).
 *  - 'both': fit, and blend for the parts the sync param does not drive (EffectDef.loopMix).
 *  - null: it does not move (no u_time), it is temporal (no pass of its own), its move is spread over the clip (it
 *    reads u_duration: a whip starts and ends at rest by itself), or every frame is a new random pick (u_time only in
 *    floor(u_time * k)): it has no motion to jump, and mixing two random frames would only wash it out.
 *
 * the loop span: an effect clip that was split goes on where the piece before it stopped (timeOffset). pieces next to
 * each other on a track that carry on each other's time loop as one (loopSpanOf): one rate, one mix at the head, so a
 * cut stays invisible and the whole run loops.
 */
import type { EffectClip } from '../../types';
import type { EffectDef } from './types';

export type EffectLoopKind = 'fit' | 'blend' | 'both';

/** the longest mix at the start of a span, seconds */
export const LOOP_BLEND = 1;
/** the most of a short span the mix takes */
const LOOP_BLEND_SHARE = 0.25;

const kinds = new WeakMap<EffectDef, EffectLoopKind | null>();

const code = (glsl: string) => glsl.replace(/\/\/[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');

/** true when time only picks random steps: every use of u_time is floor(u_time * k) */
function onlyRandomSteps(src: string): boolean {
  const uses = src.match(/\bu_time\b/g)?.length ?? 0;
  const stepped = src.match(/floor\s*\(\s*u_time\s*\*\s*[\d.]+\s*\)/g)?.length ?? 0;
  return uses > 0 && uses === stepped;
}

/** see the top of this file */
export function effectLoopKind(def: EffectDef): EffectLoopKind | null {
  const hit = kinds.get(def);
  if (hit !== undefined) return hit;
  let kind: EffectLoopKind | null = null;
  if (!def.temporal) {
    const src = code(def.glsl);
    if (def.sync) kind = def.loopMix ? 'both' : 'fit';
    else if (/\bu_time\b/.test(src) && !/\bu_duration\b/.test(src) && !onlyRandomSteps(src)) kind = 'blend';
  }
  kinds.set(def, kind);
  return kind;
}

/** true when the effect moves and so has the loop switch */
export function effectLoops(def: EffectDef | undefined): boolean {
  return !!def && effectLoopKind(def) !== null;
}

/** true when the effect's loop build mixes two looks (the shader gets fx_loop) */
export function effectLoopMixes(def: EffectDef): boolean {
  const kind = effectLoopKind(def);
  return kind === 'blend' || kind === 'both';
}

/** how long the mix at the start of a span of `length` seconds lasts */
export function loopBlendLength(length: number): number {
  return length > 0 ? Math.min(LOOP_BLEND, length * LOOP_BLEND_SHARE) : 0;
}

/**
 * the share of the look one span length later at `local` seconds into a span of `length` seconds: 1 on the first frame,
 * easing to 0 at the end of the mix, 0 after it
 */
export function loopBlendMix(local: number, length: number): number {
  const span = loopBlendLength(length);
  if (!(span > 0) || !(local < span)) return 0;
  const u = Math.max(0, local) / span;
  const s = u * u * (3 - 2 * u);
  return 1 - s;
}

/** where a loop starts on the timeline and how long it is */
export interface LoopSpan {
  start: number;
  length: number;
}

const EPS = 1e-6;
/** per clips array: clip id -> its span, with where the clip was when it was worked out (a clip edited in place must not keep a stale span) */
const spans = new WeakMap<readonly unknown[], Map<string, { start: number; duration: number; offset: number; span: LoopSpan }>>();

/** b goes on where a stopped: same track and effect, touching, and b's time carries on from a's */
function carriesOn(a: EffectClip, b: EffectClip): boolean {
  return (
    a.trackId === b.trackId &&
    a.effect === b.effect &&
    Math.abs(a.start + a.duration - b.start) < EPS &&
    Math.abs((a.timeOffset ?? 0) + a.duration - (b.timeOffset ?? 0)) < EPS
  );
}

/**
 * the loop span of an effect clip: the clip itself, or the run of split pieces it belongs to (see the top of this
 * file). remembered per clips array, checked against the clip's own place.
 */
export function loopSpanOf(clips: readonly { type: string; id: string }[], clip: EffectClip): LoopSpan {
  let memo = spans.get(clips);
  if (!memo) {
    memo = new Map();
    spans.set(clips, memo);
  }
  const hit = memo.get(clip.id);
  if (hit && hit.start === clip.start && hit.duration === clip.duration && hit.offset === (clip.timeOffset ?? 0)) return hit.span;
  const effects = clips.filter((c): c is EffectClip => c.type === 'effect' && (c as EffectClip).effect === clip.effect);
  let head = clip;
  let tail = clip;
  const seen = new Set<string>([clip.id]);
  for (;;) {
    const prev = effects.find((c) => !seen.has(c.id) && carriesOn(c, head));
    if (!prev) break;
    seen.add(prev.id);
    head = prev;
  }
  for (;;) {
    const next = effects.find((c) => !seen.has(c.id) && carriesOn(tail, c));
    if (!next) break;
    seen.add(next.id);
    tail = next;
  }
  const span = { start: head.start, length: tail.start + tail.duration - head.start };
  for (const c of effects) if (seen.has(c.id)) memo.set(c.id, { start: c.start, duration: c.duration, offset: c.timeOffset ?? 0, span });
  return span;
}
