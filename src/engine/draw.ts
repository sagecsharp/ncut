/**
 * the frame renderer. draws one frame of a project onto a 2d canvas (effects, transitions and 3d
 * clips run on the gpu, see engine/effects, engine/transitions and engine/scene3d).
 * shared by the live preview and the exporter so both always look the same.
 * it does not know where pixels come from: the caller passes a resolver that returns the
 * current image for a video/image clip (a <video>, <img>, ImageBitmap, VideoFrame, canvas...).
 */
import { fitRate } from './loopFit';
import { type LoopSpan, effectLoopKind, loopBlendMix, loopSpanOf } from './effects/loop';
import type { BlendMode, Clip, ClipMotionBlur, Crop, EffectClip, ImageClip, Project, ShapeClip, TextClip, Transform, VideoClip, VisualClip } from '../types';
import { isVisualClip, stretchX, stretchY, stretchZ } from '../types';
import { clipEnd, fadeFactor, sourceTimeAt } from '../lib/timelineOps';
import { createCanvas } from '../lib/canvas';
import { animatesPicture, noteRawClip, resolveClip } from '../lib/anim';
import { blurPlan } from './blurStyle';
import { beatGridOf } from './beatFx';
import { type BeatGrid, LINE_NUDGE, cycleLength, cyclePhase, parseEffectBeat, pulseEnvelope } from '../lib/tempo';
import { applyClipMotion, contentDrift, hasClipMotion } from './clipAnim';
import { type BindTarget, type OwnLayer, type TargetIndex, bindOwnLayers, clampIntoClip, effectsOnClip, isTargetedEffect, needsAlphaRun, ownLayers, targetIndex, withOwnLayers } from './clipFx';
import { resolveCounter } from './counter';
import { clipLookSignature, clipLookTexture, hasClipLook, isKeyActive, releaseClipLook } from './clipLook';
import { hasMask, maskSignature, maskedPicture, releaseMaskResources } from './mask';
import { StillCopies, keptStep } from './stillCopies';
import { clipLookPoint, parentModelMatrix, worldTransformOf } from './parent';
import { type TransitionSpan, transitionSpan } from '../lib/transitions';
import { getEffect } from './effects/registry';
import { GRADE_LUT_DEF } from './effects/defs/grade';
import { GRADE_EFFECT } from '../lib/gradeData';
import { gradeData } from './grade';
import { type LutLookup, withLuts } from './lutScope';
import { MATTE_LUMA_PASS, isInverted, matteTable, type MatteRef, type MatteTable } from './matte';
import { releaseEffectRunner, renderEffects, renderEffectsAlpha } from './effects/runner';
import type { EffectPass, TemporalSample } from './effects/types';
import { type Camera3D, type CameraRig, DEFAULT_CAMERA, cameraAt, cameraClipAt, cameraFromClip, cameraRig, frustumCorners, homeDistance, homeRig } from './scene3d/camera';
import { type PlaneBend, bendInWorld, hasBend, isBent, planeBend, sameBend, usesBend, withLift } from './scene3d/bend';
import { mul, scaling, translation } from './scene3d/math';
import { faceArea, faceClipId, faceColor, faceFill, faceFit, faceSource, faceSourceSet, faceWindow, filledFaces, hasSides } from './scene3d/faces';
import { clipModelMatrix } from './scene3d/model';
import { sceneLightAt, usesLight } from './scene3d/light';
import { type FacePicture, type Lines3D, type Plane3D, releaseSceneRenderer, renderScene, warmSceneBend, warmSceneLight } from './scene3d/renderer';
import { SKY_ID, type SkyDraw, type SkyPictureOf, skyDrawFor } from './scene3d/sky';
import { drawShape, lineOnSolid, shapeSignature, shapeSpill } from './shape';
import { parseHexColor } from './clipLook';
import { pictureBox, pivotFraction } from './pivot';
import { drawText, finite, measureText, textSignature, textSpill } from './text';
import { canTintFace, depthPixels, hasTextDepth, sideAlpha, sideOffsets, sideSignature } from './textDepth';
import { textAnimActive } from './textAnim';
import { getTransition } from './transitions/registry';
import { easeTransition, releaseTransitionRunner, renderTransition } from './transitions/runner';
import { SideMemo, constantSideKind, frozenSideKey } from './transitions/sideMemo';
import { fontsVersion } from '../lib/fonts';

export { TEXT_LINE_HEIGHT, TEXT_PADDING, measureText, textFont } from './text';

/**
 * free what the renderer keeps for a channel (scratch canvases, cached textures). the exporter calls
 * it with 'export' when a render ends so a big export does not stay in memory.
 */
export function releaseRenderResources(channel: 'preview' | 'export' | 'inset'): void {
  const glChannel: Channel = channel === 'export' ? 'export' : channel === 'inset' ? 'inset' : 'default';
  const prefix = glChannel + ':';
  for (const [key, sc] of scratches) {
    if (!key.startsWith(prefix)) continue;
    // a zero sized canvas gives its backing store back right away
    if (sc) {
      sc.canvas.width = 0;
      sc.canvas.height = 0;
    }
    scratches.delete(key);
  }
  const lc = lookChannel(glChannel);
  releaseMaskResources(lc);
  releaseClipLook(lc);
  // the flat path's copies of looked / masked stills are per channel
  stillCopies.dropPrefix(glChannel + '|');
  for (const [key, c] of driftCanvases) {
    if (!key.startsWith(glChannel + '|')) continue;
    c.width = 0;
    c.height = 0;
    driftCanvases.delete(key);
  }
  releaseSceneRenderer(glChannel);
  releaseEffectRunner(glChannel);
  releaseTransitionRunner(glChannel as TransitionChannel);
  // the inset only borrows the shared copies below (they are keyed by clip id and rebuilt on demand): leave them to the
  // main view so closing the inset costs it nothing
  if (glChannel === 'inset') return;
  // the per clip copies made for 3d are shared by both channels (keyed by clip id): emptying them is safe, the next
  // plane that needs one rebuilds it (and gets a new texture key)
  emptyCopies(lookCopies);
  emptyCopies(maskCopies);
  // the side stacks of 3d depth text (planes + silhouette canvases) are rebuilt on demand too
  releaseSides();
  // the text / shape texture caches are shared by both channels (the gl runners key their uploads on them),
  // so they stay. they are bounded (64 entries) and pruned when the project changes.
}

/** drop every stack of side planes and the silhouette canvases (zero sized, so the backing store goes right away) */
function releaseSides(): void {
  sideStacks.clear();
  for (const t of textTextures.values()) dropSide(t);
}

/** forget the silhouette of a text texture and give its canvas back */
function dropSide(t: TextTexture | undefined): void {
  if (!t?.side) return;
  t.side.canvas.width = 0;
  t.side.canvas.height = 0;
  t.side = undefined;
}

/** shrink the canvas of every copy and forget them */
function emptyCopies(map: Map<string, { canvas: AnyCanvas }>): void {
  for (const c of map.values()) {
    c.canvas.width = 0;
    c.canvas.height = 0;
  }
  map.clear();
}

export interface DrawSource {
  image: CanvasImageSource;
  /** natural size of the image in pixels */
  width: number;
  height: number;
}

/**
 * the real pixel size of a picture, for the source rectangle of drawImage (which is in pixels of the image itself).
 * the preview decodes big pictures into a smaller bitmap but reports the natural size in DrawSource, so the size is
 * read from the image: naturalWidth (img), videoWidth (video), displayWidth (VideoFrame), width (bitmap, canvas).
 * falls back to the given size when the object has none of them.
 */
export function imagePixelSize(image: unknown, fallbackW: number, fallbackH: number): { w: number; h: number } {
  const o = image as Record<string, unknown> | null | undefined;
  if (o && typeof o === 'object') {
    const pick = (keys: string[]): number => {
      for (const k of keys) {
        const v = o[k];
        if (typeof v === 'number' && v > 0 && Number.isFinite(v)) return v;
      }
      return 0;
    };
    const w = pick(['naturalWidth', 'videoWidth', 'displayWidth', 'width']);
    const h = pick(['naturalHeight', 'videoHeight', 'displayHeight', 'height']);
    if (w > 0 && h > 0) return { w, h };
  }
  return { w: fallbackW, h: fallbackH };
}

/**
 * return the picture for a clip at a source time (seconds into the asset; 0 for images),
 * or null when it is not available (still loading / missing) - the clip is skipped.
 * `sky`: the pictures of the project's sky (Project.sky), or null while they load. missing = no sky is drawn (the
 * bench, thumbnails).
 * `lut`: the table of a lut media, or null while it loads or when it cannot be read (the grade then draws without it).
 * missing = no luts (the bench, thumbnails)
 */
export type SourceResolver = ((clip: VideoClip | ImageClip, sourceTime: number) => DrawSource | null) & { sky?: SkyPictureOf; lut?: LutLookup };

/**
 * axis-aligned box of a clip before rotation, in canvas pixels. cx / cy is the clip's position: its pivot, the middle of
 * the box when it has none. pictureBox (engine/pivot.ts) gives the rectangle the picture fills.
 */
export interface ClipBox {
  cx: number;
  cy: number;
  width: number;
  height: number;
  /** degrees */
  rotation: number;
  /** where the pivot sits from the middle of the box, canvas px in the clip's own unturned axes (Spatial.pivot x width / height). only set when not 0 */
  px?: number;
  py?: number;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

/** size of a media clip at transform.scale = 1: the largest size that fits inside the canvas */
export function containSize(srcW: number, srcH: number, canvasW: number, canvasH: number): { width: number; height: number } {
  if (srcW <= 0 || srcH <= 0) return { width: canvasW, height: canvasH };
  const s = Math.min(canvasW / srcW, canvasH / srcH);
  return { width: srcW * s, height: srcH * s };
}

/**
 * where a visual clip sits on the canvas. for video/image clips pass the asset's natural size
 * (falls back to the asset metadata in the project, then to the full canvas).
 * the box is the size at scale 1 x scale x the stretch of each axis (scaleX / scaleY).
 */
export function getClipBox(project: Project, clip: VisualClip, natural?: { width: number; height: number }): ClipBox {
  const t: Transform = clip.transform;
  let width: number;
  let height: number;
  if (clip.type === 'text') {
    const m = measureText(clip);
    width = m.width * t.scale * stretchX(t);
    height = m.height * t.scale * stretchY(t);
  } else if (clip.type === 'shape') {
    width = Math.max(1, clip.width) * t.scale * stretchX(t);
    height = Math.max(1, clip.height) * t.scale * stretchY(t);
  } else {
    let nat = natural;
    if (!nat) {
      const asset = project.assets.find((a) => a.id === clip.assetId);
      if (asset && asset.width > 0 && asset.height > 0) nat = { width: asset.width, height: asset.height };
    }
    const fit = containSize(nat?.width ?? project.width, nat?.height ?? project.height, project.width, project.height);
    width = fit.width * t.scale * stretchX(t);
    height = fit.height * t.scale * stretchY(t);
  }
  const box: ClipBox = { cx: project.width / 2 + t.x, cy: project.height / 2 + t.y, width, height, rotation: t.rotation };
  // a pivot: the box is placed by its pivot, the picture hangs off it (engine/pivot.ts)
  const pv = clip.pivot;
  if (pv) {
    const px = pivotFraction(pv.x) * width;
    const py = pivotFraction(pv.y) * height;
    if (px !== 0 || py !== 0) {
      box.px = px;
      box.py = py;
    }
  }
  return box;
}

/**
 * getClipBox that follows clip.parent: the box where the clip really is at a time. `clip` has its keyframes
 * applied (same as for getClipBox). without a parent this is getClipBox itself.
 */
export function getClipBoxWorld(project: Project, clip: VisualClip, time: number, natural?: { width: number; height: number }): ClipBox {
  if (!clip.parent) return getClipBox(project, clip, natural);
  const wt = worldTransformOf(project, clip, time);
  return getClipBox(project, wt === clip.transform ? clip : ({ ...clip, transform: wt } as VisualClip), natural);
}

/* ---------- per-clip motion blur ---------- */

/** most copies a clip's motion blur averages */
export const MAX_MOTION_BLUR_SAMPLES = 32;

/**
 * the timeline moments a clip's motion blur averages: `samples` times spread evenly over the open shutter,
 * [time - shutter / fps / 2, time + shutter / fps / 2], ends included. empty when there is no blur to do.
 * quality < 1 (the live preview) uses proportionally fewer copies, never fewer than 2.
 */
export function motionBlurTimes(time: number, fps: number, blur: ClipMotionBlur | null | undefined, quality = 1): number[] {
  if (!blur || !(fps > 0)) return [];
  const shutter = Math.min(2, blur.shutter);
  if (!(shutter > 0)) return [];
  let n = Math.min(MAX_MOTION_BLUR_SAMPLES, Math.floor(blur.samples));
  if (!(n >= 2)) return [];
  if (quality < 1) n = Math.max(2, Math.ceil(n * Math.max(0.1, quality)));
  const half = shutter / fps / 2;
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(time - half + (2 * half * i) / (n - 1));
  return out;
}

/* ---------- blend, crop, radius (pure helpers) ---------- */

/** the smallest share of a clip that always stays after cropping, per axis */
const MIN_KEPT = 0.01;

/** canvas composite operation for a blend mode, or null for 'normal' / missing (the plain path) */
export function blendOp(mode: BlendMode | undefined): GlobalCompositeOperation | null {
  if (!mode || mode === 'normal') return null;
  return mode === 'add' ? 'lighter' : mode;
}

/**
 * a crop with every edge clamped to 0..1 and at least 1% left on each axis (both edges shrink in
 * proportion when they would eat more). null when nothing is cut, so callers can take the plain path.
 */
export function normalizeCrop(crop: Crop | null | undefined): Crop | null {
  if (!crop) return null;
  const f = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  let { left, right, top, bottom } = { left: f(crop.left), right: f(crop.right), top: f(crop.top), bottom: f(crop.bottom) };
  const max = 1 - MIN_KEPT;
  if (left + right > max) {
    const k = max / (left + right);
    left *= k;
    right *= k;
  }
  if (top + bottom > max) {
    const k = max / (top + bottom);
    top *= k;
    bottom *= k;
  }
  if (!(left > 0 || right > 0 || top > 0 || bottom > 0)) return null;
  return { left, top, right, bottom };
}

/** the kept rectangle of a width x height box, with the origin at the box center (x, y = its top left corner) */
export interface KeptRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** what stays of a box after the (normalized) crop. null crop = the whole box. */
export function cropRect(width: number, height: number, crop: Crop | null | undefined): KeptRect {
  const c = normalizeCrop(crop);
  if (!c) return { x: -width / 2, y: -height / 2, width, height };
  return {
    x: -width / 2 + c.left * width,
    y: -height / 2 + c.top * height,
    width: width * (1 - c.left - c.right),
    height: height * (1 - c.top - c.bottom),
  };
}

/** corner radius in pixels for a 0..1 roundness of a w x h rectangle (1 = fully round ends) */
export function radiusPx(radius: number | undefined, w: number, h: number): number {
  if (!radius || !(radius > 0)) return 0;
  return (Math.min(1, radius) * Math.min(w, h)) / 2;
}

/** the plane-local crop of a 3d texture that has `pad` extra pixels around the clip box (text / shape) */
function paddedCrop(c: Crop, innerW: number, innerH: number, padX: number, padY: number): Crop {
  const fullW = innerW + padX * 2;
  const fullH = innerH + padY * 2;
  // an edge that is not cut keeps the extra room (outlines, shadows), a cut edge cuts at the clip box
  return {
    left: c.left > 0 ? (padX + c.left * innerW) / fullW : 0,
    right: c.right > 0 ? (padX + c.right * innerW) / fullW : 0,
    top: c.top > 0 ? (padY + c.top * innerH) / fullH : 0,
    bottom: c.bottom > 0 ? (padY + c.bottom * innerH) / fullH : 0,
  };
}

/** path of a rounded rectangle (arcs, so it works in every canvas) */
function roundedRectPath(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const k = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k);
  ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k);
  ctx.arcTo(x, y, x + w, y, k);
  ctx.closePath();
}

/**
 * the clips of each track in project order, grouped once per clips array (the store replaces the array on every
 * edit, so identity is the cache key; the length guards against in-place pushes). the per-frame paint walks used
 * to scan every clip of the project once per track.
 */
const EMPTY_CLIPS: readonly Clip[] = [];
const clipsByTrackCache = new WeakMap<object, { n: number; map: Map<string, Clip[]> }>();
function clipsOnTrack(project: Project, trackId: string): readonly Clip[] {
  const arr = project.clips;
  let hit = clipsByTrackCache.get(arr);
  if (!hit || hit.n !== arr.length) {
    const map = new Map<string, Clip[]>();
    for (const c of arr) {
      const list = map.get(c.trackId);
      if (list) list.push(c);
      else map.set(c.trackId, [c]);
    }
    hit = { n: arr.length, map };
    clipsByTrackCache.set(arr, hit);
  }
  return hit.map.get(trackId) ?? EMPTY_CLIPS;
}

