/**
 * core data model. everything in a project is plain json (serializable to indexeddb).
 * all times are in SECONDS unless a name says otherwise.
 */

export type MediaKind = 'video' | 'audio' | 'image' | 'lut';

/** what a lut media holds, read at import (lib/cube.ts) */
export interface LutInfo {
  /** points per side of the 3d table, 0 = none (2..65) */
  size3: number;
  /** points of the 1d table, 0 = none (2..65536) */
  size1: number;
  /** the TITLE line of the file */
  title?: string;
}

/** metadata for an imported file. the blob itself lives in indexeddb + the runtime registry. */
export interface MediaAsset {
  id: string;
  name: string;
  kind: MediaKind;
  mime: string;
  /** bytes */
  size: number;
  /** seconds. 0 for images. */
  duration: number;
  /** pixels. 0 for audio. */
  width: number;
  height: number;
  /** true for audio assets and for video assets that carry an audio track. */
  hasAudio: boolean;
  createdAt: number;
  /** the marked part of a video or audio file, seconds into the file, [in, out); either may be missing.
   *  set with setMediaMarks, read with marksOf. not undo history. never on pictures */
  marks?: InOutRange;
  /** kind 'lut' only. duration, width and height are 0, hasAudio false */
  lut?: LutInfo;
}

/** what of a media a new clip takes: both (default), the picture alone (sound muted) or the sound alone (an audio clip) */
export type ClipParts = 'both' | 'picture' | 'sound';

/** the part of a media a new clip takes. missing keys = today's whole clip */
export interface ClipTake {
  range?: InOutRange | null;
  parts?: ClipParts;
}

/**
 * 'video' tracks hold video, image, text, effect and camera clips (anything visual).
 * 'audio' tracks hold audio clips only.
 * in project.tracks, index 0 is the TOP row of the timeline and the TOP visual layer.
 * all video tracks come before all audio tracks.
 */
export type TrackKind = 'video' | 'audio';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  /** audio from this track is silenced. */
  muted: boolean;
  /** visuals from this track are not drawn (video tracks only). */
  hidden: boolean;
  /** clips on this track cannot be selected/moved/edited. */
  locked: boolean;
  /** fader level, linear: 1 = as recorded, 0 = off, at most MAX_TRACK_GAIN (+12 db). missing = 1, never stored as 1 */
  volume?: number;
  /** where the track sits: -1 left .. 1 right. missing = 0 (the middle), never stored as 0 */
  pan?: number;
  /** the row height on the timeline in css px, 28..240 whole. missing = the kind default (video 56, audio 48), never stored equal to it. a view setting: not an undo step */
  height?: number;
  /** false: ripple, insert and extract on other tracks leave this track where it is. missing = on, never stored as true */
  syncLock?: boolean;
}

/** the output strip: the level of the whole mix, what gets exported */
export interface MixOutput {
  volume: number;
}

/**
 * visual placement on the canvas.
 * x/y: offset of the element center from the canvas center, in canvas pixels.
 * scale: 1 means "contain" fit for media (largest size that fits fully inside the canvas),
 *        and natural size for text.
 * scaleX / scaleY / scaleZ: a stretch of one axis on top of scale (missing = 1). the clip's box is
 *        (size at scale 1) x scale x scaleX wide and x scale x scaleY high. scaleZ is the depth of a 3d solid
 *        or of extruded text. a stretch is the clip's own: clips attached to it follow scale only.
 * rotation: degrees, clockwise.
 * opacity: 0..1
 */
export interface Transform {
  x: number;
  y: number;
  scale: number;
  /** stretch along the clip's own x axis, on top of scale. missing = 1. read it with stretchX. */
  scaleX?: number;
  /** stretch along the clip's own y axis, on top of scale. missing = 1. read it with stretchY. */
  scaleY?: number;
  /** stretch of the depth of a 3d solid / extruded text, on top of scale. missing = 1. read it with stretchZ. */
  scaleZ?: number;
  rotation: number;
  opacity: number;
  /** 3d only (clip.threeD). depth in project pixels: + is away from the viewer, 0 = the canvas plane. */
  z?: number;
  /** 3d only. degrees. tilt: + leans the top edge away. */
  rotX?: number;
  /** 3d only. degrees. turn: + faces the plane to the right (its right edge moves away). */
  rotY?: number;
}

/**
 * 3d: 'camera' keeps the plane facing the camera position (a billboard), 'cameraY' does the same but
 * stays upright (only turns left / right). 'clip' faces the center of another clip (Spatial.lookTarget),
 * wherever that one moves; without a valid target it behaves like 'none'.
 * rotation / tilt / turn are applied on top.
 */
export type LookAt = 'none' | 'camera' | 'cameraY' | 'clip';

export type Easing = 'linear' | 'ease' | 'ease-in' | 'ease-out' | 'hold' | 'back' | 'bounce' | 'elastic' | 'bezier';

/** one side of a keyframe's handle in the graph. speed: stored units per second of timeline time right at the key, signed.
 *  influence: how far the handle reaches toward the neighbour key, as a share of the time between them (0.001 .. 1) */
export interface KeyHandle { speed: number; influence: number }

export interface Keyframe {
  /** clip-local seconds (0 = the clip's start) */
  t: number;
  v: number;
  /** how the value travels from this key to the next one */
  ease: Easing;
  /** the handle arriving at this key. only when the key before has ease 'bezier' */
  in?: KeyHandle;
  /** the handle leaving this key. only when ease is 'bezier' and a next key exists */
  out?: KeyHandle;
}

