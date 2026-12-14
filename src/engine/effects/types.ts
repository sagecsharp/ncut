/**
 * effects = full-frame webgl2 post passes. an effect is a small glsl function plus a list of
 * number params. the same code runs in the live preview, the export and the effects tab thumbnails.
 *
 * ## writing an effect (the glsl contract)
 *
 * `glsl` must define exactly:   vec4 effect(vec2 uv)
 *   uv is 0..1 across the frame, (0,0) = TOP LEFT, y grows DOWN. return the color of that pixel.
 *
 * available (declared by the prelude in glsl.ts):
 *   tex(vec2 uv)        the picture below the effect. clamp-to-edge: sampling outside 0..1 repeats
 *                       the edge pixels of the frame, not of the clip (that is the look we want when a
 *                       picture moves or zooms out)
 *   u_time              seconds since the effect clip started
 *   u_duration          length of the effect clip in seconds
 *   u_amount            strength 0..1 (clip amount x fade in/out)
 *   u_seed              0..1000, different per clip. offset your noise with it
 *   u_size              project size in project pixels (1920x1080...). use it for pixel sized things
 *   u_res               size of the real render target in pixels (smaller than u_size in the preview)
 *   p_<key>             one float uniform per entry of `params`
 *   helpers             PI, TAU, aspect(), hash11/hash21/hash22/hash31, noise1, noise2, fbm, snoise1,
 *                       rot(), luma(), hsv2rgb(), rgb2hsv(), xform(), sat()
 *                       unpm(), repm(), pick3() (effects with alpha only, see glsl.ts)
 *
 * rules:
 *  1. identity at u_amount = 0, and continuous in u_amount. fades ramp the effect in and out, so
 *     scale every displacement / mix by u_amount. no popping.
 *  2. deterministic: the output depends only on uv, the uniforms and the params. no gl_FragCoord
 *     (it flips between passes), no derivatives of time. random things come from hash(...) of
 *     u_seed and of a stepped time like floor(u_time * rate).
 *  3. resolution independent: the preview renders smaller than the export. express sizes as a
 *     fraction of the frame (uv units) or in project pixels through u_size, never in u_res pixels,
 *     so a 540p preview and a 4k export look the same.
 *     u_res is only for sampling footprints (1.0 / u_res = one real texel).
 *  4. keep it cheap: one pass, at most ~32 texture taps, loops with constant bounds.
 *  5. correct aspect: circles must stay round on 16:9 and 9:16. work in aspect-corrected space
 *     (multiply x by aspect()) for radial / rotational math, see xform().
 *  6. the output is opaque: return rgb in 0..1, the alpha is forced to 1. an effect with `alpha` ('moves' or 'own') is
 *     also built to run on the premultiplied picture of one clip: there tex() gives premultiplied colour and the alpha
 *     it returns is the new outline. write it with the helpers and the rules in glsl.ts (unpm, repm, pick3). in the
 *     plain build those helpers are identities, so the same code is the old maths on an opaque frame.
 */

import type { GradeData } from '../grade';

export type EffectCategory = 'motion' | 'blur' | 'color' | 'distort' | 'stylize' | 'overlay';

export const EFFECT_CATEGORIES: { id: EffectCategory; label: string }[] = [
  { id: 'motion', label: 'motion' },
  { id: 'blur', label: 'blur' },
  { id: 'color', label: 'color' },
  { id: 'distort', label: 'distort' },
  { id: 'stylize', label: 'stylize' },
  { id: 'overlay', label: 'overlay' },
];

/**
 * what an effect does to the outline of a clip it is put on (EffectClip.target). on an adjustment layer the frame is
 * opaque and every kind runs the same plain way.
 *  - keep (no `alpha`): it recolours in place. on a clip its result is cut to the outline the clip has.
 *  - moves: it moves, spreads or smears pixels (motion, blur, distortion, the looks that shift, bend or glow). the
 *    shader carries the alpha, so the outline moves with the picture.
 *  - own: it makes see-through holes (chroma key). without target it keys the video or picture right under it.
 */
export type EffectAlpha = 'keep' | 'moves' | 'own';

/** which build of an effect's shader runs (runner.ts fragmentSource). see glsl.ts */
export type EffectVariant = 'plain' | 'alpha' | 'cut';

export interface EffectParam {
  /** glsl-safe identifier: lowercase letters, digits (not first), camelCase. the uniform is p_<key>. */
  key: string;
  /** short lowercase label for the inspector */
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  /** shown after the value: '%', 'x', 'deg', 'hz', 's', 'px' */
  unit?: string;
  /**
   * a choice instead of a slider: the value is an index into these labels (0, 1, 2...).
   * min = 0, max = options.length - 1, step = 1. the inspector shows a select.
   */
  options?: string[];
}

/**
 * a temporal effect looks at the picture below it at several moments instead of one (motion blur,
 * echo). the frame renderer draws the layers below once per sample and blends them by weight.
 */
export interface TemporalSample {
  /** seconds relative to the frame time */
  offset: number;
  /** relative weight (normalized by the renderer) */
  weight: number;
}

export interface EffectDef {
  /** stable id saved in projects. lowercase-kebab. never rename once shipped. */
  id: string;
  /** lowercase display name */
  name: string;
  category: EffectCategory;
  /** what the effect does to the outline of a clip it is put on. missing = keep. see EffectAlpha */
  alpha?: Exclude<EffectAlpha, 'keep'>;
  /** one short lowercase line for tooltips */
  description: string;
  params: EffectParam[];
  /** glsl source defining `vec4 effect(vec2 uv)`. see the contract at the top of this file. */
  glsl: string;
  /** clip-local time in seconds that shows the effect well (for the still thumbnail). default 1. */
  posterTime?: number;
  /**
   * effects that repeat on their own: `param` (a number param in hz, never a choice) times `cycles` is how often the look
   * repeats per second, with phase 0 at u_time = 0. "lock" (EffectClip.beat) replaces that param by one that makes a cycle
   * as long as the beat cycle. only set it where the glsl is periodic (or steps) in u_time at exactly that rate.
   */
  sync?: { param: string; cycles: number };
  /**
   * an effect with `sync` that also moves in a way the sync param does not drive (a wandering centre, a spin with its
   * own rate): true makes its loop mix as well as fit (effects/loop.ts 'both'), so its end still runs into its start.
   */
  loopMix?: boolean;
  /**
   * temporal effects only: the moments to blend for one frame. when present the frame renderer blends
   * the layers below at these times and `glsl` is only used for the effects tab thumbnail.
   * `quality` is 1 for export and lower for the live preview (use fewer samples).
   * `time` is the project time of the frame in seconds. effects that need to know where on the timeline
   * they are (strobe holds frames on a fixed grid) read it. it is optional: older callers do not pass it,
   * an effect that needs it returns no samples without it.
   */
  temporal?: (params: Record<string, number>, amount: number, fps: number, quality: number, time?: number) => TemporalSample[];
}

/** one effect to run on a frame */
export interface EffectPass {
  def: EffectDef;
  /** seconds since the effect clip started */
  time: number;
  /** length of the effect clip */
  duration: number;
  /** 0..1 strength after fades */
  amount: number;
  seed: number;
  /** param values. missing keys fall back to the def's default. */
  params: Record<string, number>;
  /** the grade effect only: its wheels and curves as uniforms (engine/grade.ts) */
  grade?: GradeData;
  /**
   * an effect that loops by a mix (effects/loop.ts 'blend'): the second time effect() runs at, and how much of that
   * look shows (0..1). missing = no mix.
   */
  loopTime?: number;
  loopMix?: number;
}