/**
 * text clips whose counter number was written into their text (see resolveVisual). the 3d texture cache reads this:
 * a text that changes every frame must not get a new cached gl texture every frame.
 */
const counterTexts = new WeakSet<object>();

/**
 * a clip with its keyframes and its ready-made motions applied at a time, and (text) its counter number written
 * into the text. `counterTime` = the time the counter reads when it is not `time` (the sub-times of a motion blur
 * draw the number of the real frame: only the placement is blurred, not the picture).
 */
function resolveVisual<T extends VisualClip>(raw: T, time: number, project: Project, counterTime = time): T {
  const r = resolveClip(raw, time);
  const m = hasClipMotion(raw) ? applyClipMotion(r, time, project) : r;
  if (m.type === 'text' && m.counter) {
    const c = resolveCounter(m as TextClip, counterTime);
    counterTexts.add(c);
    return c as unknown as T;
  }
  return m;
}

/** visual clips under a time in paint order (bottom layer first). skips hidden tracks. */
export function visibleClipsAt(project: Project, time: number): VisualClip[] {
  const out: VisualClip[] = [];
  // a clip that is shown on a side of a solid is not painted on its own (faces.ts)
  const onSides = faceSourceSet(project);
  const mattes = matteTable(project)?.sources;
  for (let i = project.tracks.length - 1; i >= 0; i--) {
    const track = project.tracks[i]!;
    if (track.kind !== 'video' || track.hidden) continue;
    for (const clip of clipsOnTrack(project, track.id)) {
      if (!isVisualClip(clip) || onSides.has(clip.id) || mattes?.has(clip.id)) continue;
      if (time >= clip.start - 1e-6 && time < clipEnd(clip) - 1e-6) out.push(clip);
    }
  }
  return out;
}

/**
 * every visual clip whose picture is needed to draw the frame at a time: the visible clips plus the
 * frozen side of each running transition (the clip that just ended or is about to start).
 * the preview and the exporter use it to know which sources to keep ready.
 */
export function neededClipsAt(project: Project, time: number): VisualClip[] {
  const out = visibleClipsAt(project, time);
  // the time each solid is drawn at (a frozen side of a transition is drawn at its edge frame)
  const solids: [VisualClip, number][] = out.map((c) => [c, time]);
  for (const clip of project.clips) {
    if (!isVisualClip(clip) || !clip.transition) continue;
    const span = transitionSpan(project, clip);
    if (!span || time < span.start - 1e-6 || time >= span.end - 1e-6) continue;
    const track = project.tracks.find((t) => t.id === clip.trackId);
    if (!track || track.hidden) continue;
    if (!out.includes(span.to)) out.push(span.to);
    if (span.from && !out.includes(span.from)) out.push(span.from);
    solids.push([span.to, Math.max(time, span.to.start)]);
    if (span.from) solids.push([span.from, Math.min(time, clipEnd(span.from) - 1e-4)]);
  }
  // the pictures on the sides of the solids: their media must be ready like a visible clip's.
  const onSides = faceSourceSet(project);
  if (onSides.size > 0) {
    // every clip that lives on a solid, while it plays, whether or not its solid is on screen right now: the export decodes
    // a video one frame after the other, so a source that is skipped for a while would come back showing old frames
    for (const clip of project.clips) {
      if (!isVisualClip(clip) || !onSides.has(clip.id) || time < clip.start - 1e-6 || time >= clipEnd(clip) - 1e-6 || out.includes(clip)) continue;
      const track = project.tracks.find((t) => t.id === clip.trackId);
      if (track && track.kind === 'video' && !track.hidden) out.push(clip);
    }
    // and, at the edge frame a transition holds a solid on, what its sides show then
    for (const [solid, at] of solids) {
      if (!solid.faces || !hasSides(solid)) continue;
      for (const name of filledFaces(solid)) {
        const src = faceSource(project, solid, name);
        if (src && at >= src.start - 1e-6 && at < clipEnd(src) - 1e-6 && !out.includes(src)) out.push(src);
      }
    }
  }
  // a matte clip is not painted on its own but its picture is used: while it plays (the export decodes a video one
  // frame after the other) and at the time a transition holds a matted clip on
  const mt = matteTable(project);
  if (mt) {
    for (const src of mt.sourceClips) {
      if (time >= src.start - 1e-6 && time < clipEnd(src) - 1e-6 && !out.includes(src)) out.push(src);
    }
    for (const [c, at] of solids) {
      const m = mt.byClip.get(c.id);
      if (m && at >= m.src.start - 1e-6 && at < clipEnd(m.src) - 1e-6 && !out.includes(m.src)) out.push(m.src);
    }
  }
  return out;
}

/**
 * everything that paints at a time, bottom layer first: visual clips and effect clips.
 * an effect clip changes the picture made by the items before it. skips hidden tracks.
 */
export function paintListAt(project: Project, time: number): (VisualClip | EffectClip)[] {
  const out: (VisualClip | EffectClip)[] = [];
  const onSides = faceSourceSet(project);
  const mattes = matteTable(project)?.sources;
  for (let i = project.tracks.length - 1; i >= 0; i--) {
    const track = project.tracks[i]!;
    if (track.kind !== 'video' || track.hidden) continue;
    for (const clip of clipsOnTrack(project, track.id)) {
      if (clip.type !== 'effect' && !isVisualClip(clip)) continue;
      if (onSides.has(clip.id) || mattes?.has(clip.id)) continue;
      if (time >= clip.start - 1e-6 && time < clipEnd(clip) - 1e-6) out.push(clip);
    }
  }
  return out;
}

/** true when at least one effect clip on a visible track is active at the time */
export function hasEffectsAt(project: Project, time: number): boolean {
  for (const clip of project.clips) {
    if (clip.type !== 'effect' || time < clip.start - 1e-6 || time >= clipEnd(clip) - 1e-6) continue;
    const track = project.tracks.find((t) => t.id === clip.trackId);
    if (track && !track.hidden) return true;
  }
  return false;
}

/**
 * the gpu pass for an effect clip at a time, or null (unknown effect, temporal effect, faded to nothing).
 * `grid` = the beat grid the effect follows (beatGridOf), null / missing = the effect runs on plain seconds.
 * with a grid and EffectClip.beat, the cycle is `every` beats and its lines are grid.origin + n * cycle:
 *  - pulse: the amount is multiplied by an envelope that is 1 on a line and falls to 1 - pulse before the next one
 *  - lock (only effects with def.sync): the look restarts at phase 0 on every line. the clock is the time since the
 *    last line at or before the clip start (the grid is fixed on the timeline, so timeOffset is not part of it and a
 *    split or a head trim keeps the look by itself), and the rate param is replaced by one that makes a cycle of the
 *    effect as long as the cycle of the beat (its stored value and keyframes are ignored).
 * without a lock and unless EffectClip.loop is false, an effect that moves loops over its loop span (`span`, from
 * loopSpanOf: the clip, or the run of split pieces it is part of; missing = the clip): one with def.sync gets its rate
 * nudged so a whole number of cycles fits the span (fitRate), one without a cycle mixes in the look one span length
 * later on the span's first frames (loopTime / loopMix), def.loopMix does both. either way the look at its last frame runs
 * straight into the look at its first, so the clip loops without a jump.
 */
export function effectPassAt(raw: EffectClip, time: number, grid?: BeatGrid | null, span?: LoopSpan): EffectPass | null {
  const def = getEffect(raw.effect);
  if (!def || def.temporal) return null;
  const clip = resolveClip(raw, time);
  let amount = clip.amount * fadeFactor(clip, time);
  if (!(amount > 0.001)) return null;
  const grade = def.id === GRADE_EFFECT ? gradeData(clip.grade) : undefined;
  if (grade === null) return null;
  let passTime = Math.max(0, time - clip.start + (raw.timeOffset ?? 0));
  let params = clip.params;
  const beat = grid && raw.beat ? parseEffectBeat(raw.beat) : null;
  const locked = !!(grid && beat && grid.step > 0 && beat.lock && def.sync);
  const loopKind = raw.loop === false || locked ? null : effectLoopKind(def);
  // a look that repeats on its own fits a whole number of cycles into the clip, so its end runs into its start
  const loop = span ?? { start: clip.start, length: clip.duration };
  if ((loopKind === 'fit' || loopKind === 'both') && def.sync) {
    const key = def.sync.param;
    const rate = params[key] ?? def.params.find((p) => p.key === key)?.default ?? 0;
    const fitted = fitRate(rate, def.sync.cycles, loop.length);
    if (fitted !== rate) params = { ...params, [key]: fitted };
  }
  if (grid && beat && grid.step > 0) {
    const at = cyclePhase(grid, beat.every, time);
    if (beat.pulse > 0) amount *= pulseEnvelope(beat.pulse, at.phase);
    if (beat.lock && def.sync) {
      const cycle = cycleLength(grid, beat.every);
      const first = cyclePhase(grid, beat.every, clip.start);
      passTime = Math.max(0, (at.cycles - first.index + (at.phase === 0 ? LINE_NUDGE : 0)) * cycle);
      params = { ...params, [def.sync.param]: 1 / (cycle * def.sync.cycles) };
    }
  }
  const pass: EffectPass = { def: grade?.lut ? GRADE_LUT_DEF : def, time: passTime, duration: raw.fullDuration ?? clip.duration, amount, seed: clip.seed, params };
  if (grade) pass.grade = grade;
  // a look without a cycle: the first frames of the span mix in the look one span length later (effects/loop.ts)
  if (loopKind === 'blend' || loopKind === 'both') {
    const mix = loopBlendMix(time - loop.start, loop.length);
    if (mix > 0) {
      pass.loopTime = passTime + loop.length;
      pass.loopMix = mix;
    }
  }
  return pass;
}

/**
 * which set of gpu contexts + scratch canvases a render uses. things that render at different sizes must not share
 * one (every size change reallocates the canvases and the framebuffers): 'default' = the main preview, 'export' = the
 * exporter, 'inset' = the small camera picture of the scene view.
 */
export type Channel = 'default' | 'export' | 'inset';

/** canvases that belong to a channel other than the one their type says (see setCanvasChannel) */
const canvasChannels = new WeakMap<object, Channel>();

/**
 * make everything rendered onto `canvas` use `channel`'s own contexts and scratch canvases (the camera inset draws at
 * 240 px next to the main preview: on the same channel they would resize each other's canvases up to 20 times a
 * second). 'default' undoes it. free what a channel holds with releaseRenderResources.
 */
export function setCanvasChannel(canvas: HTMLCanvasElement | OffscreenCanvas, channel: Channel): void {
  if (channel === 'default') canvasChannels.delete(canvas);
  else canvasChannels.set(canvas, channel);
}

function channelOf(ctx: Ctx): Channel {
  const canvas = ctx.canvas as AnyCanvas | undefined;
  if (!canvas) return 'default';
  const marked = canvasChannels.get(canvas);
  if (marked) return marked;
  // the export draws on an OffscreenCanvas and can run while the preview is on screen
  return typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas ? 'export' : 'default';
}

/** the channel types of the transition runner (engine/transitions/runner.ts) do not list 'inset' yet; it keys on any string */
type TransitionChannel = 'default' | 'export' | 'thumb';

/**
 * run effect passes over what is already on the canvas and put the result back. on an opaque frame the plain build
 * runs and its result replaces the frame. on a see-through frame (`transparent`) the frame keeps its outline the way a
 * clip with effects does (paintWithFx): effects that move pixels carry the alpha through the alpha build, the others
 * are cut to the outline the frame already has. without that the plain build would make the whole frame opaque.
 */
function applyEffects(ctx: Ctx, project: Project, passes: EffectPass[], channel: Channel, transparent = false): void {
  const canvas = ctx.canvas as AnyCanvas | undefined;
  if (!canvas || passes.length === 0) return;
  const opts = { projectWidth: project.width, projectHeight: project.height, channel };
  let out = transparent && needsAlphaRun(passes) ? renderEffectsAlpha(canvas, canvas.width, canvas.height, passes, opts) : null;
  let mode: GlobalCompositeOperation = 'copy';
  if (!out) {
    out = renderEffects(canvas, canvas.width, canvas.height, passes, opts);
    if (transparent) mode = 'source-in';
  }
  if (!out) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = mode;
  ctx.drawImage(out, 0, 0, canvas.width, canvas.height);
  ctx.restore();
}

/** true when the canvas point (px, py) is inside the clip's rotated box */
export function hitTestBox(box: ClipBox, px: number, py: number): boolean {
  const rad = (-box.rotation * Math.PI) / 180;
  const dx = px - box.cx;
  const dy = py - box.cy;
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
  return Math.abs(lx) <= box.width / 2 && Math.abs(ly) <= box.height / 2;
}

/* ---------- scratch canvases ---------- */

interface Scratch {
  canvas: AnyCanvas;
  ctx: Ctx;
}
const scratches = new Map<string, Scratch | null>();

/**
 * a helper canvas with the same size and transform as the canvas of `like`, kept per channel + name.
 * precise = a canvas that sums samples (motion blur, echo): half float pixels where the browser has them. an
 * 8 bit canvas rounds every added share, so 12 samples of a dark flat color come out as 12 x round(v / 12):
 * level 5 turns black, level 7 turns 12. with float pixels the sum is exact and rounds once at the end.
 * browsers without it fall back to 8 bit (same picture in preview and export either way: same browser).
 */
function scratchFor(like: Ctx, channel: Channel, name: string, precise = false): Scratch | null {
  const src = like.canvas as AnyCanvas | undefined;
  if (!src) return null;
  const key = `${channel}:${name}`;
  let sc = scratches.get(key);
  if (sc === undefined) {
    let canvas: AnyCanvas | null = null;
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(src.width, src.height);
    else if (typeof document !== 'undefined') canvas = createCanvas(src.width, src.height);
    let c: Ctx | null = null;
    if (canvas && precise) {
      try {
        // unknown attributes are ignored by older browsers: they hand back a plain 8 bit context
        c = (canvas as OffscreenCanvas).getContext('2d', { colorType: 'float16' } as CanvasRenderingContext2DSettings) as Ctx | null;
      } catch {
        c = null;
      }
    }
    if (canvas && !c) c = canvas.getContext('2d') as Ctx | null;
    sc = canvas && c ? { canvas, ctx: c } : null;
    scratches.set(key, sc);
  }
  if (!sc) return null;
  if (sc.canvas.width !== src.width || sc.canvas.height !== src.height) {
    sc.canvas.width = src.width;
    sc.canvas.height = src.height;
  }
  if (typeof like.getTransform === 'function') sc.ctx.setTransform(like.getTransform());
  return sc;
}

function clearScratch(sc: Scratch): void {
  sc.ctx.save();
  sc.ctx.setTransform(1, 0, 0, 1, 0, 0);
  sc.ctx.clearRect(0, 0, sc.canvas.width, sc.canvas.height);
  sc.ctx.restore();
  sc.ctx.globalAlpha = 1;
  sc.ctx.globalCompositeOperation = 'source-over';
}

/* ---------- 3d ---------- */

export interface Layer3D {
  clip: VisualClip;
  source: DrawSource | null;
  alpha: number;
  /** timeline seconds this layer is shown at (drives text animations) */
  time: number;
  /** the time its parents / look target are read at, when not `time` (the sub-times of a motion blur). default `time`. */
  poseTime?: number;
  /**
   * where the pictures of video / image clips come from. a solid whose sides show other clips needs it (planeFor); missing
   * = those sides show the solid's own picture.
   */
  resolve?: SourceResolver;
  /** set by a motion blur on every copy of one frame (Plane3D.serial): the picture is the same in all of them */
  serial?: number;
}

interface TextTexture {
  sig: string;
  canvas: AnyCanvas;
  key: string | undefined;
  /** unscaled pixels of extra room around the text box on every side */
  margin: number;
  /** 3d depth text: the flat silhouette of the letters in the side colour, same size as `canvas`. built on demand. */
  side?: { canvas: AnyCanvas; key: string | undefined; sig: string };
  /** pixels per unit the picture was drawn at */
  q: number;
}
const textTextures = new Map<string, TextTexture>();
let textTextureSerial = 0;

/**
 * texture resolution factor for 3d text: 1, 2 or 4 pixels per unit by how big it is shown, capped by the max
 * texture size. stepped (not continuous) so an animated scale does not make a new canvas + gl upload every frame.
 */
export function textureQuality(scale: number, fullW: number, fullH: number): number {
  const want = finite(scale) * 1.5;
  const step = want <= 1 ? 1 : want <= 2 ? 2 : 4;
  return Math.min(step, TEXTURE_MAX / Math.max(finite(fullW), finite(fullH), 1));
}

/**
 * a text / shape picture is drawn at the unit size (scale 1, no stretch) and the plane or the 2d draw stretches it, so the
 * room around the box is per axis: the margin x scale across (x stretch for text, none for a shape: its outline keeps an
 * even width) and down.
 */
export function padAxes(clip: VisualClip, margin: number): { x: number; y: number } {
  const t = clip.transform;
  const k = margin * t.scale;
  return clip.type === 'text' ? { x: k * stretchX(t), y: k * stretchY(t) } : { x: k, y: k };
}