/** animated properties of a clip: property name -> keys sorted by time. see lib/anim.ts. */
export type Keyframes = Record<string, Keyframe[]>;

interface ClipBase {
  id: string;
  trackId: string;
  /** position on the timeline */
  start: number;
  /** length on the timeline (already accounts for speed) */
  duration: number;
  name: string;
  /** seconds of fade at the head/tail. affects opacity for visuals and gain for audio. */
  fadeIn: number;
  fadeOut: number;
  /** keyframe animation. a property listed here ignores its static value. see lib/anim.ts. */
  keyframes?: Keyframes;
  /**
   * clips with the same group id belong together: clicking one selects them all (see lib/links.ts
   * expandGroups), so they move, copy and delete as one. missing = not grouped.
   */
  group?: string;
}

/**
 * what a 3d clip is wrapped on. every shape shows the clip's picture on each face, unlit unless the clip is lit (Spatial.lit).
 * capsule = a tube with round ends. prism / hexagon / star / heart = that outline pushed back along z
 * (thickness = shapeDepth): the picture on the front and the back face, a side all around.
 */
export type Shape3D = 'plane' | 'box' | 'sphere' | 'cylinder' | 'cone' | 'pyramid' | 'torus' | 'capsule' | 'prism' | 'hexagon' | 'star' | 'heart';

export const SHAPES_3D: Shape3D[] = ['plane', 'box', 'sphere', 'cylinder', 'cone', 'pyramid', 'torus', 'capsule', 'prism', 'hexagon', 'star', 'heart'];

/**
 * a transition INTO a clip from whatever was on its track right before it (or from nothing).
 * it is centered on the clip's start: half of `duration` before the cut, half after.
 * `id` is a transition in engine/transitions/registry.
 */
export interface Transition {
  id: string;
  /** seconds, whole length */
  duration: number;
}

/** how a sound fade or a crossfade runs: power = equal power (sin / cos), linear = straight, smooth = slow at both ends */
export type FadeShape = 'power' | 'linear' | 'smooth';
export const FADE_SHAPES: readonly FadeShape[] = ['power', 'linear', 'smooth'];
export const isFadeShape = (v: unknown): v is FadeShape => v === 'power' || v === 'linear' || v === 'smooth';
/** the sound of the clip before fades into this clip's sound across the edit where this clip starts */
export interface Crossfade {
  /** timeline seconds before the edit (this clip's media before its first frame). 0..MAX_CROSSFADE_SIDE */
  before: number;
  /** timeline seconds after the edit (the clip before's media after its last frame) */
  after: number;
  /** missing = 'power' */
  shape?: FadeShape;
  /** a video clip: both sides follow its transition while it has one */
  withTransition?: true;
}
export const MAX_CROSSFADE_SIDE = 10;
export const DEFAULT_CROSSFADE = 0.25;

/**
 * how a clip's picture mixes with what is already under it. 'normal' = plain alpha.
 * 2d clips use the canvas composite operation of the same idea; 3d clips support them through the
 * gl blend state where possible (see engine/draw.ts).
 */
export type BlendMode = 'normal' | 'add' | 'screen' | 'multiply' | 'overlay' | 'darken' | 'lighten' | 'difference';

export const BLEND_MODES: BlendMode[] = ['normal', 'add', 'screen', 'multiply', 'overlay', 'darken', 'lighten', 'difference'];

/** how much of each edge of a clip's picture is cut off, as a fraction of its own width / height (0..1) */
export interface Crop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** which edges of a clip bend round: 'width' = the left and right edges (missing = width), 'height' = the top and bottom */
export type BendAlong = 'width' | 'height';
export const BEND_ALONG: BendAlong[] = ['width', 'height'];

/**
 * a clip rolled round a tube, keeping its length (engine/scene3d/bend.ts). planes only: a 3d solid ignores it.
 * angle = degrees of arc over the bent length (keyable as bend.angle): + brings the ends toward the viewer, - pushes
 * them away, 360 closes a tube.
 */
export interface ClipBend {
  /** -360..360 */
  angle: number;
  /** missing = 'width' */
  along?: BendAlong;
  /** where the clip stays flat and in place: a share of the bent length from the clip's middle, -1..1. missing = 0 (the middle) */
  center?: number;
  /** px of the clip's own plane the angle is spread over (the length of the row it is bent with), 1..100000. missing = the clip's own length */
  span?: number;
}

/**
 * a ready-made motion for a whole clip (video, image, shape, text). `id` is a motion in engine/clipAnim.
 * in / out: `duration` = how long the entrance / exit takes (seconds). loop: seconds per cycle.
 * it is applied on top of the clip's own transform / keyframes and never changes the stored values.
 */
export interface ClipAnim {
  id: string;
  duration: number;
  /**
   * the 'direction' loop only (the clip stays put, its picture drifts inside its own frame and wraps round): which way
   * the picture drifts, degrees in the picture's own axes. 0 = right, 90 = down. missing = 0
   */
  angle?: number;
  /** the 'direction' loop only: how much of the picture drifts past per cycle, percent. 100 = one whole repeat (seamless). missing = 100 */
  distance?: number;
  /** the 'direction' loop only: a smear along the drift, percent of the picture. 0 / missing = sharp */
  blur?: number;
  /** the 'direction' loop only: true = there and back smoothly, false / missing = one way on and on */
  pingPong?: boolean;
}

