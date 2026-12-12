import { BLUR_EFFECTS } from './defs/blur';
import { COLOR_EFFECTS } from './defs/color';
import { DISTORT_EFFECTS } from './defs/distort';
import { GRADE_DEFS } from './defs/grade';
import { helix } from './defs/helix';
import { orbital } from './defs/orbital';
import { spectrumRing } from './defs/spectrum';
import { MOTION_EFFECTS } from './defs/motion';
import { PACK2_BLUR_EFFECTS } from './defs/pack2-blur';
import { PACK2_COLOR_EFFECTS } from './defs/pack2-color';
import { PACK2_DISTORT_EFFECTS } from './defs/pack2-distort';
import { PACK2_MOTION_EFFECTS } from './defs/pack2-motion';
import { PACK2_STYLIZE_EFFECTS } from './defs/pack2-stylize';
import { PACK3_BLUR_EFFECTS } from './defs/pack3-blur';
import { PACK3_OVERLAY_EFFECTS } from './defs/pack3-overlay';
import { PACK4_COLOR_EFFECTS, PACK4_DISTORT_EFFECTS, PACK4_STYLIZE_EFFECTS } from './defs/pack4';
import { STYLIZE_EFFECTS } from './defs/stylize';
import type { EffectCategory, EffectDef } from './types';

/** every effect, in the order the effects tab shows them */
export const EFFECTS: EffectDef[] = [
  ...MOTION_EFFECTS,
  ...PACK2_MOTION_EFFECTS,
  ...BLUR_EFFECTS,
  ...PACK2_BLUR_EFFECTS,
  ...PACK3_BLUR_EFFECTS,
  ...COLOR_EFFECTS,
  ...PACK2_COLOR_EFFECTS,
  ...PACK4_COLOR_EFFECTS,
  ...DISTORT_EFFECTS,
  ...PACK2_DISTORT_EFFECTS,
  ...PACK4_DISTORT_EFFECTS,
  ...STYLIZE_EFFECTS,
  ...PACK2_STYLIZE_EFFECTS,
  ...PACK4_STYLIZE_EFFECTS,
  ...PACK3_OVERLAY_EFFECTS,
  ...orbital,
  helix,
  spectrumRing,
  ...GRADE_DEFS,
];

const byId = new Map(EFFECTS.map((e) => [e.id, e]));

export function getEffect(id: string): EffectDef | undefined {
  return byId.get(id);
}

export function effectsInCategory(category: EffectCategory): EffectDef[] {
  return EFFECTS.filter((e) => e.category === category);
}

/** value of a param for a clip's saved params (falls back to the default, clamped to the range) */
export function effectParamValue(def: EffectDef, params: Record<string, number>, key: string): number {
  const p = def.params.find((q) => q.key === key);
  if (!p) return 0;
  const v = params[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) return p.default;
  return Math.min(p.max, Math.max(p.min, v));
}