/** the clip with its size and stretch taken out of the transform: the picture of a text at scale 1 (the plane puts the size back) */
function unitClip<T extends VisualClip>(clip: T): T {
  return { ...clip, transform: { ...clip.transform, scale: 1, scaleX: 1, scaleY: 1 } };
}

/** the largest side of a text texture, in pixels */
export const TEXTURE_MAX = 4096;

/** the pixel size of a text texture for a box and a quality: whole pixels, at least 2, at most TEXTURE_MAX, never NaN */
export function textureSize(fullW: number, fullH: number, q: number): { w: number; h: number } {
  const side = (v: number): number => Math.min(TEXTURE_MAX, Math.max(2, Math.ceil(finite(v * q))));
  return { w: side(fullW), h: side(fullH) };
}

/**
 * a text clip rendered to its own canvas for use as a 3d texture. cached until the text or its style
 * changes; while a text animation runs it is redrawn every frame (key undefined = upload every frame).
 */
function textTexture(clip: TextClip, time: number, stacked = false): TextTexture | null {
  const m = measureText(clip);
  const local = time - clip.start;
  const animated = textAnimActive(clip, local);
  // the same room whether or not the animation is running right now, so the plane never changes size
  const margin = finite(textSpill(clip, !!(clip.animIn || clip.animOut || clip.animLoop), stacked) * finite(clip.fontSize));
  const fullW = finite(m.width + margin * 2);
  const fullH = finite(m.height + margin * 2);
  // enough pixels for the size it is shown at, within reason
  // (the larger of the two shown scales, the picture is stretched on one axis)
  const q = textureQuality(clip.transform.scale * Math.max(stretchX(clip.transform), stretchY(clip.transform)), fullW, fullH);
  const { w, h } = textureSize(fullW, fullH, q);
  // stacked: the face does not depend on the extrude (its depth, angle and colour), so dragging them does not redraw it
  const sig = animated ? '' : textSignature(clip, stacked) + '|' + w + '|' + h + (stacked ? '|d' : '');
  const hit = textTextures.get(clip.id);
  if (hit && !animated && hit.sig === sig) {
    // most recently used goes last, so the first key is the one to evict
    textTextures.delete(clip.id);
    textTextures.set(clip.id, hit);
    return hit;
  }
  let canvas: AnyCanvas | null = hit && hit.canvas.width === w && hit.canvas.height === h ? hit.canvas : null;
  if (!canvas) {
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(w, h);
    else if (typeof document !== 'undefined') {
      canvas = createCanvas(w, h);
    } else return null;
  }
  const c = canvas.getContext('2d') as Ctx | null;
  if (!c) return null;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.clearRect(0, 0, w, h);
  c.translate(w / 2, h / 2);
  c.scale(q, q);
  drawText(c, unitClip(clip), animated ? local : undefined, stacked ? { noExtrude: true } : undefined);
  // a counter text changes all the time: no cache key (the gl side uploads it every frame and keeps no copy),
  // so the changing numbers cannot fill the texture cache. the 2d canvas here is replaced per clip id as before.
  // (a keyed text style makes a new picture every frame too: no key, or every frame would add a gl texture)
  const live = animated || counterTexts.has(clip) || animatesPicture(clip);
  const entry: TextTexture = { sig, canvas, key: live ? undefined : `text:${clip.id}:${++textTextureSerial}`, margin, q };
  // the silhouette is stale now; its canvas is kept for reuse. a clip that is not stacked any more gives it back.
  if (stacked && hit?.side) entry.side = { canvas: hit.side.canvas, key: undefined, sig: '' };
  else dropSide(hit);
  textTextures.delete(clip.id);
  textTextures.set(clip.id, entry);
  if (textTextures.size > 64) {
    const first = textTextures.keys().next().value;
    if (first !== undefined) {
      dropSide(textTextures.get(first));
      textTextures.delete(first);
      sideStacks.delete(first);
    }
  }
  return entry;
}

/**
 * the flat silhouette of a 3d depth text: the letters (outline included) filled with the side colour, with the alpha
 * shape of the face. made from the same picture as the face: when nothing but the letters is in it (no shadow, no
 * background box) the face canvas is copied and tinted ('source-in'), so an animated text costs a copy and a fill per
 * frame, not a second text layout. otherwise the letters are drawn again without shadow / boxes and tinted.
 * cached with the face (the face entry is replaced whenever the picture is redrawn, which drops the silhouette).
 * it has a texture key when the face has one; a live face gives a key-less silhouette: the n planes of the stack share
 * the image object, and the gl side uploads a key-less picture once for consecutive planes that carry the same image.
 */
function textSide(t: TextTexture, clip: TextClip, time: number, color: string): { canvas: AnyCanvas; key: string | undefined } | null {
  // its own cache key: the text signature of the face + 'side' (+ colour). an animated face has no signature: redrawn every frame.
  const sig = t.sig === '' ? '' : sideSignature(t.sig, color);
  if (t.side && sig !== '' && t.side.sig === sig) return t.side;
  const w = t.canvas.width;
  const h = t.canvas.height;
  let canvas: AnyCanvas | null = t.side && t.side.canvas.width === w && t.side.canvas.height === h ? t.side.canvas : null;
  if (!canvas) {
    dropSide(t);
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(w, h);
    else if (typeof document !== 'undefined') {
      canvas = createCanvas(w, h);
    } else return null;
  }
  const c = canvas.getContext('2d') as Ctx | null;
  if (!c) return null;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
  c.clearRect(0, 0, w, h);
  if (canTintFace(clip)) c.drawImage(t.canvas as CanvasImageSource, 0, 0);
  else {
    const local = time - clip.start;
    c.translate(w / 2, h / 2);
    c.scale(t.q, t.q);
    drawText(c, unitClip(clip), textAnimActive(clip, local) ? local : undefined, { noExtrude: true, bare: true });
    c.setTransform(1, 0, 0, 1, 0, 0);
  }
  c.globalCompositeOperation = 'source-in';
  c.fillStyle = color;
  c.fillRect(0, 0, w, h);
  c.globalCompositeOperation = 'source-over';
  // a live face (no key) gives a live silhouette: the gl side uploads it once for the whole stack (same image object)
  t.side = { canvas, key: t.key === undefined ? undefined : `side:${clip.id}:${++textTextureSerial}`, sig };
  return t.side;
}

/* ---------- shape clips as textures (3d) ---------- */

interface ShapeTexture {
  sig: string;
  canvas: AnyCanvas;
  /** undefined while the picture changes every frame (draw on keys) */
  key: string | undefined;
  /** room around the shape for its outline, in canvas pixels at scale 1 */
  margin: number;
}
const shapeTextures = new Map<string, ShapeTexture>();
let shapeTextureSerial = 0;
const SHAPE_TEXTURE_MAX = 2048;

/**
 * a picture that only changes because its outline or draw on keys do is not live when `bare` (neither is in the picture).
 * the clip's other keys decide as before (animatesPicture).
 */
function bareAnimates(clip: ShapeClip): boolean {
  const kf = clip.keyframes;
  if (!kf) return false;
  let rest: Record<string, (typeof kf)[string]> | null = null;
  for (const prop in kf) {
    if (prop === 'drawStart' || prop === 'drawEnd' || prop.startsWith('stroke')) continue;
    (rest ??= {})[prop] = kf[prop]!;
  }
  return rest !== null && animatesPicture({ ...clip, keyframes: rest });
}

/**
 * does the picture of this shape change from frame to frame? such a picture gets no key, so the gpu side reuses one scratch
 * texture instead of keeping a mipmapped copy of every frame: an outline that is being drawn on, a keyed width, corner
 * count, gradient angle ... of the figure, and a keyed stretch (the figure is drawn at its stretched size).
 */
export function shapePictureLive(clip: ShapeClip, bare = false): boolean {
  const keys = clip.keyframes;
  if (keys?.scaleX?.length || keys?.scaleY?.length) return true;
  return bare ? bareAnimates(clip) : !!(keys?.drawStart?.length || keys?.drawEnd?.length) || animatesPicture(clip);
}

/**
 * `bare`: the figure alone, without its outline and without draw on, and without the texture room for the outline. that
 * is the picture of a solid whose line is real geometry (lineOnSolid). the signature says so: the same clip id can be
 * asked for either one over time.
 */
function shapeTexture(clip: ShapeClip, bare = false): ShapeTexture | null {
  const keys = clip.keyframes;
  if (bare) clip = { ...clip, stroke: null, drawStart: undefined, drawEnd: undefined };
  const margin = Math.ceil(shapeSpill(clip));
  // the figure is stretched with the clip's box, the room for the outline is not (its width follows the uniform scale only)
  const figW = Math.max(1, clip.width) * stretchX(clip.transform);
  const figH = Math.max(1, clip.height) * stretchY(clip.transform);
  const fullW = figW + margin * 2;
  const fullH = figH + margin * 2;
  // drawn at the size it has on screen at scale 1, capped so a huge shape stays a sane texture
  const q = Math.min(2, SHAPE_TEXTURE_MAX / Math.max(fullW, fullH));
  const w = Math.max(1, Math.ceil(fullW * q));
  const h = Math.max(1, Math.ceil(fullH * q));
  const sig = shapeSignature(clip) + '|' + w + 'x' + h + '|' + figW + 'x' + figH + (bare ? '|bare' : '');
  const hit = shapeTextures.get(clip.id);
  if (hit && hit.sig === sig) {
    shapeTextures.delete(clip.id);
    shapeTextures.set(clip.id, hit);
    return hit;
  }
  let canvas: AnyCanvas | null = hit && hit.canvas.width === w && hit.canvas.height === h ? hit.canvas : null;
  if (!canvas) {
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(w, h);
    else if (typeof document !== 'undefined') {
      canvas = createCanvas(w, h);
    } else return null;
  }
  const c = canvas.getContext('2d') as Ctx | null;
  if (!c) return null;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.clearRect(0, 0, w, h);
  c.translate(w / 2, h / 2);
  c.scale(q, q);
  drawShape(c, clip, figW, figH, 1);
  const live = shapePictureLive({ ...clip, keyframes: keys }, bare);
  const entry: ShapeTexture = { sig, canvas, key: live ? undefined : 'shape:' + clip.id + ':' + ++shapeTextureSerial, margin };
  shapeTextures.delete(clip.id);
  shapeTextures.set(clip.id, entry);
  if (shapeTextures.size > 64) {
    const first = shapeTextures.keys().next().value;
    if (first !== undefined) shapeTextures.delete(first);
  }
  return entry;
}

/** the clips array the texture caches were last checked against */
let cacheClips: readonly Clip[] | null = null;

/** drop cached textures of clips that are not in the project any more (checked when the clips array changes) */
function syncTextureCaches(project: Project): void {
  if (project.clips === cacheClips) return;
  cacheClips = project.clips;
  if (textTextures.size === 0 && sideStacks.size === 0 && shapeTextures.size === 0 && lookCopies.size === 0 && maskCopies.size === 0 && stillCopies.size === 0) return;
  const ids = new Set<string>();
  for (const c of project.clips) ids.add(c.id);
  // slot = channel | clip id | step
  stillCopies.dropWhere((slot) => !ids.has(slot.slice(slot.indexOf('|') + 1, slot.lastIndexOf('|'))));
  for (const id of [...lookCopies.keys()]) if (!ids.has(id)) lookCopies.delete(id);
  // the masked silhouette of a 3d depth text sits next to the face's copy under 'id|side'
  for (const id of [...maskCopies.keys()]) {
    const owner = id.endsWith(SIDE_COPY) ? id.slice(0, -SIDE_COPY.length) : id;
    if (!ids.has(owner)) maskCopies.delete(id);
  }
  for (const id of [...textTextures.keys()]) {
    if (ids.has(id)) continue;
    dropSide(textTextures.get(id));
    textTextures.delete(id);
  }
  for (const id of [...sideStacks.keys()]) if (!ids.has(id)) sideStacks.delete(id);
  for (const id of [...shapeTextures.keys()]) if (!ids.has(id)) shapeTextures.delete(id);
}

/* ---------- clip look (color correction / chroma key) ---------- */

type LookChannel = 'preview' | 'export';
/* ---------- the direction loop: the picture drifts inside its frame ---------- */

/** one canvas per channel and clip for its drifted picture (the 3d path uploads several planes after building them all) */
const driftCanvases = new Map<string, AnyCanvas>();
/** copies averaged for a smeared drift */
const DRIFT_COPIES = 10;

/** the picture at (x, y) and its three neighbours, so it fills the frame whatever the shift (x, y in 0..w, 0..h) */
function drawWrapped(c: Ctx, image: CanvasImageSource, x: number, y: number, w: number, h: number): void {
  c.drawImage(image, x - w, y - h, w, h);
  c.drawImage(image, x, y - h, w, h);
  c.drawImage(image, x - w, y, w, h);
  c.drawImage(image, x, y, w, h);
}

/**
 * the clip's picture drifted by its 'direction' loop at a time: shifted inside its own w x h frame, what leaves on one
 * side comes back in on the other, and with a blur several copies further back along the drift are averaged. null when
 * the clip has no drift (or no canvas can be made here). the canvas is only valid until the next call for this clip
 * and channel: draw or upload it right away.
 */
function driftedPicture(clip: VisualClip, image: CanvasImageSource, w: number, h: number, time: number, channel: Channel): AnyCanvas | null {
  const d = contentDrift(clip, time);
  if (!d || !(w > 0) || !(h > 0)) return null;
  const W = Math.max(1, Math.round(w));
  const H = Math.max(1, Math.round(h));
  const key = channel + '|' + clip.id;
  let canvas = driftCanvases.get(key);
  if (!canvas) {
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(W, H);
    else if (typeof document !== 'undefined') canvas = createCanvas(W, H);
    else return null;
    driftCanvases.set(key, canvas);
  }
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const c = canvas.getContext('2d') as Ctx | null;
  if (!c) return null;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalCompositeOperation = 'source-over';
  c.globalAlpha = 1;
  c.clearRect(0, 0, W, H);
  const smear = d.sx !== 0 || d.sy !== 0;
  const n = smear ? DRIFT_COPIES : 1;
  const wrap = (v: number, size: number) => ((v % size) + size) % size;
  for (let i = 0; i < n; i++) {
    const f = n > 1 ? i / (n - 1) : 0;
    // copy i at 1 / (i + 1) over the ones before: every copy ends up with the same share (a running average)
    c.globalAlpha = 1 / (i + 1);
    drawWrapped(c, image, wrap((d.x - d.sx * f) * W, W), wrap((d.y - d.sy * f) * H, H), W, H);
  }
  c.globalAlpha = 1;
  return canvas;
}

/** a flat source with its picture drifted (a new object, the source is never changed), or the source itself */
function withDrift(out: FlatSource, clip: VisualClip, time: number, channel: Channel): FlatSource {
  const w = out.pw ?? out.width;
  const h = out.ph ?? out.height;
  const pic = driftedPicture(clip, out.image, w, h, time, channel);
  return pic ? { ...out, image: pic, pw: pic.width, ph: pic.height } : out;
}

/**
 * the look and the mask keep one gl context / canvas per channel name. their types only list 'preview' and 'export'
 * but they key on any string, so 'inset' gets its own through the cast.
 */
const lookChannel = (c: Channel): LookChannel => (c === 'export' ? 'export' : c === 'inset' ? ('inset' as LookChannel) : 'preview');

/** a flat picture to draw. pad (text / shape pictures) = room around the clip box on every side, in pixels at scale 1 */
type FlatSource = DrawSource & {
  pad?: number;
  /** pixel size of `image` when it is not width x height any more (the look caps at 4096, the mask at 2048). crop reads pixels, so it needs these. */
  pw?: number;
  ph?: number;
};

/**
 * the clip's look, then its mask, on a picture. returns `source` itself (no allocation) when the clip has neither.
 * only valid until the next call on the same channel: draw it right away.
 * `stillKey` = the picture cannot change while that key stays the same (an image, or a text / shape texture that is not
 * being redrawn): the looked and the masked result are then kept in a canvas of their own per clip and channel and drawn
 * from there on the next frames, instead of uploading the whole picture to the gpu again for every frame. the copy has
 * the size of the result it was made from (a bigger one would be rescaled), so it draws the same pixels.
 */
function processed(source: FlatSource, clip: VisualClip, channel: Channel, stillKey?: string): FlatSource {
  let out = source;
  let key = stillKey;
  if (hasClipLook(clip)) {
    let image: CanvasImageSource;
    if (key !== undefined) {
      const r = stillStep(false, clip, out.image, out.width, out.height, key, channel);
      image = r.image;
      key = r.key;
    } else image = clipLookTexture(out.image, out.width, out.height, clip, lookChannel(channel));
    if (image !== out.image) {
      const c = image as AnyCanvas;
      out = { ...out, image, pw: c.width || out.width, ph: c.height || out.height };
    }
  }
  if (hasMask(clip)) {
    const w = out.pw ?? out.width;
    const h = out.ph ?? out.height;
    let image: CanvasImageSource;
    if (key !== undefined) image = stillStep(true, clip, out.image, w, h, key, channel).image;
    else image = maskedPicture(out.image, w, h, clip, lookChannel(channel));
    if (image !== out.image) {
      const c = image as AnyCanvas;
      out = { ...out, image, pw: c.width || out.width, ph: c.height || out.height };
    }
  }
  return out;
}