/**
 * motion blur for one clip: the clip is drawn several times across the time the shutter is open and
 * the copies are averaged, so whatever moves it (keyframes, motions, its parent) leaves a trail.
 * the picture itself (a video frame) is not blurred, only its movement. see engine/draw.ts.
 */
export interface ClipMotionBlur {
  /** how long the shutter stays open, in frames. 0.5 = the classic 180 degree shutter. 0..2 */
  shutter: number;
  /** how many copies are averaged. 2..32 */
  samples: number;
  /**
   * the kind of blur. missing = 'even'.
   * 'even'  = every moment of the open shutter counts the same: the classic smooth smear.
   * 'trail' = the clip itself stays sharp and bright where it is now and leaves a tail that fades out
   *           behind it (the weights fall off toward the past, nothing from the future).
   * 'ghost' = a few separate see-through copies behind the clip instead of a smear (a strobe look):
   *           at most 5 copies spread over the shutter, however many samples are set.
   */
  style?: MotionBlurStyle;
}

export type MotionBlurStyle = 'even' | 'trail' | 'ghost';
export const MOTION_BLUR_STYLES: MotionBlurStyle[] = ['even', 'trail', 'ghost'];

/** color correction of one clip's picture. every value at 0 changes nothing. see engine/clipLook.ts. */
export interface ClipAdjust {
  /** -1..1 */
  brightness: number;
  /** -1..1 */
  contrast: number;
  /** -1..1 (-1 = gray) */
  saturation: number;
  /** degrees, -180..180 */
  hue: number;
  /** -1 (cool) .. 1 (warm) */
  temperature: number;
}

/** make one color of a clip's picture see-through (green screen). see engine/clipLook.ts. */
export interface ChromaKey {
  /** css hex color to remove */
  color: string;
  /** how far from the color still counts, 0..1 */
  tolerance: number;
  /** width of the soft edge, 0..1 */
  softness: number;
  /** how strongly the key color is taken out of what stays (edges, reflections), 0..1 */
  spill: number;
}

/** a point of the grade curves: [in, out], both 0..1 */
export type GradePoint = [number, number];

/** the curves of a grade. a missing list changes nothing */
export interface GradeCurves {
  /** luma: the same amount on red, green and blue. spans x 0 to 1 */
  y?: GradePoint[];
  r?: GradePoint[];
  g?: GradePoint[];
  b?: GradePoint[];
  /** hue (x 0..1 from red toward yellow, wraps) to saturation: y 0.5 keeps, 1 doubles, 0 is gray */
  hueSat?: GradePoint[];
  /** hue to a hue turn: y 0.5 keeps, 0 and 1 are half a turn back and on */
  hueHue?: GradePoint[];
  /** luma (x 0..1) to saturation, y like hueSat */
  lumaSat?: GradePoint[];
}

/** a lut in a grade: a .cube from the media, before the wheels (first) or after the curves (last) */
export interface GradeLut {
  /** the id of a media of kind 'lut' */
  media: string;
  /** 0..1, missing = 1, stored only under 1, 4 decimals */
  mix?: number;
  /** after the curves. missing = first */
  last?: true;
  /** made for 16 to 235. missing = 0 to 255 */
  tv?: true;
}

/** the color grade of a clip. wheel numbers -1..1, missing = 0. R G B push one channel, Y is the level */
export interface ClipGrade {
  liftR?: number; liftG?: number; liftB?: number; liftY?: number;
  gammaR?: number; gammaG?: number; gammaB?: number; gammaY?: number;
  gainR?: number; gainG?: number; gainB?: number; gainY?: number;
  offsetR?: number; offsetG?: number; offsetB?: number; offsetY?: number;
  curves?: GradeCurves;
  /** see GradeLut. a missing media or an unreadable table is left out */
  lut?: GradeLut;
  /** true: kept but not shown, in preview and export. only true is stored */
  off?: boolean;
}

export type MaskShape = 'rect' | 'ellipse' | 'split' | 'band' | 'star' | 'heart';

export const MASK_SHAPES: MaskShape[] = ['rect', 'ellipse', 'split', 'band', 'star', 'heart'];

/** how a matte clip cuts the clip that names it (Spatial.matte). see engine/matte.ts */
export type MatteMode = 'alpha' | 'alpha-inv' | 'luma' | 'luma-inv';

/** another picture clip that decides where this one shows. it is not drawn on its own */
export interface ClipMatte {
  /** id of a video, image, text or shape clip */
  clip: string;
  mode: MatteMode;
}

/**
 * show only part of a clip's picture, with an optional soft edge. everything is relative to the
 * clip's own (cropped) picture, so the mask moves, scales and turns with the clip. see engine/mask.ts.
 * - rect / ellipse / star / heart: the figure of width x height centered at x, y
 * - split: a straight edge through x, y: the side the rotation points away from is hidden
 *   (rotation 0 keeps the left half, 90 keeps the top half)
 * - band: a stripe of `height` across the picture through x, y (rotation 0 = a horizontal stripe)
 */