/**
 * the flat path's kept copies of looked ('|look') and masked ('|mask') stills, slot = channel + clip id + step. the copy
 * is made at the size of the looker's / the mask's own canvas (clipLookTexture caps at 4096, maskedPicture at 2048), so
 * it is drawn with exactly the arguments the direct result was. 24 copies, 48 megapixels at most.
 */
const stillCopies = new StillCopies<AnyCanvas>(24, 48_000_000);
let stillSerial = 0;

/**
 * one step (the look, or the mask) of a still picture through the kept copies. `w` x `h` is the size the step is asked at.
 * returns the picture to carry on with and its key: a hit costs nothing, a miss runs the step and keeps a copy of
 * the result. no copy can be made (no canvas here, no 2d context): the direct result, without a key, so the next step
 * does not cache either.
 */
function stillStep(
  isMask: boolean,
  clip: VisualClip,
  image: CanvasImageSource,
  w: number,
  h: number,
  key: string,
  channel: Channel,
): { image: CanvasImageSource; key: string | undefined } {
  const sig = isMask ? maskSignature(clip) : clipLookSignature(clip);
  const slot = channel + '|' + clip.id + (isMask ? '|mask' : '|look');
  // a hit (every frame after the first) answers before the three closures below are made
  const hit = stillCopies.hit(slot, key, sig, w, h);
  if (hit) return { image: hit.canvas, key: hit.key };
  return keptStep<CanvasImageSource, AnyCanvas>(
    stillCopies,
    slot,
    key,
    sig,
    w,
    h,
    image,
    () => (isMask ? maskedPicture(image, w, h, clip, lookChannel(channel)) : clipLookTexture(image, w, h, clip, lookChannel(channel))),
    (out, reuse) => {
      let canvas = reuse;
      if (!canvas) {
        if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(out.width, out.height);
        else if (typeof document !== 'undefined') canvas = createCanvas(out.width, out.height);
        else return null;
      }
      const c = canvas.getContext('2d') as Ctx | null;
      if (!c) return null;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'copy';
      c.drawImage(out as CanvasImageSource, 0, 0);
      return canvas;
    },
    () => `${isMask ? 'fmask' : 'flook'}:${clip.id}:${++stillSerial}`,
  );
}

/** a number for each picture object, so the key of an image changes when its bitmap is replaced (same asset, same size) */
const imageSerials = new WeakMap<object, number>();
let imageSerial = 0;

/**
 * the key of a still source: an image clip's picture (asset + real pixel size + the bitmap object itself), undefined for a
 * video (every frame is another picture).
 */
function imageStillKey(clip: VisualClip, source: DrawSource): string | undefined {
  if (clip.type !== 'image') return undefined;
  const image = source.image as object & { width?: number; height?: number };
  if (!image || (typeof image !== 'object' && typeof image !== 'function')) return undefined;
  let n = imageSerials.get(image);
  if (n === undefined) {
    n = ++imageSerial;
    imageSerials.set(image, n);
  }
  return `img:${clip.assetId}:${image.width || source.width}x${image.height || source.height}:${n}`;
}

/**
 * true for a text clip with an extrude drawn below full alpha. the extruded side is many copies of the text: drawn
 * straight at a globalAlpha under 1 each copy is composited at that alpha and the side comes out nearly solid while the
 * face fades. such a clip takes the flat picture path (text at alpha 1 into its own canvas, drawn once with the alpha).
 * alpha 1 and clips without extrude keep the direct path.
 */
export function extrudeFades(clip: VisualClip, alpha: number): boolean {
  return clip.type === 'text' && !!clip.extrude && clip.extrude.depth > 0 && alpha < 0.999;
}

/**
 * the picture a flat clip is drawn from: a video / image source with look and mask applied. a text / shape clip
 * with a look or a mask is first rendered into its texture (the one 3d uses), then looked and masked; without
 * either it returns null and is drawn directly.
 */
function prepareFlat(project: Project, clip: VisualClip, source: DrawSource | null, time: number, channel: Channel, alpha = 1): FlatSource | null {
  const drifts = clip.motionLoop?.id === 'direction';
  if (clip.type === 'text' || clip.type === 'shape') {
    if (!hasClipLook(clip) && !hasMask(clip) && !extrudeFades(clip, alpha) && !drifts) return null;
    syncTextureCaches(project);
    const t = clip.type === 'text' ? textTexture(clip, time) : shapeTexture(clip);
    if (!t) return null;
    // key undefined = the picture is redrawn all the time (an animation, a counter, a drawn-on outline)
    // a look value that is keyed (adjust, key, mask) makes a new looked picture every frame: no still key to file it under
    const out = processed({ image: t.canvas, width: t.canvas.width, height: t.canvas.height, pad: t.margin }, clip, channel, animatesPicture(clip) ? undefined : t.key);
    return drifts ? withDrift(out, clip, time, channel) : out;
  }
  if (!source) return null;
  if (!hasClipLook(clip) && !hasMask(clip) && !drifts) return source;
  syncTextureCaches(project);
  const out = hasClipLook(clip) || hasMask(clip) ? processed(source, clip, channel, animatesPicture(clip) ? undefined : imageStillKey(clip, source)) : source;
  return drifts ? withDrift(out, clip, time, channel) : out;
}

/**
 * 3d: the looked picture is copied into a canvas of the clip's own, because several planes are uploaded after
 * all of them were built and clipLookTexture reuses one canvas. a still source (key given) is only redone when
 * the look or the source key changes; the returned key then changes with it.
 */
interface LookCopy {
  sig: string;
  srcKey: string | undefined;
  canvas: AnyCanvas;
  key: string | undefined;
}
const lookCopies = new Map<string, LookCopy>();
let lookSerial = 0;

function lookedTexture(
  clip: VisualClip,
  image: TexImageSource,
  w: number,
  h: number,
  key: string | undefined,
  channel: Channel,
): { image: TexImageSource; key: string | undefined } {
  const sig = clipLookSignature(clip);
  const hit = lookCopies.get(clip.id);
  if (key !== undefined && hit && hit.srcKey === key && hit.sig === sig && hit.canvas.width === w && hit.canvas.height === h) {
    return { image: hit.canvas, key: hit.key };
  }
  const out = clipLookTexture(image as CanvasImageSource, w, h, clip, lookChannel(channel));
  if (out === (image as CanvasImageSource)) return { image, key };
  let canvas: AnyCanvas | null = hit && hit.canvas.width === w && hit.canvas.height === h ? hit.canvas : null;
  if (!canvas) {
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(w, h);
    else if (typeof document !== 'undefined') {
      canvas = createCanvas(w, h);
    } else return { image: out as TexImageSource, key: undefined };
  }
  const c = canvas.getContext('2d') as Ctx | null;
  if (!c) return { image: out as TexImageSource, key: undefined };
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'copy';
  c.drawImage(out, 0, 0, w, h);
  const outKey = key === undefined ? undefined : `look:${clip.id}:${++lookSerial}`;
  lookCopies.delete(clip.id);
  lookCopies.set(clip.id, { sig, srcKey: key, canvas, key: outKey });
  if (lookCopies.size > 32) {
    const first = lookCopies.keys().next().value;
    if (first !== undefined) lookCopies.delete(first);
  }
  return { image: canvas as TexImageSource, key: outKey };
}

/** 3d: the masked picture of a clip, copied for the same reason as lookedTexture (maskedPicture reuses one canvas per channel) */
interface MaskCopy {
  sig: string;
  srcKey: string | undefined;
  w: number;
  h: number;
  canvas: AnyCanvas;
  key: string | undefined;
}
const maskCopies = new Map<string, MaskCopy>();
let maskSerial = 0;
/** the slot suffix of the masked copy of a 3d depth text's silhouette (the face's copy is under the plain clip id) */
const SIDE_COPY = '|side';

function maskedTexture(
  clip: VisualClip,
  image: TexImageSource,
  w: number,
  h: number,
  key: string | undefined,
  channel: Channel,
  slot: string = clip.id,
): { image: TexImageSource; key: string | undefined } {
  const sig = maskSignature(clip);
  const hit = maskCopies.get(slot);
  if (key !== undefined && hit && hit.srcKey === key && hit.sig === sig && hit.w === w && hit.h === h) {
    return { image: hit.canvas, key: hit.key };
  }
  const out = maskedPicture(image as CanvasImageSource, w, h, clip, lookChannel(channel));
  if (out === (image as CanvasImageSource)) return { image, key };
  const oc = out as AnyCanvas;
  const ow = oc.width;
  const oh = oc.height;
  let canvas: AnyCanvas | null = hit && hit.canvas.width === ow && hit.canvas.height === oh ? hit.canvas : null;
  if (!canvas) {
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(ow, oh);
    else if (typeof document !== 'undefined') {
      canvas = createCanvas(ow, oh);
    } else return { image: out as TexImageSource, key: undefined };
  }
  const c = canvas.getContext('2d') as Ctx | null;
  if (!c) return { image: out as TexImageSource, key: undefined };
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'copy';
  c.drawImage(out, 0, 0);
  const outKey = key === undefined ? undefined : `mask:${clip.id}:${++maskSerial}`;
  maskCopies.delete(slot);
  maskCopies.set(slot, { sig, srcKey: key, w, h, canvas, key: outKey });
  if (maskCopies.size > 32) {
    const first = maskCopies.keys().next().value;
    if (first !== undefined) maskCopies.delete(first);
  }
  return { image: canvas as TexImageSource, key: outKey };
}

interface SideStack {
  /** the face model the planes were built from */
  model: Float32Array;
  depth: number;
  planes: Plane3D[];
  /** the bend of the face the planes were built from (null = a flat face) */
  bend: PlaneBend | null;
}
const sideStacks = new Map<string, SideStack>();

/**
 * the side planes of extruded text or an image, farthest first. copies move back along the clip's own z axis
 * (the third column of its model matrix) and share one picture. the list is kept per clip while the face model
 * and the depth stay the same. the returned array and planes are only valid until the next call for this clip.
 */
function sidePlanes(clipId: string, face: Plane3D, depthPx: number, image: TexImageSource, cacheKey: string | undefined, alpha: number): Plane3D[] {
  const offsets = sideOffsets(depthPx);
  // the clip's opacity as it is; the renderer makes the n planes composite to texel alpha x opacity (Plane3D.stack)
  const a = sideAlpha(alpha);
  let st = sideStacks.get(clipId);
  let same = !!st && st.depth === depthPx && st.planes.length === offsets.length;
  if (same && !sameBend(st!.bend, face.bend ?? null)) same = false;
  if (same) for (let i = 0; i < 16 && same; i++) if (st!.model[i] !== face.model[i]) same = false;
  if (!st || !same) {
    const fb = face.bend;
    const planes: Plane3D[] = offsets.map((dz) => {
      const m = new Float32Array(face.model);
      if (fb) {
        // a bent face: the copies keep the face model and ride the bend as parallel surfaces (a lift along the inner normal)
        return { image, cacheKey, model: m, alpha: a, shape: face.shape, stack: offsets.length, bend: withLift(fb, fb.lift + dz) };
      }
      m[12] = m[12]! + dz * m[8]!;
      m[13] = m[13]! + dz * m[9]!;
      m[14] = m[14]! + dz * m[10]!;
      return { image, cacheKey, model: m, alpha: a, shape: face.shape, stack: offsets.length };
    });
    st = { model: new Float32Array(face.model), depth: depthPx, planes, bend: fb ?? null };
    sideStacks.delete(clipId);
    sideStacks.set(clipId, st);
    if (sideStacks.size > 64) {
      const first = sideStacks.keys().next().value;
      if (first !== undefined) sideStacks.delete(first);
    }
  }
  for (const p of st.planes) {
    p.image = image;
    p.cacheKey = cacheKey;
    p.alpha = a;
    p.uv = face.uv;
    p.lit = face.lit;
  }
  return st.planes;
}

/** a plain color as a tiny canvas, kept per color: its texture key is 'facecolor:#rrggbb' (uploaded once) */
const colorCanvases = new Map<string, AnyCanvas>();

/** the picture of a color side, or null (not a color the project can read, no canvas here) */
function colorPicture(color: string): FacePicture | null {
  const rgb = parseHexColor(color);
  if (!rgb) return null;
  const key = '#' + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
  let canvas = colorCanvases.get(key);
  if (!canvas) {
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(2, 2);
    else if (typeof document !== 'undefined') canvas = createCanvas(2, 2);
    else return null;
    const c = canvas.getContext('2d') as Ctx | null;
    if (!c) return null;
    c.fillStyle = key;
    c.fillRect(0, 0, 2, 2);
    colorCanvases.set(key, canvas);
  }
  return { image: canvas as TexImageSource, cacheKey: 'facecolor:' + key };
}

/** the picture of a clip that is shown on a side of a solid, before the fit */
interface SidePicture {
  image: TexImageSource;
  key: string | undefined;
  /** pixel size of the whole picture */
  w: number;
  h: number;
  /** the part of the picture that shows, as a window into it (the clip's crop) */
  crop?: [number, number, number, number];
}

/**
 * the picture of a clip at a time, the way a painted clip's 3d plane gets it (keyed values, text animation and counters
 * applied; look and mask included), without its place, size, turn, opacity or fades. null = it cannot be had right now
 * (no resolver, a source that is not ready, a picture that cannot be made): the side shows the solid's own picture.
 */
function sidePicture(project: Project, raw: VisualClip, time: number, layer: Layer3D, channel: Channel): SidePicture | null {
  const clip = resolveVisual(raw, time, project);
  let source: DrawSource | null = null;
  if (raw.type === 'video' || raw.type === 'image') {
    source = layer.resolve ? layer.resolve(raw, raw.type === 'video' ? sourceTimeAt(raw, time) : 0) : null;
    if (!source) return null;
  }
  const box = getClipBox(project, clip, source ? { width: source.width, height: source.height } : undefined);
  let image: TexImageSource;
  let key: string | undefined;
  let lw: number;
  let lh: number;
  let padX = 0;
  let padY = 0;
  if (clip.type === 'text') {
    const t = textTexture(clip, time);
    if (!t) return null;
    const room = padAxes(clip, t.margin);
    padX = room.x;
    padY = room.y;
    image = t.canvas;
    key = t.key;
    lw = t.canvas.width;
    lh = t.canvas.height;
  } else if (clip.type === 'shape') {
    const t = shapeTexture(clip);
    if (!t) return null;
    const room = padAxes(clip, t.margin);
    padX = room.x;
    padY = room.y;
    image = t.canvas;
    key = t.key;
    lw = t.canvas.width;
    lh = t.canvas.height;
  } else {
    if (!source) return null;
    lw = source.width;
    lh = source.height;
    image = source.image as TexImageSource;
    const px = image as { width?: number; height?: number };
    key = clip.type === 'image' ? `img:${clip.assetId}:${px.width || source.width}x${px.height || source.height}` : undefined;
  }
  if (key !== undefined && animatesPicture(clip)) key = undefined;
  if (lw > 0 && lh > 0 && hasClipLook(clip)) {
    const looked = lookedTexture(clip, image, lw, lh, key, channel);
    image = looked.image;
    key = looked.key;
  }
  if (lw > 0 && lh > 0 && hasMask(clip)) {
    const masked = maskedTexture(clip, image, lw, lh, key, channel);
    image = masked.image;
    key = masked.key;
  }
  const out: SidePicture = { image, key, w: lw, h: lh };
  const crop = normalizeCrop(clip.crop);
  if (crop) {
    const c = padX > 0 || padY > 0 ? paddedCrop(crop, box.width, box.height, padX, padY) : crop;
    out.crop = [c.left, c.top, 1 - c.left - c.right, 1 - c.top - c.bottom];
  }
  return out;
}

/**
 * the pictures of the sides of a solid that do not show its own picture (a color, or another clip). a side that names a
 * clip shows it only while the layer's time is inside that clip's range, and only when its picture can be had: any
 * other side is left out and the renderer gives it the solid's own picture. never throws. `w` x `h` x `d` = the solid's size.
 */