export interface Mask {
  shape: MaskShape;
  /** center of the mask as an offset from the picture's center, in fractions of its width / height */
  x: number;
  y: number;
  /** size in fractions of the picture's width / height (1 = as big as the picture). 0..3 */
  width: number;
  height: number;
  /** degrees, clockwise */
  rotation: number;
  /** soft edge, 0..1 (a fraction of the picture's shorter side / 2) */
  feather: number;
  /** show what is outside the figure instead */
  invert: boolean;
  /** rect only: corner roundness 0..1 */
  radius?: number;
}

/** a point of a clip's own box, as fractions from its middle: x -0.5 = left edge, 0.5 = right edge, y -0.5 = top, 0.5 = bottom */
export interface Pivot {
  x: number;
  y: number;
}

/** how a clip's picture sits on a side of a solid: 'fill' covers it (cut where the proportions differ), 'fit' shows all of it (the solid's own picture around it), 'stretch' squeezes it to the side */
export type FaceFit = 'fill' | 'fit' | 'stretch';

/**
 * what a side of a 3d solid shows instead of the clip's own picture: another clip's picture (by id; `fit` missing =
 * 'fill' for a video / image, 'fit' for text / a shape) or a plain color ('#rrggbb'). the rules are in engine/scene3d/faces.ts.
 */
export type FaceFill = { clip: string; fit?: FaceFit } | { color: string };

/** shared by the clips that draw a picture (video, image, text, shape) */
interface Spatial {
  transform: Transform;
  /**
   * true = the clip is a plane in 3d space seen through the camera (transform.z / rotX / rotY apply,
   * planes hide and cut through each other by depth). false / missing = a flat 2d layer.
   */
  threeD?: boolean;
  lookAt?: LookAt;
  /** lookAt 'clip': id of the visual clip to face. null / missing / unknown id = no target. */
  lookTarget?: string | null;
  /** 3d only. missing = 'plane'. */
  shape?: Shape3D;
  /**
   * 3d only, every solid shape: thickness in project pixels at scale 1. missing = the clip's height for a
   * box and the clip's width for every other solid (as deep as wide), measured on the clip's own box
   * (a text's outline, shadow or animation room does not count).
   */
  shapeDepth?: number;
  /**
   * 3d only: how much the light of the scene shades the clip, 0..1, keyframable. the light is Project.light, or the one
   * the scene gives (engine/scene3d/light.ts). missing / null / 0 = unlit: the picture as it is. null is the same as
   * missing (what the inspector switch writes when it is off).
   */
  lit?: number | null;
  /**
   * 3d solids only: what single sides show instead of the clip's own picture, by side name (engine/scene3d/faces.ts
   * faceNames(shape); 'all' = every side without an entry of its own; null under a side's name = the own picture there
   * even when 'all' is set). missing / a name the shape does not have / an unknown clip id = the clip's own picture.
   * a clip that is shown on a side is not painted on its own.
   */
  faces?: Record<string, FaceFill | null>;
  /** transition into this clip. null / missing = a plain cut. */
  transition?: Transition | null;
  /** missing = 'normal' */
  blend?: BlendMode;
  /** cut the edges off. the picture keeps its place: cropping never moves or stretches what is left. */
  crop?: Crop | null;
  /** corner roundness of the (cropped) picture, 0..1. 1 = fully round ends (a circle for a square). */
  radius?: number;
  /** roll the clip round a tube (ClipBend). null / missing = flat. planes only */
  bend?: ClipBend | null;
  /** ready-made motion when the clip appears / leaves / while it is on screen (engine/clipAnim) */
  motionIn?: ClipAnim | null;
  motionOut?: ClipAnim | null;
  motionLoop?: ClipAnim | null;
  /**
   * id of the clip this one is attached to (a visual clip or a camera clip). the clip's own
   * transform is then relative to the parent: it moves, turns and scales with it. opacity is not
   * inherited. null / missing / unknown id / a loop = no parent. the exact rules are in engine/parent.ts.
   */
  parent?: string | null;
  /**
   * the point the clip rotates and scales around, as fractions of its own box from its middle (the box at its scale and
   * stretch, uncropped, a text without outline room). transform x / y / z say where this point is and attached clips
   * count from it. null / missing / 0 0 = the middle. each axis -10..10, a broken number counts as 0. not keyable.
   * the rules are in engine/pivot.ts.
   */
  pivot?: Pivot | null;
  /** blurs the clip's own moves (keyframes, motions, parents), 2d and 3d. a camera move is not part of it: that is what the motion blur effect layer is for. null / missing = off. */
  motionBlur?: ClipMotionBlur | null;
  adjust?: ClipAdjust | null;
  chromaKey?: ChromaKey | null;
  mask?: Mask | null;
  /** the color grade, after the color correction */
  grade?: ClipGrade | null;
  /** cut by another picture clip, the matte clip (engine/matte.ts). missing or null = no matte */
  matte?: ClipMatte | null;
}

export interface VideoClip extends ClipBase, Spatial {
  type: 'video';
  assetId: string;
  /** offset into the source where this clip begins (source seconds) */
  trimStart: number;
  /** playback rate. source time = trimStart + (t - start) * speed */
  speed: number;
  /** 0..2 linear gain */
  volume: number;
  muted: boolean;
  /** where the sound sits: -1 left .. 1 right. missing = 0. keyable as 'pan' */
  pan?: number;
  /** tempo of its sound, like an audio clip (see AudioClip) */
  bpm?: number | null;
  beatOffset?: number | null;
  /** a crossfade from the clip with sound that ends where this one starts on its track. missing or null = a hard edit */
  crossfade?: Crossfade | null;
  /** the shape of the sound of fadeIn / fadeOut. missing or null = linear. the picture always fades straight */
  fadeInShape?: FadeShape | null;
  fadeOutShape?: FadeShape | null;
}