function facePictures(project: Project, layer: Layer3D, clip: VisualClip, w: number, h: number, d: number, channel: Channel): Record<string, FacePicture> | undefined {
  if (!clip.faces || !hasSides(clip)) return undefined;
  let out: Record<string, FacePicture> | undefined;
  // a clip on two sides is made once
  const made = new Map<string, SidePicture | null>();
  for (const name of filledFaces(clip)) {
    const fill = faceFill(clip, name);
    const color = faceColor(fill);
    if (color) {
      const pic = colorPicture(color);
      if (pic) (out ??= {})[name] = pic;
      continue;
    }
    if (!faceClipId(fill)) continue;
    const src = faceSource(project, clip, name);
    if (!src || layer.time < src.start - 1e-6 || layer.time >= clipEnd(src) - 1e-6) continue;
    let pic = made.get(src.id);
    if (pic === undefined) {
      try {
        pic = sidePicture(project, src, layer.time, layer, channel);
      } catch (err) {
        reportClipError(src.id, err);
        pic = null;
      }
      made.set(src.id, pic);
    }
    if (!pic) continue;
    const [aw, ah] = faceArea(clip.shape, name, w, h, d);
    const win = faceWindow(pic.crop, pic.w, pic.h, aw, ah, faceFit(fill, src));
    const fp: FacePicture = { image: pic.image, uv: win.uv };
    if (pic.key !== undefined) fp.cacheKey = pic.key;
    if (win.clip) fp.clip = win.clip;
    (out ??= {})[name] = fp;
  }
  return out;
}

/**
 * the plane of a 3d clip. pass `sides` for the stack of a text with an extrude or an image plane with thickness.
 * side planes are pushed farthest first, the face is returned. image stacks straddle the clip's own position.
 * the side of a text is a tinted silhouette behind the face. a chroma key on text keeps its flat extrude instead.
 */
export function planeFor(project: Project, layer: Layer3D, rig: CameraRig, channel: Channel = 'default', sides?: Plane3D[]): Plane3D | null {
  syncTextureCaches(project);
  const { clip, source } = layer;
  const box = getClipBox(project, clip, source ? { width: source.width, height: source.height } : undefined);
  const shape = clip.shape ?? 'plane';
  let image: TexImageSource;
  let cacheKey: string | undefined;
  // extra texture room around the clip box (text / shape), in canvas pixels
  let padX = 0;
  let padY = 0;
  // size in pixels of the picture, for the clip look (0 = unknown)
  let lw = 0;
  let lh = 0;
  let sideTex: { canvas: AnyCanvas; key: string | undefined } | null = null;
  // a shape whose line goes around the solid: its picture is the bare figure
  let bareShape = false;
  // the clip's own box before the texture room of a text / shape is added: the default thickness of a solid follows this
  // (without the stretch of that side: stretching x or y alone never changes the depth, scaleZ does)
  const ownW = box.width / stretchX(clip.transform);
  const ownH = box.height / stretchY(clip.transform);
  // a keyed picture (chroma key) cannot be put on the silhouette cheaply: such a clip keeps the flat extrude baked into its
  // picture (look and key act on all of it) instead of the stack of side planes
  const stacked = clip.type === 'text' && hasTextDepth(clip) && !isKeyActive(clip.chromaKey);
  // only an explicit thickness gives an image plane depth. scaleZ changes the depth without stretching the face.
  const imageDepth = clip.type === 'image' && clip.threeD && shape === 'plane' && clip.shapeDepth != null && clip.shapeDepth > 0
    ? finite(clip.shapeDepth * clip.transform.scale * stretchZ(clip.transform)) : 0;
  // a clip that is not a stack (any more) keeps no planes
  if (!stacked && imageDepth <= 0 && sideStacks.size > 0) sideStacks.delete(clip.id);
  if (clip.type === 'text') {
    const t = textTexture(clip, layer.time, stacked);
    if (!t) return null;
    if (stacked && sides) sideTex = textSide(t, clip, layer.time, clip.extrude!.color);
    // the texture has room around the text for outlines, shadows and moving letters
    const room = padAxes(clip, t.margin);
    padX = room.x;
    padY = room.y;
    box.width += padX * 2;
    box.height += padY * 2;
    image = t.canvas;
    cacheKey = t.key;
    lw = t.canvas.width;
    lh = t.canvas.height;
  } else if (clip.type === 'shape') {
    // a line around a solid is geometry (plane.outline below), so the picture is the bare figure on the unpadded box
    bareShape = lineOnSolid(clip);
    const t = shapeTexture(clip, bareShape);
    if (!t) return null;
    const room = padAxes(clip, t.margin);
    padX = room.x;
    padY = room.y;
    box.width += padX * 2;
    box.height += padY * 2;
    image = t.canvas;
    cacheKey = t.key;
    lw = t.canvas.width;
    lh = t.canvas.height;
  } else {
    if (!source) return null;
    lw = source.width;
    lh = source.height;
    image = source.image as TexImageSource;
    // still images keep their texture between frames, video uploads every frame
    // (the preview decodes big pictures smaller and re-decodes when the project grows: the key follows the real pixels,
    // so a sharper decode replaces the texture and an export never reuses a copy made from the preview's smaller one)
    const px = image as { width?: number; height?: number };
    cacheKey = clip.type === 'image' ? `img:${clip.assetId}:${px.width || source.width}x${px.height || source.height}` : undefined;
  }
  // a keyed look or mask value: the looked picture is new every frame, so it does not get a texture key (see animatesPicture)
  // (the bare figure of a solid does not change with the keys of its line: that one keeps its key)
  if (cacheKey !== undefined && (bareShape && clip.type === 'shape' ? bareAnimates(clip) : animatesPicture(clip))) cacheKey = undefined;
  if (lw > 0 && lh > 0 && hasClipLook(clip)) {
    const looked = lookedTexture(clip, image, lw, lh, cacheKey, channel);
    image = looked.image;
    cacheKey = looked.key;
  }
  // the mask comes after the look and before crop / radius / placement
  if (lw > 0 && lh > 0 && hasMask(clip)) {
    const masked = maskedTexture(clip, image, lw, lh, cacheKey, channel);
    image = masked.image;
    cacheKey = masked.key;
  }
  let model = clipModelMatrix(
    box,
    clip.transform,
    clip.lookAt,
    rig.eye,
    clip.parent ? parentModelMatrix(project, clip, layer.poseTime ?? layer.time, layer.time) : null,
    clip.lookAt === 'clip' ? clipLookPoint(project, clip, layer.poseTime ?? layer.time, layer.time) : null,
  );
  let uv: [number, number, number, number] | undefined;
  let radius: number | undefined;
  let size: [number, number] | undefined;
  const crop = normalizeCrop(clip.crop);
  if (crop) {
    let c = crop;
    if (padX > 0 || padY > 0) {
      // the texture has room around the clip box: crop relative to the clip box, not to the texture
      c = paddedCrop(crop, box.width - padX * 2, box.height - padY * 2, padX, padY);
    }
    uv = [c.left, c.top, 1 - c.left - c.right, 1 - c.top - c.bottom];
    // a plane shrinks to the kept rectangle, offset inside its local box so it stays in place under
    // rotation. box / sphere / cylinder only show the kept window of the picture, stretched over the
    // whole surface (the geometry keeps its size).
    if (shape === 'plane') {
      model = mul(mul(model, translation((c.left - c.right) / 2, (c.top - c.bottom) / 2, 0)), scaling(uv[2], uv[3], 1));
    }
  }
  // rounded corners: planes of video / image only (a rect shape is rounded inside its own texture,
  // text has backgroundRadius, wraps keep their geometry)
  if (shape === 'plane' && (clip.type === 'video' || clip.type === 'image') && clip.radius && clip.radius > 0) {
    const kw = uv ? box.width * uv[2] : box.width;
    const kh = uv ? box.height * uv[3] : box.height;
    radius = radiusPx(clip.radius, kw, kh);
    size = [kw, kh];
  }
  let solidDepth = 1;
  if (shape !== 'plane') {
    // thickness: a box is as deep as the clip is tall unless set, round shapes are as deep as they are wide
    const fallback = shape === 'box' ? ownH : ownW;
    const depth = clip.shapeDepth !== undefined && clip.shapeDepth > 0 && shape !== 'sphere' ? clip.shapeDepth * clip.transform.scale : fallback;
    solidDepth = Math.max(1, depth * stretchZ(clip.transform));
    model = mul(model, scaling(1, 1, solidDepth));
  }
  const plane: Plane3D = { image, cacheKey, model, alpha: layer.alpha, shape };
  // the direction loop: the shader slides the picture (the texture keeps its key, its mipmaps and its filtering)
  const drift = contentDrift(clip, layer.poseTime ?? layer.time);
  if (drift) plane.drift = [drift.x, drift.y, drift.sx, drift.sy];
  const k = clip.lit;
  if (k != null && k > 0) plane.lit = k < 1 ? k : 1;
  // a bent plane (bend.ts): its own length without the texture room, the crop window of the mesh along the axis
  if (shape === 'plane' && clip.bend && isBent(clip)) {
    const tall = clip.bend.along === 'height';
    const full = tall ? box.height : box.width;
    const own = full - 2 * (tall ? padY : padX);
    const pb = planeBend(clip.bend, own, full, uv ? (tall ? uv[1] : uv[0]) : 0, uv ? (tall ? uv[3] : uv[2]) : 1);
    if (pb) plane.bend = pb;
  }
  // a motion blur draws one video frame once per copy: the renderer may keep the first upload (renderer.ts acquire)
  if (layer.serial !== undefined && cacheKey === undefined && source && image === (source.image as TexImageSource)) plane.serial = layer.serial;
  if (clip.type === 'shape' && shape !== 'plane' && lineOnSolid(clip)) {
    // the box is not padded here (the bare picture has no room around it), so it is the size the solid is scaled by
    const rgb = parseHexColor(clip.stroke!.color) ?? [1, 1, 1];
    plane.outline = {
      color: [rgb[0], rgb[1], rgb[2], 1],
      width: clip.stroke!.width * clip.transform.scale,
      size: [box.width, box.height, solidDepth],
      hollow: clip.filled === false,
    };
  }
  if (shape !== 'plane' && !stacked && clip.faces) {
    const faces = facePictures(project, layer, clip, box.width, box.height, solidDepth, channel);
    if (faces) plane.faces = faces;
  }
  if (uv) plane.uv = uv;
  if (radius && size) {
    plane.radius = radius;
    plane.size = size;
  }
  if (imageDepth > 0 && sides) {
    // rotate around the middle of the thickness. the same looked and masked picture gives every slice its
    // colour and alpha, including transparent holes. sideOffsets caps even an animated stack at 48 copies.
    if (plane.bend) plane.bend = withLift(plane.bend, -imageDepth / 2);
    else plane.model = mul(model, translation(0, 0, -imageDepth / 2));
    const list = sidePlanes(clip.id, plane, imageDepth, image, cacheKey, layer.alpha);
    // the face shares the picture too: include it in the shader's alpha correction so fades stay at clip opacity.
    plane.stack = list.length + 1;
    for (const p of list) {
      p.stack = plane.stack;
      p.radius = plane.radius;
      p.size = plane.size;
      p.drift = plane.drift;
      p.serial = plane.serial;
      sides.push(p);
    }
  } else if (sideTex && sides) {
    // the mask hides the side like it hides the face: the silhouette goes through it too (its own copy: 'id|side').
    // the colour part of the look (adjust) does not touch a flat colour, a chroma key took the stack away above.
    let sideImage = sideTex.canvas as TexImageSource;
    let sideKey = sideTex.key;
    if (lw > 0 && lh > 0 && hasMask(clip)) {
      const masked = maskedTexture(clip, sideImage, lw, lh, sideKey, channel, clip.id + SIDE_COPY);
      sideImage = masked.image;
      sideKey = masked.key;
    }
    // farthest first, the face last: the order the planes are given in is the order coplanar ties keep (order.ts)
    const list = sidePlanes(clip.id, plane, depthPixels(clip), sideImage, sideKey, layer.alpha);
    for (const p of list) sides.push(p);
  }
  return plane;
}

const NO_LINES: Lines3D[] = [];

/* ---------- one bad clip must not kill the frame ---------- */

const reportedClips = new Set<string>();

/**
 * say once per clip id that a clip could not be drawn (console.warn, never per frame). true the first time.
 * a broken clip is skipped, the rest of the frame (preview and export alike) is drawn without it.
 */
export function reportClipError(id: string, err: unknown): boolean {
  if (reportedClips.has(id)) return false;
  if (reportedClips.size >= 500) reportedClips.clear();
  reportedClips.add(id);
  console.warn(`clip ${id} could not be drawn and is left out of the frame`, err);
  return true;
}

/** forget what was reported (a new project, tests) */
export function resetClipErrors(): void {
  reportedClips.clear();
}

/**
 * run the painting of one clip so that an error in it only costs that clip: the canvas state (save stack, alpha,
 * composite op, transform) is put back and the error is reported once. true when it ran through.
 */
function guarded(ctx: Ctx, id: string, fn: () => void): boolean {
  ctx.save();
  try {
    fn();
    return true;
  } catch (err) {
    reportClipError(id, err);
    return false;
  } finally {
    // the save above is ours: restoring it undoes whatever the clip left on the state (alpha, op, transform)
    ctx.restore();
  }
}

/**
 * render a run of 3d clips through the camera and lay the result over what is already on the canvas.
 * `op` is how the result mixes with the canvas (a clip with a blend mode is drawn as a run of its own,
 * see paintLayers: it does not depth-test against its neighbours).
 * `sky`: the sky behind the run (only the first run of a frame has it, see paintLayers). a run with no
 * layers and a sky draws the sky alone.
 */
function draw3d(ctx: Ctx, project: Project, layers: Layer3D[], rig: CameraRig, channel: Channel, lines: Lines3D[] = NO_LINES, op: GlobalCompositeOperation = 'source-over', sky: SkyDraw | null = null): void {
  const canvas = ctx.canvas as AnyCanvas | undefined;
  if (!canvas) return;
  const planes: Plane3D[] = [];
  let li = 0;
  for (const layer of layers) {
    // a stack pushes its side planes (far to near) before its face
    const from = planes.length;
    let p: Plane3D | null = null;
    try {
      p = planeFor(project, layer, rig, channel, planes);
    } catch (err) {
      // this clip only: drop what it pushed and go on with the next layer
      planes.length = from;
      reportClipError(layer.clip.id, err);
    }
    if (p) planes.push(p);
    // one layer number per clip: the planes of its stack are not nudged against each other (renderer.ts)
    for (let i = from; i < planes.length; i++) planes[i]!.layer = li;
    li++;
  }
  let anyLit = false;
  let anyBent = false;
  for (const p of planes) {
    if (p.lit !== undefined) anyLit = true;
    if (p.bend !== undefined) anyBent = true;
  }
  // undefined keeps the focus bound to the camera rig
  const out = renderScene(planes, lines, rig.viewProj, rig.eye, canvas.width, canvas.height, channel, project.fog ?? null, undefined, anyLit ? sceneLightAt(project, layers[0]!.time) : null, sky);
  // a project with lit clips but none in this frame: compile the lit program in the background for the first lit frame
  if (!anyLit && usesLight(project)) warmSceneLight(channel);
  // the same for the bent program
  if (!anyBent && usesBend(project)) warmSceneBend(channel);
  if (!out) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = op;
  ctx.drawImage(out, 0, 0, canvas.width, canvas.height);
  ctx.restore();
}

/**
 * a 2d clip as the bent route draws it: its world pose lying on the canvas plane (z 0, no tilt or turn), no parent, no
 * look target, a plane. threeD stays off, so a 2d text keeps its flat extrude baked in its picture (hasTextDepth needs 3d).
 * a 2d parent's scale is in the world box, so the span (px) scales with it (bend.ts bendInWorld). the pivot stays, so the
 * model places the bent plane where the flat clip is.
 */
export function bentFlatClip(project: Project, clip: VisualClip, poseTime: number): VisualClip {
  const own = clip.transform;
  const wt = clip.parent ? worldTransformOf(project, clip, poseTime) : own;
  const k = own.scale !== 0 ? wt.scale / own.scale : 1;
  const out = {
    ...clip,
    parent: undefined,
    lookAt: undefined,
    shape: undefined,
    lit: undefined,
    faces: undefined,
    transform: { ...wt, z: 0, rotX: 0, rotY: 0 },
    bend: bendInWorld(clip.bend, k),
  } as VisualClip;
  // the text caches read no field that changed here
  if (clip.type === 'text') noteRawClip(out, clip);
  // a counter text keeps its live texture (no new key per number)
  if (counterTexts.has(clip)) counterTexts.add(out);
  return out;
}

/**
 * draw bent 2d clips through the home camera, in layer order, each over the last (an ordered render: no depth test
 * between them; a bent clip still hides its own back). the flat line of each sits exactly where the flat picture is.
 * false = no webgl2 here: the caller paints them flat.
 */
function drawBent2d(ctx: Ctx, project: Project, layers: Layer3D[], channel: Channel, op: GlobalCompositeOperation = 'source-over'): boolean {
  const canvas = ctx.canvas as AnyCanvas | undefined;
  if (!canvas) return false;
  const rig = homeRig(project.width, project.height);
  const planes: Plane3D[] = [];
  let li = 0;
  for (const layer of layers) {
    try {
      const p = planeFor(project, layer, rig, channel);
      if (p) {
        p.layer = li;
        planes.push(p);
      }
    } catch (err) {
      reportClipError(layer.clip.id, err);
    }
    li++;
  }
  if (planes.length === 0) return true;
  // no fog, focus, light or sky reach a 2d clip. focus is null, so the home rig's bound focus is never used
  const out = renderScene(planes, NO_LINES, rig.viewProj, rig.eye, canvas.width, canvas.height, channel, null, null, null, null, true);
  if (!out) return false;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = op;
  ctx.drawImage(out, 0, 0, canvas.width, canvas.height);
  ctx.restore();
  return true;
}