export interface ImageClip extends ClipBase, Spatial {
  type: 'image';
  assetId: string;
}

export interface AudioClip extends ClipBase {
  type: 'audio';
  assetId: string;
  trimStart: number;
  speed: number;
  volume: number;
  muted: boolean;
  /** where the sound sits: -1 left .. 1 right. missing = 0. keyable as 'pan' */
  pan?: number;
  /** tempo of the sound in beats per minute at normal speed, detected or typed. missing or null = not known. see lib/tempo.ts */
  bpm?: number | null;
  /** source seconds where a beat falls: the beat grid runs both ways from there. missing = 0 */
  beatOffset?: number | null;
  /** a crossfade from the clip with sound that ends where this one starts on its track. missing or null = a hard edit */
  crossfade?: Crossfade | null;
  /** the shape of the sound of fadeIn / fadeOut. missing or null = linear. the picture always fades straight */
  fadeInShape?: FadeShape | null;
  fadeOutShape?: FadeShape | null;
}

export type TextAlign = 'left' | 'center' | 'right';

/** outline around the letters */
export interface TextStroke {
  color: string;
  /** thickness as a fraction of the font size (0.05 = thin, 0.2 = heavy) */
  width: number;
}

/** flat drop shadow behind the letters */
export interface TextShadow {
  color: string;
  /** 0..1 */
  opacity: number;
  /** softness as a fraction of the font size. 0 = a hard copy. */
  blur: number;
  /** offset as a fraction of the font size */
  distance: number;
  /** degrees, direction the shadow falls. 0 = right, 90 = down. */
  angle: number;
}

/**
 * a text animation. `id` is an animation in engine/textAnim.
 * in / out: `duration` = how long the entrance / exit takes (seconds).
 * loop: `duration` = seconds per cycle.
 */
export interface TextAnim {
  id: string;
  duration: number;
}

/** fill the letters with a gradient instead of one color */
export interface TextGradient {
  from: string;
  to: string;
  /** degrees. 0 = left to right, 90 = top to bottom. */
  angle: number;
}

/**
 * the words of a text take turns being the "current" word, spread over the clip's length by their
 * number of letters (so long words stay longer). see engine/text.ts.
 */
export interface TextHighlight {
  /** fill color of the lit words */
  color: string;
  /** 'word' = only the current word is lit. 'fill' = every word up to the current one stays lit. */
  mode: 'word' | 'fill';
  /** a box behind the current word (css color). null / missing = none. */
  background?: string | null;
  /**
   * seconds of the run that already happened before this clip starts. set on the right half of a split and by a
   * head trim, so the words carry on across the cut instead of starting over. missing = 0.
   */
  offset?: number;
  /** the length the run is spread over. set together with `offset` (both halves of a split keep the old length). missing = the clip's length. */
  fullDuration?: number;
}

/**
 * a running number: the text shows a number that counts from one value to another over the length
 * of the clip. every "{n}" in the clip's text is replaced by the number; a text without "{n}" shows
 * only the number. see counterValue / counterText in engine/counter.ts.
 */
export interface TextCounter {
  /** the number at the start of the clip */
  from: number;
  /** the number it ends on */
  to: number;
  /** digits after the point, 0..4 */
  decimals: number;
  /** group the digits in threes: 1,234,567. missing = false. */
  separator?: boolean;
  /** how it moves: 'linear' = steady, 'out' = fast then settling, 'in' = slow then fast, 'in-out' = slow, fast, slow, 'in-out-soft' = the same but softer. missing = 'out'. */
  ease?: 'linear' | 'out' | 'in' | 'in-out' | 'in-out-soft';
  /** seconds at the end of the clip where the final number just stays. missing = 0. */
  hold?: number;
  /**
   * how the number is written. 'number' (missing) = digits with `decimals` and `separator`.
   * 'time' = the value is seconds, written as m:ss (h:mm:ss from one hour on). `decimals` adds fractions of a
   * second (1:05.3), `separator` is ignored. a count from 90 to 0 reads 1:30 ... 0:00.
   */
  format?: 'number' | 'time';
  /**
   * every digit takes the width of the widest digit of the font, so the text around the number does not
   * jiggle while it counts. missing = false.
   */
  fixedWidth?: boolean;
  /**
   * seconds of counting that already happened before this clip starts. set on the right half of a split and
   * by a head trim, so the number carries on across the cut instead of starting over. missing = 0.
   */
  offset?: number;
  /**
   * the length the count is spread over, in seconds: the clip's length before it was split or trimmed at the
   * head. missing = the clip's own duration (making the clip longer or shorter then changes the pace).
   */
  fullDuration?: number;
}

/**
 * a solid side for the letters: the text is repeated behind itself along a direction, like block
 * letters or a long hard shadow. drawn under the fill and the outline. see engine/text.ts.
 * on a 3d text clip (threeD) the side is real depth: the letters are stacked back along z by depth x font
 * size, so they show a side whenever the clip or the camera turns. angle is not used there.
 */
export interface TextExtrude {
  /** how far the side reaches, as a fraction of the font size. 0..1 */
  depth: number;
  /** direction it reaches toward, degrees clockwise from the right (45 = down right) */
  angle: number;
  /** css color of the side */
  color: string;
}

export interface TextClip extends ClipBase, Spatial {
  type: 'text';
  text: string;
  fontFamily: string;
  /** canvas pixels at scale 1 */
  fontSize: number;
  fontWeight: 400 | 700;
  italic: boolean;
  color: string;
  /** css color for a box behind the text, or null for none */
  background: string | null;
  align: TextAlign;
  /* ---- optional style. missing = the plain look. ---- */
  /** extra space between letters as a fraction of the font size (0 = normal) */
  letterSpacing?: number;
  /** line height as a multiple of the font size. missing = 1.25 */
  lineHeight?: number;
  /** draw the text in capitals */
  uppercase?: boolean;
  stroke?: TextStroke | null;
  /**
   * a second outline around the first one (sticker / comic titles). its width is a fraction of the font size
   * like `stroke`, measured outward from the edge of the first outline (from the letters when there is no
   * first outline). drawn under the first outline and the fill. null / missing = none.
   */
  stroke2?: TextStroke | null;
  shadow?: TextShadow | null;
  /** corner roundness of the background box, 0..1 (1 = pill) */
  backgroundRadius?: number;
  /** space between the text and the edge of its box as a fraction of the font size. missing = 0.3 */
  backgroundPadding?: number;
  /** gradient fill across the whole text block. null / missing = the plain `color`. */
  gradient?: TextGradient | null;
  /**
   * curve the text along a circle: degrees of arc one line spans. + = an arch (ends hang down),
   * - = a smile (ends rise). 0 / missing = straight. 360 = a full ring.
   */
  curve?: number;
  /** wrap lines longer than this (canvas pixels at scale 1). 0 / missing = only break at line breaks. */
  wrapWidth?: number;
  /** karaoke: the words light up one after another over the length of the clip. null / missing = off. */
  highlight?: TextHighlight | null;
  /** block letters / long shadow. null / missing = off. */
  extrude?: TextExtrude | null;
  /** a running number inside the text. null / missing = off. */
  counter?: TextCounter | null;
  /** a line under every line of text, in the fill color, about 1/14 of the font size thick. missing = false. */
  underline?: boolean;
  /** a line through the middle of every line of text. missing = false. */
  strike?: boolean;
  /**
   * hollow letters: the fill is left out and only the outline shows (what is behind the text shows through
   * the letters). needs an outline (`stroke`); without one the text draws a thin outline in the fill color
   * (about 1/30 of the font size) so it never disappears. missing = false.
   */
  hollow?: boolean;
  /**
   * the background box (`background`) is drawn once per line, each hugging its own line's width
   * (the caption / label look), instead of one box around the whole block. missing = false.
   */
  backgroundPerLine?: boolean;
  /* ---- animation ---- */
  animIn?: TextAnim | null;
  animOut?: TextAnim | null;
  animLoop?: TextAnim | null;
}

export type ShapeKind = 'rect' | 'ellipse' | 'triangle' | 'polygon' | 'star' | 'heart' | 'arrow' | 'line';

export const SHAPE_KINDS: ShapeKind[] = ['rect', 'ellipse', 'triangle', 'polygon', 'star', 'heart', 'arrow', 'line'];

/** outline of a shape */
export interface ShapeStroke {
  color: string;
  /** canvas pixels at scale 1 */
  width: number;
}

/**
 * a drawn shape: a solid or gradient filled figure. it is a visual clip like an image (transform,
 * 3d, transitions, crop, blend all work). a full-canvas rect is a solid background.
 * `radius` (Spatial) rounds the corners of a rect.
 */
export interface ShapeClip extends ClipBase, Spatial {
  type: 'shape';
  kind: ShapeKind;
  /** size of the shape's box in canvas pixels at scale 1 */
  width: number;
  height: number;
  /** fill color. also the first gradient color. */
  color: string;
  /** second gradient color. null / missing = flat fill. */
  color2?: string | null;
  /** degrees. 0 = left to right, 90 = top to bottom. missing = 90. */
  gradientAngle?: number;
  /** true = the gradient runs from the center outwards */
  gradientRadial?: boolean;
  /** false = no fill, only the outline. missing = true. */
  filled?: boolean;
  stroke?: ShapeStroke | null;
  /** polygon: number of corners (3..12, missing = 6). star: number of points (3..12, missing = 5). */
  points?: number;
  /** star: inner radius as a fraction of the outer one (0.1..0.95, missing = 0.45) */
  inner?: number;
  /**
   * draw on: the part of the outline that is drawn, as shares of its length (0..1) measured from the
   * shape's start point in drawing direction. missing = 0 and 1 = the whole outline. both can be keyframed
   * (drawEnd from 0 to 1 draws the line on, drawStart from 0 to 1 wipes it off behind). only the outline
   * (stroke) and the kinds 'line' and 'arrow' follow it; a fill is not cut. an arrow keeps its head at the
   * drawn end.
   */
  drawStart?: number;
  drawEnd?: number;
}

/**
 * an effect clip is an adjustment layer: while it is active it changes the picture made by
 * everything BELOW its track (lower video tracks + the background). it lives on a video track.
 * the look is animated by the clip-local time, so preview and export always match.
 */