/* ---------- the frame ---------- */

export interface RenderOptions {
  /** look through this camera instead of the project's camera clips */
  camera?: Camera3D;
  /**
   * 1 = full quality (export). lower = the live preview may cut corners that cost time and are hard
   * to see in motion (fewer motion blur samples). default 1.
   */
  quality?: number;
  /**
   * true = no background: the frame starts cleared instead of filled with project.background, so a canvas made with
   * alpha stays see-through where nothing covers it (a transparent webm or png export). missing = filled, as always.
   */
  transparent?: boolean;
}

type PaintItem =
  | { kind: 'clip'; clip: VisualClip; track: number }
  | { kind: 'effect'; clip: EffectClip; track: number }
  | { kind: 'transition'; span: TransitionSpan; track: number };

/**
 * everything that paints at a time, bottom layer first, for the tracks BELOW track index `above`
 * (-1 = all tracks). a running transition replaces the clip(s) it blends.
 */
function paintItemsAt(project: Project, time: number, above: number): PaintItem[] {
  const out: PaintItem[] = [];
  const onSides = faceSourceSet(project);
  const mattes = matteTable(project)?.sources;
  const own = ownLayers(project);
  for (let i = project.tracks.length - 1; i > above; i--) {
    const track = project.tracks[i]!;
    if (track.kind !== 'video' || track.hidden) continue;
    let natural: VisualClip | EffectClip | null = null;
    let span: TransitionSpan | null = null;
    for (const clip of clipsOnTrack(project, track.id)) {
      if (clip.type === 'effect') {
        // an effect with a target is not an adjustment layer: it is run on its clip, see paintWithFx. an own effect
        // (chroma key) without target is not one either: it keys the video or picture under it, see frameFx
        if (isTargetedEffect(clip) || own?.has(clip.id)) continue;
        if (time >= clip.start - 1e-6 && time < clipEnd(clip) - 1e-6) natural = clip;
        continue;
      }
      // a clip that is shown on a side of a solid is not painted on its own, and a transition into it does nothing
      if (!isVisualClip(clip) || onSides.has(clip.id) || mattes?.has(clip.id)) continue;
      if (clip.transition && !span) {
        const sp = transitionSpan(project, clip);
        // an outgoing clip that lives on a solid is not blended in: the transition runs from nothing
        if (sp && time >= sp.start - 1e-6 && time < sp.end - 1e-6 && getTransition(sp.id)) span = sp.from && (onSides.has(sp.from.id) || mattes?.has(sp.from.id)) ? { ...sp, from: null } : sp;
      }
      if (time >= clip.start - 1e-6 && time < clipEnd(clip) - 1e-6) natural = clip;
    }
    if (span) out.push({ kind: 'transition', span, track: i });
    else if (natural) out.push(natural.type === 'effect' ? { kind: 'effect', clip: natural, track: i } : { kind: 'clip', clip: natural, track: i });
  }
  return out;
}

interface Env {
  resolve: SourceResolver;
  opts: RenderOptions;
  channel: Channel;
  quality: number;
  /** how many temporal effects deep this pass is */
  depth: number;
  /** the effects that sit on one clip, null when the project has none (the old path, nothing extra runs) */
  fx: TargetIndex | null;
  /** the clips an own layer (a chroma key on a track of its own) is bound to at this frame (see frameFx). null / missing = none */
  bound?: ReadonlySet<string> | null;
  /** the clips cut by a matte and the matte clips (matte.ts). null / missing = none, the old path */
  mattes?: MatteTable | null;
}

/** temporal effects nested deeper than this are ignored (each level multiplies the work) */
const MAX_TEMPORAL_DEPTH = 2;

/** the moments a temporal effect clip (motion blur, echo) blends at a time, or null when it does nothing */
function temporalSamples(raw: EffectClip, time: number, fps: number, quality: number): TemporalSample[] | null {
  const def = getEffect(raw.effect);
  if (!def || !def.temporal) return null;
  const clip = resolveClip(raw, time);
  const amount = clip.amount * fadeFactor(clip, time);
  if (!(amount > 0.001)) return null;
  const params: Record<string, number> = {};
  for (const p of def.params) {
    const v = clip.params[p.key];
    params[p.key] = typeof v === 'number' && Number.isFinite(v) ? v : p.default;
  }
  const samples = def.temporal(params, Math.min(1, amount), fps, quality, time).filter((sm) => sm.weight > 0);
  if (samples.length < 2) return null;
  return pruneSamples(samples);
}

/**
 * how far the temporal effects (motion blur, echo, frame blend, strobe) that are on at a time reach into the
 * past and the future, in seconds (both >= 0), or null when none is on. effects stacked on each other add up.
 * the export uses it to keep the pictures of clips that only show in those other moments (around a cut).
 */
export function temporalReach(project: Project, time: number, quality = 1): { back: number; ahead: number } | null {
  let back = 0;
  let ahead = 0;
  let any = false;
  for (const track of project.tracks) {
    if (track.kind !== 'video' || track.hidden) continue;
    for (const clip of project.clips) {
      if (clip.type !== 'effect' || clip.trackId !== track.id || clip.target) continue;
      if (time < clip.start - 1e-6 || time >= clipEnd(clip) - 1e-6) continue;
      const samples = temporalSamples(clip, time, project.fps || 30, quality);
      if (!samples) continue;
      let lo = 0;
      let hi = 0;
      for (const sm of samples) {
        if (sm.offset < lo) lo = sm.offset;
        if (sm.offset > hi) hi = sm.offset;
      }
      back -= lo;
      ahead += hi;
      any = true;
    }
  }
  return any ? { back, ahead } : null;
}

/**
 * drop samples whose share of the total weight is below 1/512 (they cannot change an 8-bit pixel) but
 * always keep the largest one, then renormalize so the weights add up to 1. order is kept.
 */
export function pruneSamples(samples: TemporalSample[]): TemporalSample[] {
  let total = 0;
  let big = 0;
  for (let i = 0; i < samples.length; i++) {
    total += samples[i]!.weight;
    if (samples[i]!.weight > samples[big]!.weight) big = i;
  }
  const kept: TemporalSample[] = [];
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const sm = samples[i]!;
    if (i !== big && sm.weight / total < 1 / 512) continue;
    kept.push(sm);
    sum += sm.weight;
  }
  return kept.map((sm) => ({ offset: sm.offset, weight: sm.weight / sum }));
}

/** reach of a clip path on a side that is not cropped (text / shape keep their outline and shadow room there) */
const OPEN_SIDE = 1e5;

/**
 * draw one flat (2d) clip. `blend` false ignores clip.blend (layers of a transition mix with normal
 * blending, the mixed result carries the blend). a clip without crop / radius / blend takes the plain path.
 */
function paintFlat(ctx: Ctx, project: Project, clip0: VisualClip, source: FlatSource | null, alpha: number, time: number, blend = true, poseTime = time): void {
  // under a parent the clip is drawn with its world pose (a clip without a parent takes the plain path)
  let clip = clip0;
  if (clip0.parent) {
    const wt = worldTransformOf(project, clip0, poseTime);
    if (wt !== clip0.transform) clip = { ...clip0, transform: wt } as VisualClip;
  }
  const box = pictureBox(getClipBox(project, clip, source ? { width: source.width, height: source.height } : undefined));
  const op = blend ? blendOp(clip.blend) : null;
  const crop = normalizeCrop(clip.crop);
  ctx.save();
  ctx.globalAlpha = alpha;
  if (op) ctx.globalCompositeOperation = op;
  ctx.translate(box.cx, box.cy);
  if (box.rotation) ctx.rotate((box.rotation * Math.PI) / 180);
  if (clip.type === 'text' || clip.type === 'shape') {
    if (crop) {
      // clip to the kept rectangle; an edge that is not cut stays open for outlines and shadows
      const w = box.width;
      const h = box.height;
      const x0 = crop.left > 0 ? -w / 2 + crop.left * w : -OPEN_SIDE;
      const x1 = crop.right > 0 ? w / 2 - crop.right * w : OPEN_SIDE;
      const y0 = crop.top > 0 ? -h / 2 + crop.top * h : -OPEN_SIDE;
      const y1 = crop.bottom > 0 ? h / 2 - crop.bottom * h : OPEN_SIDE;
      ctx.beginPath();
      ctx.rect(x0, y0, x1 - x0, y1 - y0);
      ctx.clip();
    }
    // a rect shape rounds itself (shape.ts), other shapes and text ignore radius
    if (source && source.pad !== undefined) {
      // a text / shape picture that went through a look or a mask (a texture with room around the box)
      try {
        const p = padAxes(clip, source.pad);
        ctx.drawImage(source.image, -box.width / 2 - p.x, -box.height / 2 - p.y, box.width + p.x * 2, box.height + p.y * 2);
      } catch {
        // not drawable: skipped
      }
    } else if (clip.type === 'text') drawText(ctx, clip, time - clip.start);
    else drawShape(ctx, clip, box.width, box.height, clip.transform.scale);
  } else if (source) {
    try {
      if (!crop && !(clip.radius !== undefined && clip.radius > 0)) {
        ctx.drawImage(source.image, -box.width / 2, -box.height / 2, box.width, box.height);
      } else {
        const k = cropRect(box.width, box.height, crop);
        if (clip.radius !== undefined && clip.radius > 0) {
          roundedRectPath(ctx, k.x, k.y, k.width, k.height, radiusPx(clip.radius, k.width, k.height));
          ctx.clip();
        }
        if (crop) {
          // the source rectangle is in pixels of the image itself, which the preview may have decoded smaller
          const real = source.pw !== undefined && source.ph !== undefined ? null : imagePixelSize(source.image, source.width, source.height);
          const sw = source.pw ?? real!.w;
          const sh = source.ph ?? real!.h;
          ctx.drawImage(source.image, crop.left * sw, crop.top * sh, (1 - crop.left - crop.right) * sw, (1 - crop.top - crop.bottom) * sh, k.x, k.y, k.width, k.height);
        } else {
          ctx.drawImage(source.image, k.x, k.y, k.width, k.height);
        }
      }
    } catch {
      // a source that is not ready (e.g. a video with no decoded frame yet) is skipped
    }
  }
  ctx.restore();
}

/** true when two poses put the clip in the same place with the same alpha (3d: depth and tilt count too) */
export function samePose(a: Transform, aa: number, b: Transform, ba: number): boolean {
  return (
    Math.abs(a.x - b.x) < 1e-4 &&
    Math.abs(a.y - b.y) < 1e-4 &&
    Math.abs(a.scale - b.scale) < 1e-6 &&
    Math.abs(stretchX(a) - stretchX(b)) < 1e-6 &&
    Math.abs(stretchY(a) - stretchY(b)) < 1e-6 &&
    Math.abs(stretchZ(a) - stretchZ(b)) < 1e-6 &&
    Math.abs(a.rotation - b.rotation) < 1e-4 &&
    Math.abs((a.z ?? 0) - (b.z ?? 0)) < 1e-4 &&
    Math.abs((a.rotX ?? 0) - (b.rotX ?? 0)) < 1e-4 &&
    Math.abs((a.rotY ?? 0) - (b.rotY ?? 0)) < 1e-4 &&
    Math.abs(aa - ba) < 1e-4
  );
}

/** true when two number lists (a matrix, a point) are the same within a hair; two nulls are the same */
function sameNums(a: ArrayLike<number> | null, b: ArrayLike<number> | null): boolean {
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 1e-4) return false;
  return true;
}

/** a bent 2d layer: the clip as drawBent2d draws it, plus the resolved 2d clip for the flat fallback */
interface BentLayer extends Layer3D {
  flat: VisualClip;
}

/** draw a run of bent 2d layers; without webgl2 each is painted flat the old way. blend false = like paintFlat's blend */
function paintBent(ctx: Ctx, project: Project, run: BentLayer[], env: Env, op: GlobalCompositeOperation, blend: boolean): void {
  if (drawBent2d(ctx, project, run, env.channel, op)) return;
  for (const l of run) {
    const pic = prepareFlat(project, l.flat, l.source, l.time, env.channel, l.alpha);
    paintFlat(ctx, project, l.flat, pic, l.alpha, l.time, blend);
  }
}

/**
 * a flat clip that is drawn through the gpu at the home camera: a bent one, or one whose picture drifts (the direction
 * loop: the shader slides the picture with its mipmaps, no picture is redrawn per frame). paintBent falls back to the
 * flat canvas path (prepareFlat, which drifts on a canvas) when there is no gpu.
 */
function onGpuFlat(clip: VisualClip): boolean {
  return isBent(clip) || clip.motionLoop?.id === 'direction';
}

function bentLayer(project: Project, clip: VisualClip, source: DrawSource | null, alpha: number, time: number, env: Env): BentLayer {
  return { clip: bentFlatClip(project, clip, time), flat: clip, source, alpha, time, resolve: env.resolve };
}

/** one number per motion blur frame, given to the 3d copies (Layer3D.serial) */
let blurSerial = 0;

/**
 * draw a clip with its motion blur: `samples` copies at moments spread over the shutter, each with its own
 * pose (keyframes, motions, parents, fades), summed premultiplied on a scratch layer ('lighter' at 1 / samples) and
 * laid over the frame with the clip's blend mode. the picture itself (video frame, text animation) is the one of the
 * real time, only the placement is blurred. false = nothing to blur (a still clip), the caller draws it plain.
 * inside a transition (blend false) the layer is mixed with normal blending, the mixed result carries the blend.
 * `rig` = the clip is 3d: every copy is a 3d run of its own (one clip through the camera of the frame, at the pose of
 * its sample time: position, depth, tilt, parents and look target move, the camera does not) added into the same
 * accumulator (a camera parent or look target is read at the frame time: the camera is not sampled). one gpu render per copy, so it is only paid by clips that switch the blur on.
 * `bent2d` = the clip is a bent 2d clip: every copy goes through drawBent2d (the home camera).
 */
function paintBlurred(ctx: Ctx, project: Project, raw: VisualClip, source: FlatSource | null, time: number, env: Env, blend = true, rig: CameraRig | null = null, beforeDraw?: () => void, bent2d = false): boolean {
  const times = motionBlurTimes(time, project.fps || 30, raw.motionBlur, env.quality);
  if (times.length < 2) return false;
  // 'trail' / 'ghost' choose their own moments and weights; 'even' (or no style) keeps the old times and equal shares
  let weights: number[] | null = null;
  let over = false;
  const style = raw.motionBlur?.style;
  if (style === 'trail' || style === 'ghost') {
    // ghost draws separate copies: their number is the look, so it does not follow the preview quality
    const count = style === 'ghost' ? Math.min(MAX_MOTION_BLUR_SAMPLES, Math.floor(raw.motionBlur!.samples)) : times.length;
    const plan = blurPlan(style, count, Math.min(2, raw.motionBlur!.shutter) / (project.fps || 30));
    times.length = 0;
    weights = [];
    over = plan.over;
    for (const sm of plan.samples) {
      times.push(time + sm.offset);
      weights.push(sm.weight);
    }
  }
  const end = Math.max(raw.start, clipEnd(raw) - 1e-4);
  // a copy never comes from outside the clip (it would fade the first frames)
  for (let i = 0; i < times.length; i++) times[i] = Math.min(end, Math.max(raw.start, times[i]!));
  const pose = (t: number) => {
    const c = resolveVisual(raw, t, project, time);
    return {
      c,
      a: c.transform.opacity * fadeFactor(c, t),
      w: worldTransformOf(project, c, t),
      // 3d only: what a parent chain or a look target does in space (worldTransformOf only knows the flat part)
      m: rig && c.parent ? parentModelMatrix(project, c, t, time) : null,
      l: rig && c.lookAt === 'clip' ? clipLookPoint(project, c, t, time) : null,
      // the bend angle at this moment: a bend that is keyed and moving needs copies too
      b: isBent(c) ? c.bend!.angle : 0,
    };
  };
  // still = every sample has the pose of the first one (not just the two ends: at the turning point of a
  // move the ends match while the middle is somewhere else)
  const poses: ReturnType<typeof pose>[] = [pose(times[0]!)];
  const first = poses[0]!;
  let still = true;
  for (let i = times.length - 1; i >= 1 && still; i--) {
    const p = pose(times[i]!);
    poses[i] = p;
    if (!samePose(first.w, first.a, p.w, p.a) || !sameNums(first.m, p.m) || !sameNums(first.l, p.l) || Math.abs(first.b - p.b) >= 1e-4) still = false;
  }
  if (still) return false;
  // one number for all copies of this frame: a 3d video frame is uploaded once, not once per copy (Plane3D.serial)
  const serial = rig || bent2d ? ++blurSerial : undefined;
  const canvas = ctx.canvas as AnyCanvas | undefined;
  const copy = scratchFor(ctx, env.channel, 'mbCopy');
  const acc = scratchFor(ctx, env.channel, 'mbAcc', true);
  if (!canvas || !copy || !acc) return false;
  // the clip really moves: now (and not before) the 3d run in the bin is composited, so a still clip stays in it
  beforeDraw?.();
  clearScratch(acc);
  const share = 1 / times.length;
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!;
    const p = poses[i] ?? pose(t);
    if (p.a <= 0.001) continue;
    clearScratch(copy);
    if (rig) draw3d(copy.ctx, project, [{ clip: p.c, source, alpha: p.a, time, poseTime: t, resolve: env.resolve, serial }], rig, env.channel);
    else if (bent2d) {
      // a copy that is flat at its sample time still goes through the home camera: the same picture within sampling noise
      const layer: Layer3D = { clip: bentFlatClip(project, p.c, t), source, alpha: p.a, time, poseTime: t, resolve: env.resolve, serial };
      if (!drawBent2d(copy.ctx, project, [layer], env.channel)) paintFlat(copy.ctx, project, p.c, source, p.a, time, false, t);
    } else paintFlat(copy.ctx, project, p.c, source, p.a, time, false, t);
    acc.ctx.save();
    acc.ctx.setTransform(1, 0, 0, 1, 0, 0);
    acc.ctx.globalAlpha = weights ? weights[i]! : share;
    acc.ctx.globalCompositeOperation = over ? 'source-over' : 'lighter';
    acc.ctx.drawImage(copy.canvas, 0, 0, canvas.width, canvas.height);
    acc.ctx.restore();
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = (blend ? blendOp(raw.blend) : null) ?? 'source-over';
  ctx.drawImage(acc.canvas, 0, 0, canvas.width, canvas.height);
  ctx.restore();
  return true;
}

/**
 * the passes of the effects that sit on a clip at the frame time (EffectClip.target), in run order, or null when
 * there are none (the clip is drawn the old way). temporal effects (motion blur, echo, frame blend, strobe) on one
 * clip are not supported: effectPassAt gives no pass for them, so they do nothing.
 */
export function clipFxPasses(project: Project, fx: TargetIndex | null, clipId: string, frameTime: number): EffectPass[] | null {
  if (!fx) return null;
  const list = effectsOnClip(fx, project, clipId, frameTime);
  if (!list) return null;
  let passes: EffectPass[] | null = null;
  for (const e of list) {
    const pass = effectPassAt(e, frameTime, beatGridOf(project, e), loopSpanOf(project.clips, e));
    if (pass) (passes ??= []).push(pass);
  }
  return passes;
}

/** what renderFrame hands the paint walk about the effects that sit on one clip at a frame */
export interface FrameFx {
  /** the targeted effects plus the own layers bound at this frame. null = none at all (the old path) */
  fx: TargetIndex | null;
  /** ids of the clips an own layer is bound to at this frame. null = none */
  bound: ReadonlySet<string> | null;
}

/**
 * the effects that sit on one clip at `time`: the targeted ones (targetIndex) and, for every own effect without target
 * on screen (a chroma key on a track of its own), the nearest video or image clip below it in the paint order (both
 * sides of a transition), after that clip's own effects. other layers, text and shapes on the way down are skipped.
 * a project without own layers costs one map lookup.
 */
export function frameFx(project: Project, time: number): FrameFx {
  const base = targetIndex(project);
  const own = ownLayers(project);
  if (!own) return { fx: base, bound: null };
  // a frozen side of a transition looks its effects up at its edge frame, so a layer that ended or starts within
  // half a transition of the frame still binds (effectsOnClip checks the time again for every lookup)
  let reach = -1;
  const layers: OwnLayer[] = [];
  for (const clip of own.values()) {
    const track = project.tracks.findIndex((t) => t.id === clip.trackId);
    const t = project.tracks[track];
    if (!t || t.kind !== 'video' || t.hidden) continue;
    if (!onAt(clip, time)) {
      if (reach < 0) reach = longestTransition(project) / 2;
      if (time < clip.start - reach - 1e-6 || time >= clipEnd(clip) + reach + 1e-6) continue;
    }
    layers.push({ clip, track });
  }
  if (layers.length === 0) return { fx: base, bound: null };
  const picture = (c: VisualClip | null): c is VisualClip => !!c && (c.type === 'video' || c.type === 'image');
  const targets: BindTarget[] = [];
  const pics = new Map<string, VisualClip>();
  for (const it of paintItemsAt(project, time, -1)) {
    const keys = it.kind === 'clip' ? [it.clip].filter(picture) : it.kind === 'transition' ? [it.span.from, it.span.to].filter(picture) : [];
    for (const c of keys) pics.set(c.id, c);
    if (keys.length > 0) targets.push({ track: it.track, keys: keys.map((c) => c.id) });
  }
  // a matte clip is not painted on its own, but a key layer right above it keys it (a green screen used as a matte)
  const mt = matteTable(project);
  if (mt) {
    const onSides = faceSourceSet(project);
    for (const src of mt.sourceClips) {
      if (!picture(src) || onSides.has(src.id) || time < src.start - 1e-6 || time >= clipEnd(src) - 1e-6) continue;
      pics.set(src.id, src);
      targets.push({ track: project.tracks.findIndex((t) => t.id === src.trackId), keys: [src.id] });
    }
  }
  const bound = new Map<string, EffectClip[]>();
  for (const [id, list] of bindOwnLayers(layers, targets)) {
    const pic = pics.get(id)!;
    const live = list.filter((l) => onAt(l, time) || onAt(l, clampIntoClip(pic, time)));
    if (live.length > 0) bound.set(id, live);
  }
  if (bound.size === 0) return { fx: base, bound: null };
  return { fx: withOwnLayers(base, bound), bound: new Set(bound.keys()) };
}

function onAt(clip: EffectClip, time: number): boolean {
  return time >= clip.start - 1e-6 && time < clipEnd(clip) - 1e-6;
}

function longestTransition(project: Project): number {
  let max = 0;
  for (const c of project.clips) if (isVisualClip(c) && c.transition && c.transition.duration > max) max = c.transition.duration;
  return max;
}

/**
 * draw ONE clip with effects on it. `draw` paints the clip alone (nothing else of the frame) into a transparent
 * scratch canvas of the frame's size and transform, so the effect sees the clip where it is on screen. the passes run
 * on that picture, then the result is laid over `ctx` with `op` (the clip's blend mode, null = normal).
 * the clip's opacity, fades and per-clip motion blur are part of the picture `draw` makes (so the effect gets the
 * clip as it would have been drawn); the blend mode is applied at the end.
 *
 * alpha (EffectDef.alpha, the rules are in engine/effects/glsl.ts):
 *  - only keep effects: the plain run. the picture goes in un-premultiplied, the effects return opaque colour and the
 *    result is cut back to the outline the picture has ('source-in'), so a text with a tint is still text.
 *  - at least one moves or own effect: one alpha run over all the passes (renderEffectsAlpha). the picture goes in
 *    premultiplied. a moves or own effect returns premultiplied colour with its own alpha, so the outline moves,
 *    spreads or gets holes with the picture. a keep effect in the same run reads straight colour and is cut to the
 *    alpha at that point. the result replaces the picture ('copy').
 * when the alpha run gives nothing (no webgl2 alpha context) the plain run is the fallback.
 * false = could not (no scratch canvas): nothing was drawn, the caller draws the clip plain.
 */
function paintWithFx(ctx: Ctx, project: Project, passes: EffectPass[], op: GlobalCompositeOperation | null, env: Env, draw: (target: Ctx) => void): boolean {
  const canvas = ctx.canvas as AnyCanvas | undefined;
  const pic = scratchFor(ctx, env.channel, 'fxPic');
  if (!canvas || !pic) return false;
  clearScratch(pic);
  draw(pic.ctx);
  const opts = { projectWidth: project.width, projectHeight: project.height, channel: env.channel };
  const w = pic.canvas.width;
  const h = pic.canvas.height;
  let out = needsAlphaRun(passes) ? renderEffectsAlpha(pic.canvas, w, h, passes, opts) : null;
  // premultiplied with its own alpha: it replaces the picture
  let mode: GlobalCompositeOperation = 'copy';
  if (!out) {
    out = renderEffects(pic.canvas, w, h, passes, opts);
    mode = 'source-in';
  }
  if (out) {
    pic.ctx.save();
    pic.ctx.setTransform(1, 0, 0, 1, 0, 0);
    pic.ctx.globalAlpha = 1;
    pic.ctx.globalCompositeOperation = mode;
    pic.ctx.drawImage(out, 0, 0, w, h);
    pic.ctx.restore();
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = op ?? 'source-over';
  ctx.drawImage(pic.canvas, 0, 0, canvas.width, canvas.height);
  ctx.restore();
  return true;
}

/**
 * draw one clip by itself (2d or 3d) at a time, e.g. onto a transition layer. false when nothing was drawn.
 * `frameTime` is the time of the frame (a frozen side of a transition is drawn at another time). the effects that sit
 * on the clip are looked up and evaluated at the frame time clamped into the clip's own range, so a frozen edge keeps
 * the effects its edge frame has (the frame time itself is before the start / after the end of that clip).
 */
function paintAlone(ctx: Ctx, project: Project, raw: VisualClip, time: number, env: Env, rig: () => CameraRig, frozen = false, frameTime = time): boolean {
  let drawn = false;
  const matte = env.mattes?.byClip.get(raw.id);
  guarded(ctx, raw.id, () => {
    // a transition side: normal blending, the mix goes on with the blend mode of the incoming clip
    drawn = matte ? paintMatted(ctx, project, raw, matte, time, env, rig, frozen, frameTime, null) : paintAloneRaw(ctx, project, raw, time, env, rig, frozen, frameTime);
  });
  return drawn;
}

function paintAloneRaw(ctx: Ctx, project: Project, raw: VisualClip, time: number, env: Env, rig: () => CameraRig, frozen: boolean, frameTime: number): boolean {
  // a frozen side of a transition sits on its edge frame: its entrance / exit would hold it at nothing, so only the loop runs
  const clip = frozen && (raw.motionIn || raw.motionOut) ? resolveVisual({ ...raw, motionIn: null, motionOut: null }, time, project) : resolveVisual(raw, time, project);
  const alpha = clip.transform.opacity * fadeFactor(clip, time);
  if (alpha <= 0.001) return false;
  let source: DrawSource | null = null;
  if (raw.type === 'video' || raw.type === 'image') {
    source = env.resolve(raw, raw.type === 'video' ? sourceTimeAt(raw, time) : 0);
    if (!source) return false;
  }
  const passes = env.fx ? clipFxPasses(project, env.fx, raw.id, clampIntoClip(raw, frameTime)) : null;
  // the motion blur of a clip inside a transition (a frozen side has no entrance / exit to blur)
  const blurRaw = frozen && (raw.motionIn || raw.motionOut) ? ({ ...raw, motionIn: null, motionOut: null } as VisualClip) : raw;
  if (clip.threeD) {
    const run = (c: Ctx) => {
      if (!(raw.motionBlur && paintBlurred(c, project, blurRaw, source, time, env, false, rig()))) draw3d(c, project, [{ clip, source, alpha, time, resolve: env.resolve }], rig(), env.channel);
    };
    if (!(passes && paintWithFx(ctx, project, passes, null, env, run))) run(ctx);
  } else if (onGpuFlat(clip)) {
    const layer = bentLayer(project, clip, source, alpha, time, env);
    const run = (c: Ctx) => {
      if (!(raw.motionBlur && paintBlurred(c, project, blurRaw, source, time, env, false, null, undefined, true))) paintBent(c, project, [layer], env, 'source-over', false);
    };
    if (!(passes && paintWithFx(ctx, project, passes, null, env, run))) run(ctx);
  } else {
    const pic = prepareFlat(project, clip, source, time, env.channel, raw.motionBlur ? 0 : alpha);
    const run = (c: Ctx) => {
      // a keyed bend that is flat now but not at the sample times: the copies are bent
      if (raw.motionBlur && hasBend(raw) && paintBlurred(c, project, blurRaw, source, time, env, false, null, undefined, true)) return;
      if (!(raw.motionBlur && paintBlurred(c, project, blurRaw, pic, time, env, false))) paintFlat(c, project, clip, pic, alpha, time, false);
    };
    if (!(passes && paintWithFx(ctx, project, passes, null, env, run))) run(ctx);
  }
  return true;
}

/** a full frame picture onto ctx in canvas pixels with op */
function layFull(ctx: Ctx, pic: CanvasImageSource, op: GlobalCompositeOperation, w: number, h: number): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = op;
  ctx.drawImage(pic, 0, 0, w, h);
  ctx.restore();
}

/**
 * one clip cut by its matte (matte.ts). the matte clip alone at the same time goes into 'matteSrc' (luma: its brightness
 * becomes alpha in one gpu pass), the clip as paintAloneRaw draws it into 'matteFill', 'destination-in' keeps it where
 * the matte is ('destination-out' when inverted), the result goes on ctx with `op` (its blend mode, null = normal). a matte
 * clip that does not play or draws nothing is an empty matte. no webgl2: luma uses the alpha. false = nothing drawn.
 */
function paintMatted(ctx: Ctx, project: Project, raw: VisualClip, matte: MatteRef, time: number, env: Env, rig: () => CameraRig, frozen: boolean, frameTime: number, op: GlobalCompositeOperation | null): boolean {
  const canvas = ctx.canvas as AnyCanvas | undefined;
  const fill = scratchFor(ctx, env.channel, 'matteFill');
  const hole = scratchFor(ctx, env.channel, 'matteSrc');
  // no scratch canvas: drawn as if it had no matte
  if (!canvas || !fill || !hole) return paintAloneRaw(ctx, project, raw, time, env, rig, frozen, frameTime);
  const inv = isInverted(matte.mode);
  const src = matte.src;
  const plays = time >= src.start - 1e-6 && time < clipEnd(src) - 1e-6;
  if (!plays && !inv) return false;
  clearScratch(hole);
  let cut = false;
  if (plays) {
    // at the time the clip is drawn, its own effects too. an error in it = an empty matte
    guarded(hole.ctx, src.id, () => {
      cut = paintAloneRaw(hole.ctx, project, src, time, env, rig, false, time);
    });
    if (!cut) clearScratch(hole);
  }
  if (!cut && !inv) return false;
  if (cut && (matte.mode === 'luma' || matte.mode === 'luma-inv')) {
    const w = hole.canvas.width;
    const h = hole.canvas.height;
    const out = renderEffectsAlpha(hole.canvas, w, h, [MATTE_LUMA_PASS], { projectWidth: project.width, projectHeight: project.height, channel: env.channel });
    // the runner's canvas is reused by its next call: copied right away
    if (out) layFull(hole.ctx, out, 'copy', w, h);
  }
  clearScratch(fill);
  if (!paintAloneRaw(fill.ctx, project, raw, time, env, rig, frozen, frameTime)) return false;
  if (cut) layFull(fill.ctx, hole.canvas, inv ? 'destination-out' : 'destination-in', fill.canvas.width, fill.canvas.height);
  layFull(ctx, fill.canvas, op ?? 'source-over', canvas.width, canvas.height);
  return true;
}

function seedOf(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 1000;
  return h;
}

/** which scratch canvases ('tra' / 'trb') hold the picture of a frozen transition side, and for which key */
const sideMemo = new SideMemo();

/**
 * the key of the picture of a transition side, or null when it cannot be proven the same on the next frame. only a side
 * that is frozen on its edge frame and is a flat text / shape / image clip qualifies (see constantSideKind); every input that
 * can change what paintAlone draws is in the key (frozenSideKey). `sc` = the scratch canvas the side is painted into.
 */
function sideKeyOf(project: Project, raw: VisualClip, paintTime: number, frozen: boolean, frameTime: number, env: Env, sc: Scratch): string | null {
  if (env.mattes?.byClip.has(raw.id)) return null;
  // a key layer can change while the side stays frozen: no memo for a bound clip
  if (env.bound?.has(raw.id)) return null;
  if (!constantSideKind(raw.type, raw.threeD, frozen)) return null;
  let image: { source: object; width: number; height: number } | null = null;
  if (raw.type === 'image') {
    // the same resolver call paintAlone makes: a missing picture (still loading) is not constant
    const src = env.resolve(raw, 0);
    const obj = src?.image as (object & { width?: number; height?: number }) | undefined;
    if (!src || !obj || (typeof obj !== 'object' && typeof obj !== 'function')) return null;
    image = { source: obj, width: obj.width || src.width, height: obj.height || src.height };
  }
  const m = typeof sc.ctx.getTransform === 'function' ? sc.ctx.getTransform() : null;
  return frozenSideKey({
    clip: raw,
    project,
    clips: project.clips,
    clipCount: project.clips.length,
    tracks: project.tracks,
    paintTime,
    fxTime: clampIntoClip(raw, frameTime),
    width: sc.canvas.width,
    height: sc.canvas.height,
    matrix: m ? [m.a, m.b, m.c, m.d, m.e, m.f] : [],
    channel: env.channel,
    quality: env.quality,
    fonts: fontsVersion(),
    image,
  });
}