export interface EffectClip extends ClipBase {
  type: 'effect';
  /** id of an effect in engine/effects/registry. unknown ids are skipped. */
  effect: string;
  /** overall strength 0..1. also scaled by fadeIn / fadeOut. */
  amount: number;
  /** values keyed by the effect's param keys. missing keys use the effect's default. */
  params: Record<string, number>;
  /** varies the random parts (shake path, noise) between clips */
  seed: number;
  /**
   * seconds added to the clip-local time that animates the look. set on the right half when an
   * effect clip is split, so the animation carries on across the cut instead of starting over.
   */
  timeOffset?: number;
  /**
   * the length of the effect before it was split or trimmed at the head, in seconds. effects that
   * spread a move over their whole length (whip) keep reading this, so the move carries on across a
   * cut instead of being squeezed into each half. missing = the clip's own duration.
   */
  fullDuration?: number;
  /**
   * id of ONE visual clip (video, image, text, shape) this effect is put on. null / missing = the
   * normal adjustment layer: everything under the effect's track. with a target the effect changes
   * only that clip's picture, wherever the two tracks are in the stack, while both clips are on
   * screen; the rest of the frame is left alone. an unknown id, a target that is not a visual clip
   * or the effect itself = the effect does nothing. see engine/draw.ts.
   */
  target?: string | null;
  /**
   * follow the tempo (bpm) of a clip with sound, evaluated when a frame is drawn (nothing is baked into keyframes).
   * missing / null = off. see lib/tempo.ts (EffectBeat) and engine/draw.ts (effectPassAt).
   * - source: id of the clip whose tempo to follow. missing / null / a clip that has no tempo any more = the sound under the effect.
   * - every: one cycle every this many beats.
   * - pulse: 0..1. the strength hits full on every cycle line and falls off until the next one.
   * - lock: only for effects that repeat on their own (EffectDef.sync): their rhythm follows the cycle.
   */
  beat?: { source?: string | null; every: number; pulse: number; lock: boolean } | null;
  /**
   * an effect that moves loops over its clip, so its last frame runs into its first (engine/effects/loop.ts).
   * missing = on, false = off: it runs on plain seconds like before. a beat lock wins over it.
   */
  loop?: boolean;
  /** read by the grade effect only */
  grade?: ClipGrade | null;
}

/**
 * the 3d camera for its time range. lives on a video track; when several are active the one on the
 * highest track wins. without a camera clip the home camera is used (straight on, the canvas plane
 * fills the frame). every value is an offset from that home pose and can be keyframed.
 */
export interface CameraClip extends ClipBase {
  type: 'camera';
  /** position offset in project pixels: +x right, +y down, +z forward (toward the scene) */
  x: number;
  y: number;
  z: number;
  /** degrees. pan + looks right, tilt + looks up, roll + turns clockwise. */
  pan: number;
  tilt: number;
  roll: number;
  /** vertical field of view in degrees (home = 50). smaller zooms in. */
  fov: number;
  /**
   * id of a visual clip the camera keeps looking at (its center, wherever it moves). pan / tilt are
   * added on top as an offset. null / missing / unknown id = no target.
   */
  target?: string | null;
  /**
   * depth of field: 3d clips go soft the farther they are from the focus distance, like a real lens.
   * focusStrength 0 / missing = off (everything sharp, the old look). 1 = strong. only 3d clips are affected,
   * flat 2d layers stay sharp.
   */
  focusStrength?: number;
  /** distance from the camera (project pixels, along its view direction) that is sharp. missing = the home distance (where z = 0 sits for the home camera). */
  focusDistance?: number;
  /** depth around the focus distance (project pixels) that stays fully sharp. missing = 0. */
  focusRange?: number;
  /** true = the focus distance follows the clip the camera looks at (`target`) and focusDistance is ignored while there is a target */
  focusOnTarget?: boolean;
}

/**
 * distance haze for the 3d space: 3d clips blend toward `color` the farther they are from the camera,
 * which gives an unlit scene depth. 2d layers are never fogged.
 */
export interface SceneFog {
  /** css hex color, usually the project background */
  color: string;
  /** distance from the camera (project pixels) where the haze starts */
  near: number;
  /** distance where it reaches `amount` */
  far: number;
  /** strongest haze, 0..1 */
  amount: number;
}

/**
 * the light that lit 3d clips get (Spatial.lit): a sky dome (what shines down, sideways and up) and one sun. colors are
 * css hex. the math is in engine/scene3d/light.ts.
 */
export interface SceneLight {
  /** light from above */
  sky: string;
  /** light from the sides: what a clip facing the camera gets */
  horizon: string;
  /** light from below */
  ground: string;
  /** share of the sun in the light, 0..1. 0 = the dome only */
  sun: number;
  sunColor: string;
  /** where the sun stands around the scene, degrees -180..180. 0 = behind the camera, 90 = to the right */
  sunTurn: number;
  /** how high the sun stands, degrees 0..90. 90 = straight above */
  sunHeight: number;
}

/**
 * a skybox: a cube map drawn behind every layer, far away, that turns with the camera. made of image media of the
 * project. 3d clips with lit take their light from it (light) unless the project has an own light. the math is in
 * engine/scene3d/sky.ts.
 */