/** blend the outgoing and the incoming clip of a transition and lay the result on the canvas */
function paintTransition(ctx: Ctx, project: Project, time: number, span: TransitionSpan, env: Env, rig: () => CameraRig): void {
  const def = getTransition(span.id);
  const canvas = ctx.canvas as AnyCanvas | undefined;
  // each side is frozen on its edge frame while the other one is the clip that is really playing
  const timeA = span.from ? Math.min(time, clipEnd(span.from) - 1e-4) : 0;
  const timeB = Math.max(time, span.to.start);
  const la = def && canvas && span.from ? scratchFor(ctx, env.channel, 'tra') : null;
  const lb = def && canvas ? scratchFor(ctx, env.channel, 'trb') : null;
  if (!def || !canvas || !lb) {
    // no canvas to blend on: a plain cut
    if (la) sideMemo.set(la.canvas, null);
    if (lb) sideMemo.set(lb.canvas, null);
    const natural = span.from && time < span.to.start ? span.from : span.to;
    paintAlone(ctx, project, natural, natural === span.to ? timeB : timeA, env, rig, natural === span.to ? timeB !== time : timeA !== time, time);
    return;
  }
  // a frozen side that is a still picture is painted (and uploaded to the gpu) once, not every frame: while its key is
  // unchanged the scratch canvas still holds it. anything that is not provably constant is painted as before.
  let hasA = false;
  let keyA: string | null = null;
  if (la && span.from) {
    keyA = sideKeyOf(project, span.from, timeA, timeA !== time, time, env, la);
    if (sideMemo.holds(la.canvas, keyA)) hasA = true;
    else {
      sideMemo.set(la.canvas, null);
      clearScratch(la);
      hasA = paintAlone(la.ctx, project, span.from, timeA, env, rig, timeA !== time, time);
      // only a picture that was drawn is kept: a clip that was skipped (not ready, error) is tried again next frame
      if (hasA) sideMemo.set(la.canvas, keyA);
    }
  } else if (la) sideMemo.set(la.canvas, null);
  let keyB = sideKeyOf(project, span.to, timeB, timeB !== time, time, env, lb);
  let hasB: boolean;
  if (sideMemo.holds(lb.canvas, keyB)) hasB = true;
  else {
    sideMemo.set(lb.canvas, null);
    clearScratch(lb);
    hasB = paintAlone(lb.ctx, project, span.to, timeB, env, rig, timeB !== time, time);
    if (hasB) sideMemo.set(lb.canvas, keyB);
  }
  if (!hasA) keyA = null;
  if (!hasB) keyB = null;
  const p = easeTransition((time - span.start) / Math.max(1e-6, span.end - span.start));
  const out = renderTransition(hasA && la ? la.canvas : null, hasB ? lb.canvas : null, def, p, canvas.width, canvas.height, {
    projectWidth: project.width,
    projectHeight: project.height,
    channel: env.channel as TransitionChannel,
    seed: seedOf(span.to.id),
    keyA: keyA ?? undefined,
    keyB: keyB ?? undefined,
  });
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  // the two sides were painted with normal blending, the mixed result blends like the incoming clip
  ctx.globalCompositeOperation = blendOp(span.to.blend) ?? 'source-over';
  if (out) ctx.drawImage(out, 0, 0, canvas.width, canvas.height);
  else {
    // the shader is broken or webgl is gone: a plain cut
    const pick = span.from && time < span.to.start ? (hasA && la ? la.canvas : null) : hasB ? lb.canvas : null;
    if (pick) ctx.drawImage(pick, 0, 0, canvas.width, canvas.height);
  }
  ctx.restore();
}

/**
 * paint the background and every layer below track index `above` (-1 = the whole frame) at a time.
 * the canvas ends up opaque, unless opts.transparent.
 */
function paintLayers(ctx: Ctx, project: Project, time: number, env: Env, above: number): void {
  const items = paintItemsAt(project, time, above);
  let rig: CameraRig | null = null;
  const getRig = (): CameraRig => (rig ??= cameraRig(env.opts.camera ?? cameraAt(project, time), project.width, project.height));

  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  // the topmost temporal effect (motion blur, echo) replaces everything under it with a blend of
  // those layers at several moments. lower ones are handled inside each of those passes.
  let first = 0;
  if (env.depth < MAX_TEMPORAL_DEPTH) {
    for (let k = items.length - 1; k >= 0; k--) {
      const it = items[k]!;
      if (it.kind !== 'effect') continue;
      const samples = temporalSamples(it.clip, time, project.fps || 30, env.quality);
      if (!samples) continue;
      const sc = scratchFor(ctx, env.channel, `temporal${env.depth}`);
      const acc = scratchFor(ctx, env.channel, `temporalAcc${env.depth}`, true);
      const canvas = ctx.canvas as AnyCanvas | undefined;
      if (!sc || !acc || !canvas) break;
      const inner: Env = { ...env, depth: env.depth + 1 };
      // the weighted sum of the moments, built on a cleared accumulator with 'lighter' (adds the premultiplied
      // pixels) at alpha = weight / total. a running average at alpha = w / runningTotal rounds to 8 bits on every
      // step and late samples vanish (at 32 samples one that differs by under ~16 levels changes nothing). here
      // every sample adds its own true share. a single sample at weight 1 is copied exactly.
      let total = 0;
      for (const sm of samples) total += sm.weight;
      clearScratch(acc);
      for (const sm of samples) {
        // the key layers bind per moment: a cut or a layer edge inside the reach changes what is keyed
        const st = Math.max(0, time + sm.offset);
        paintLayers(sc.ctx, project, st, { ...inner, ...frameFx(project, st) }, it.track);
        acc.ctx.save();
        acc.ctx.setTransform(1, 0, 0, 1, 0, 0);
        acc.ctx.globalAlpha = sm.weight / total;
        acc.ctx.globalCompositeOperation = 'lighter';
        acc.ctx.drawImage(sc.canvas, 0, 0, canvas.width, canvas.height);
        acc.ctx.restore();
      }
      // the sum can fall a level or two short of opaque from rounding: lay it over the background so the frame stays opaque, or clears it when transparent
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      if (env.opts.transparent) ctx.clearRect(0, 0, canvas.width, canvas.height);
      else {
        ctx.fillStyle = project.background || '#000000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(acc.canvas, 0, 0, canvas.width, canvas.height);
      ctx.restore();
      first = k + 1;
      break;
    }
  }
  if (first === 0) {
    if (env.opts.transparent) ctx.clearRect(0, 0, project.width, project.height);
    else {
      ctx.fillStyle = project.background || '#000000';
      ctx.fillRect(0, 0, project.width, project.height);
    }
  }

  // consecutive 3d clips share one depth sorted scene. a 2d clip, a transition or an effect in between splits it.
  let bin: Layer3D[] = [];
  // consecutive bent 2d clips share one ordered render through the home camera. at most one of the two bins holds clips
  let flatBin: BentLayer[] | null = null;
  // the sky (project.sky) goes with the first flush: inside the first run of 3d clips (one render), or alone right
  // before the first thing that paints. every painting path calls flush3d first. a temporal blend above (first > 0)
  // has it in each of its samples already
  let sky: SkyDraw | null = first === 0 && project.sky ? skyDrawFor(project, env.resolve.sky, env.channel, getRig()) : null;
  const flush3d = () => {
    if (bin.length === 0 && !sky) return;
    // emptied first: a failure inside must not leave the same clips to fail again at every flush
    const run = bin;
    const s = sky;
    bin = [];
    sky = null;
    guarded(ctx, run.length > 0 ? run[0]!.clip.id : SKY_ID, () => draw3d(ctx, project, run, getRig(), env.channel, NO_LINES, 'source-over', s));
  };
  const flushFlat = () => {
    if (!flatBin || flatBin.length === 0) return;
    const run = flatBin;
    flatBin = null;
    guarded(ctx, run[0]!.clip.id, () => paintBent(ctx, project, run, env, 'source-over', true));
  };
  const flushRuns = () => {
    flush3d();
    flushFlat();
  };
  // effect clips stack up until the next picture is drawn on top of them (or the frame ends),
  // then run together in one gpu round trip
  let pending: EffectPass[] = [];
  const flushEffects = () => {
    if (pending.length === 0) return;
    applyEffects(ctx, project, pending, env.channel, !!env.opts.transparent);
    pending = [];
  };

  for (let k = first; k < items.length; k++) {
    const it = items[k]!;
    if (it.kind === 'effect') {
      // temporal effects were handled above (or sit too deep): effectPassAt skips them
      const pass = effectPassAt(it.clip, time, beatGridOf(project, it.clip), loopSpanOf(project.clips, it.clip));
      if (pass) {
        flushRuns();
        pending.push(pass);
      }
      continue;
    }
    flushEffects();
    if (it.kind === 'transition') {
      flushRuns();
      paintTransition(ctx, project, time, it.span, env, getRig);
      continue;
    }
    const raw = it.clip;
    // a clip cut by a matte is a run of its own: drawn alone, cut, laid on with its blend mode. a 3d one does not
    // depth-test against the 3d clips around it (like a blended one)
    const matte = env.mattes?.byClip.get(raw.id);
    if (matte) {
      flushRuns();
      guarded(ctx, raw.id, () => {
        paintMatted(ctx, project, raw, matte, time, env, getRig, false, time, blendOp(raw.blend));
      });
      continue;
    }
    // one clip that cannot be drawn is left out, the layers around it are still painted
    guarded(ctx, raw.id, () => {
      // keyframes baked in. the resolver still gets the stored clip (it is keyed by identity).
      const clip = resolveVisual(raw, time, project);
      const alpha = clip.transform.opacity * fadeFactor(clip, time);
      if (alpha <= 0.001) return;
      let source: DrawSource | null = null;
      if (raw.type === 'video' || raw.type === 'image') {
        source = env.resolve(raw, raw.type === 'video' ? sourceTimeAt(raw, time) : 0);
        if (!source) return;
      }
      const passes = clipFxPasses(project, env.fx, raw.id, time);
      if (clip.threeD) {
        const bop = blendOp(clip.blend);
        if (passes) {
          // a 3d clip with effects on it is a run of its own (like a blended one): its picture is rendered alone, the
          // effects run on it, then it is mixed onto the canvas. it does not depth-test against the 3d clips around it.
          flushRuns();
          const layer: Layer3D = { clip, source, alpha, time, resolve: env.resolve };
          const run = (c: Ctx) => {
            if (!(raw.motionBlur && paintBlurred(c, project, raw, source, time, env, false, getRig()))) draw3d(c, project, [layer], getRig(), env.channel);
          };
          if (paintWithFx(ctx, project, passes, bop, env, run)) return;
          if (raw.motionBlur && paintBlurred(ctx, project, raw, source, time, env, true, getRig())) return;
          draw3d(ctx, project, [layer], getRig(), env.channel, NO_LINES, bop ?? 'source-over');
          return;
        }
        if (raw.motionBlur) {
          // a 3d clip with a motion blur is a run of its own too: one render per copy, summed, then mixed onto the
          // canvas with its blend mode. a clip that does not move takes the normal paths below.
          if (paintBlurred(ctx, project, raw, source, time, env, true, getRig(), flushRuns)) return;
        }
        if (bop) {
          // a blended 3d clip is a run of its own: rendered alone, then mixed onto the canvas. it does not
          // depth-test against the 3d clips around it.
          flushRuns();
          draw3d(ctx, project, [{ clip, source, alpha, time, resolve: env.resolve }], getRig(), env.channel, NO_LINES, bop);
          return;
        }
        flushFlat();
        bin.push({ clip, source, alpha, time, resolve: env.resolve });
        return;
      }
      if (onGpuFlat(clip)) {
        const layer = bentLayer(project, clip, source, alpha, time, env);
        if (passes) {
          flushRuns();
          const run = (c: Ctx) => {
            if (!(raw.motionBlur && paintBlurred(c, project, raw, source, time, env, false, null, undefined, true))) paintBent(c, project, [layer], env, 'source-over', false);
          };
          if (paintWithFx(ctx, project, passes, blendOp(clip.blend), env, run)) return;
        }
        if (raw.motionBlur && paintBlurred(ctx, project, raw, source, time, env, true, null, flushRuns, true)) return;
        const bop = blendOp(clip.blend);
        if (bop) {
          // a blended bent clip is a run of its own, like a blended 3d one
          flushRuns();
          guarded(ctx, raw.id, () => paintBent(ctx, project, [layer], env, bop, true));
          return;
        }
        flush3d();
        (flatBin ??= []).push(layer);
        return;
      }
      // a keyed bend that is flat now: compile the bent program ahead of its first bent frame
      if (hasBend(raw)) warmSceneBend(env.channel);
      flushRuns();
      const pic = prepareFlat(project, clip, source, time, env.channel, raw.motionBlur ? 0 : alpha);
      if (passes) {
        const run = (c: Ctx) => {
          if (raw.motionBlur && hasBend(raw) && paintBlurred(c, project, raw, source, time, env, false, null, undefined, true)) return;
          if (!(raw.motionBlur && paintBlurred(c, project, raw, pic, time, env, false))) paintFlat(c, project, clip, pic, alpha, time, false);
        };
        if (paintWithFx(ctx, project, passes, blendOp(clip.blend), env, run)) return;
      }
      if (raw.motionBlur && hasBend(raw) && paintBlurred(ctx, project, raw, source, time, env, true, null, undefined, true)) return;
      if (raw.motionBlur && paintBlurred(ctx, project, raw, pic, time, env)) return;
      paintFlat(ctx, project, clip, pic, alpha, time);
    });
  }
  flushRuns();
  flushEffects();
  ctx.restore();
}

/**
 * draw the whole frame at `time`. the context must belong to a canvas of project.width x project.height
 * (or be pre-scaled so that those are its logical units).
 */
export function renderFrame(ctx: Ctx, project: Project, time: number, resolve: SourceResolver, opts: RenderOptions = {}): void {
  const quality = Math.min(1, Math.max(0.1, opts.quality ?? 1));
  const run = () => paintLayers(ctx, project, time, { resolve, opts, channel: channelOf(ctx), quality, depth: 0, mattes: matteTable(project), ...frameFx(project, time) }, -1);
  if (resolve.lut) withLuts(resolve.lut, run);
  else run();
}

/**
 * the scene view: the 3d world seen from a free editor camera instead of the project camera.
 * shows every active 3d clip as a plane, the output frame (the canvas rectangle at z = 0)
 * and the project camera as a wire pyramid (the floor grid is the scene overlay's). 2d clips and effects are screen space and are not drawn.
 * crop and radius apply here too; blend modes and mattes do not (all planes share one depth sorted run).
 * `lineColor` is straight rgba 0..1 for the helpers (pass a theme color).
 */
export function renderSceneView(
  ctx: Ctx,
  project: Project,
  time: number,
  resolve: SourceResolver,
  viewCamera: Camera3D,
  lineColor: [number, number, number, number] = [1, 1, 1, 0.5],
): void {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = project.background || '#000000';
  ctx.fillRect(0, 0, project.width, project.height);
  ctx.restore();

  const run = (): void => {
    const W = project.width;
    const H = project.height;
    const rig = cameraRig(viewCamera, W, H);
    const layers: Layer3D[] = [];
    for (const raw of paintListAt(project, time)) {
      if (raw.type === 'effect') continue;
      const clip = resolveVisual(raw, time, project);
      if (!clip.threeD) continue;
      const alpha = clip.transform.opacity * fadeFactor(clip, time);
      if (alpha <= 0.001) continue;
      let source: DrawSource | null = null;
      if (raw.type === 'video' || raw.type === 'image') {
        source = resolve(raw, raw.type === 'video' ? sourceTimeAt(raw, time) : 0);
        if (!source) continue;
      }
      layers.push({ clip, source, alpha, time, resolve });
    }

    const seg = (out: number[], a: readonly number[], b: readonly number[]) => out.push(a[0]!, a[1]!, a[2]!, b[0]!, b[1]!, b[2]!);
    // the output frame
    const frame: number[] = [];
    seg(frame, [0, 0, 0], [W, 0, 0]);
    seg(frame, [W, 0, 0], [W, H, 0]);
    seg(frame, [W, H, 0], [0, H, 0]);
    seg(frame, [0, H, 0], [0, 0, 0]);
    // the project camera
    const camClip = cameraClipAt(project, time);
    const camRig = cameraRig(camClip ? cameraFromClip(camClip, time, project) : DEFAULT_CAMERA, W, H);
    const far = frustumCorners(camRig, homeDistance(H));
    for (let i = 0; i < 4; i++) {
      seg(frame, camRig.eye, far[i]!);
      seg(frame, far[i]!, far[(i + 1) % 4]!);
    }
    const channel = channelOf(ctx);
    draw3d(ctx, project, layers, rig, channel, [{ points: frame, color: lineColor }], 'source-over', project.sky ? skyDrawFor(project, resolve.sky, channel, rig) : null);
  };
  if (resolve.lut) withLuts(resolve.lut, run);
  else run();
}