export interface SceneSky {
  /** one picture with all six sides: a cross 4:3, a tall cross 3:4, a strip 6:1 or a column 1:6 (its shape says which). or faces */
  asset?: string;
  /** six pictures, one per side, in the order right, left, top, bottom, front, back (px nx py ny pz nz). or asset */
  faces?: string[];
  /** with faces: quarter turns clockwise per side, 0..3, same order. missing = none */
  turns?: number[];
  /** degrees -180..180, like a camera pan: 90 = the right side (px) is ahead of the home camera */
  turn: number;
  /** 0..2, 1 = as the pictures are */
  brightness: number;
  /** 0..1, softens the sky. 0 = sharp */
  blur: number;
  /** the light lit 3d clips get from it at turn 0 and brightness 1. measured from the pictures when the sky is set, never while rendering */
  light: SceneLight;
}

/** a named point on the timeline (snaps, jump with shortcuts) */
export interface Marker {
  id: string;
  /** timeline seconds */
  time: number;
  name: string;
}

export type Clip = VideoClip | ImageClip | AudioClip | TextClip | ShapeClip | EffectClip | CameraClip;
export type ClipType = Clip['type'];
export type VisualClip = VideoClip | ImageClip | TextClip | ShapeClip;
export type MediaClip = VideoClip | ImageClip | AudioClip;
/** clips that read from a timed source (have trimStart/speed/volume) */
export type TimedClip = VideoClip | AudioClip;

/**
 * the timeline in / out marks (i / o). in is the first moment inside, out the first moment after, so the range is
 * [in, out). either may be missing. not part of undo. read it through src/lib/inOut.ts, never raw.
 */
export interface InOutRange {
  in?: number;
  out?: number;
}

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** canvas size in pixels */
  width: number;
  height: number;
  fps: number;
  /** css color drawn behind everything (unless the canvas is transparent) */
  background: string;
  /**
   * true = a transparent canvas: no background, see-through where nothing is drawn. the preview shows a checkerboard
   * there and the export dialog starts with a see-through background (webm / png; a file that cannot be see-through
   * gets the background color). missing = false: the background color, as always.
   */
  transparent?: boolean;
  assets: MediaAsset[];
  tracks: Track[];
  clips: Clip[];
  /** sorted by time. missing = none. */
  markers?: Marker[];
  /** the timeline in / out marks. missing = none (every project made before this) */
  range?: InOutRange;
  /** haze over the 3d space. null / missing = none. */
  fog?: SceneFog | null;
  /** the light of lit 3d clips. null / missing = taken from the sky when there is one, else from the scene: the background, the filled 2d shapes under the lowest 3d clip and the fog. */
  light?: SceneLight | null;
  /** a skybox behind every layer. null / missing = none: the background as always. */
  sky?: SceneSky | null;
  /** the output level. missing or null = 0 db */
  output?: MixOutput | null;
}

/** lightweight row for the projects screen */
export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  width: number;
  height: number;
  fps: number;
  duration: number;
  clipCount: number;
}

export const DEFAULT_TRANSFORM: Transform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };

/** the smallest and the largest value of scale and of each stretch */
export const MIN_SCALE = 0.01;
export const MAX_SCALE = 100;

/**
 * a missing or broken value is no stretch. every other value is held inside the range: a keyed stretch can pass below zero
 * for a few frames (the back and elastic easings swing past their end), and that must read as "almost nothing", not as 1.
 */
function stretchOf(v: number | undefined): number {
  if (v === undefined || !isFinite(v)) return 1;
  return v < MIN_SCALE ? MIN_SCALE : v > MAX_SCALE ? MAX_SCALE : v;
}
/** the stretch of a transform along x (1 = none). multiply it onto scale for the width. */
export function stretchX(t: { scaleX?: number }): number {
  return stretchOf(t.scaleX);
}
/** the stretch of a transform along y (1 = none) */
export function stretchY(t: { scaleY?: number }): number {
  return stretchOf(t.scaleY);
}
/** the stretch of a transform along z: the depth of a solid or of extruded text (1 = none) */
export function stretchZ(t: { scaleZ?: number }): number {
  return stretchOf(t.scaleZ);
}
/** true when a transform is stretched on any axis */
export function isStretched(t: { scaleX?: number; scaleY?: number; scaleZ?: number }): boolean {
  return stretchOf(t.scaleX) !== 1 || stretchOf(t.scaleY) !== 1 || stretchOf(t.scaleZ) !== 1;
}

export const MIN_CLIP_DURATION = 0.05;
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;

export function isVisualClip(c: Clip): c is VisualClip {
  return c.type === 'video' || c.type === 'image' || c.type === 'text' || c.type === 'shape';
}
export function isShapeClip(c: Clip): c is ShapeClip {
  return c.type === 'shape';
}
export function isCameraClip(c: Clip): c is CameraClip {
  return c.type === 'camera';
}
export function isEffectClip(c: Clip): c is EffectClip {
  return c.type === 'effect';
}
export function isMediaClip(c: Clip): c is MediaClip {
  return c.type === 'video' || c.type === 'image' || c.type === 'audio';
}
export function isTimedClip(c: Clip): c is TimedClip {
  return c.type === 'video' || c.type === 'audio';
}
/** which track kind a clip type must live on */
export function trackKindForClip(type: ClipType): TrackKind {
  return type === 'audio' ? 'audio' : 'video';
}
