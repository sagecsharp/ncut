import { memo, useEffect, useRef, useState } from 'react';
import type { AudioClip, MediaAsset, VideoClip } from '../../types';
import { clipGrid, gridLines } from '../../lib/tempo';
import { getFilmstrip, getWaveform } from '../../media/derived';
import type { WaveformData } from '../../media/derived';
import { CLIP_LABEL_H } from './layout';
import { clipNearView } from './clipWindow';
import { clipBands, filmstripHeight } from './clipStrip';
import { cssVar, getAppearanceGen, subscribeView, view } from './view';

interface Film {
  times: number[];
  frames: ImageBitmap[];
}

interface Props {
  clip: VideoClip | AudioClip;
  asset: MediaAsset;
  zoom: number;
  /** inner height of the clip box in css px */
  innerH: number;
}

/** extra css px drawn beyond the viewport on each side so small scrolls do not redraw */
const MARGIN = 480;
/** redraw ranges snap to multiples of this */
const BUCKET = 256;
/** never let the backing store exceed this many device pixels in width */
const MAX_BACKING = 8192;

function nearestIndex(times: number[], t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(times[lo - 1]! - t) <= Math.abs(times[lo]! - t)) return lo - 1;
  return lo;
}

/**
 * filmstrip + waveform of one clip, drawn on a canvas that only covers the visible part of the clip
 * (viewport plus a margin). redraws when zoom / clip / data change or when scrolling leaves the
 * drawn range. the canvas is released when the clip is far off screen.
 */
export const ClipCanvas = memo(function ClipCanvas({ clip, asset, zoom, innerH }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [film, setFilm] = useState<Film | null>(null);
  const [wave, setWave] = useState<WaveformData | null>(null);
  const api = useRef<{ invalidate(): void; check(): void } | null>(null);
  // the data (filmstrip, waveform) is only asked for once the clip has come within the window + margin of
  // the viewport. once true it stays true: a request is never cancelled
  const [near, setNear] = useState(() => clipNearView(clip.start, clip.duration, zoom, view.scrollLeft, view.width));
  const nearRef = useRef(near);
  const latest = useRef({ clip, asset, zoom, innerH, film, wave });
  latest.current = { clip, asset, zoom, innerH, film, wave };

  const wantFilm = clip.type === 'video' && asset.kind === 'video' && clipBands(clip.type, innerH).film;
  // decoded at 48 or 96 px: no request per px while a track is resized
  const filmH = filmstripHeight(innerH);
  const wantWave = asset.hasAudio;

  // how many frames to ask for: enough tiles for the clip at this zoom, quantised to avoid refetch churn
  const tileW = Math.max(8, (innerH - CLIP_LABEL_H) * (16 / 9));
  const sourceSpan = Math.max(0.05, clip.duration * clip.speed);
  const rawCount = Math.ceil(((clip.duration * zoom) / tileW) * (Math.max(asset.duration, 0.1) / sourceSpan));
  const count = Math.min(96, Math.max(8, Math.ceil(rawCount / 8) * 8));

  const mounted = useRef(false);
  useEffect(() => {
    if (!wantFilm || !near) return;
    let cancelled = false;
    // first request after mount is immediate (the strip is usually cached); later count changes debounce
    const delay = mounted.current ? 150 : 0;
    mounted.current = true;
    const timer = window.setTimeout(() => {
      getFilmstrip(asset.id, count, filmH)
        .then((res) => {
          if (!cancelled && res && res.frames.length > 0) setFilm(res);
        })
        .catch(() => undefined);
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [wantFilm, near, asset.id, count, filmH]);

  useEffect(() => {
    if (!wantWave || !near) return;
    let cancelled = false;
    getWaveform(asset.id)
      .then((res) => {
        if (!cancelled && res) setWave(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [wantWave, near, asset.id]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;
    let force = true;
    let drawn: { a: number; b: number } | null = null;
    let drawnGen = getAppearanceGen();

    const release = () => {
      if (!drawn) return;
      drawn = null;
      canvas.width = 0;
      canvas.height = 0;
    };

    const draw = () => {
      raf = 0;
      const p = latest.current;
      const clipW = p.clip.duration * p.zoom;
      const clipX = p.clip.start * p.zoom;
      const vs = view.scrollLeft - clipX;
      const ve = vs + view.width;
      if (ve < -MARGIN || vs > clipW + MARGIN || clipW <= 0) {
        release();
        return;
      }
      if (drawnGen !== getAppearanceGen()) {
        drawnGen = getAppearanceGen();
        force = true;
      }
      const needA = Math.max(0, vs);
      const needB = Math.min(clipW, ve);
      if (!force && drawn && needA >= drawn.a - 0.5 && needB <= drawn.b + 0.5) return;
      force = false;
      const a = Math.max(0, Math.floor((vs - MARGIN) / BUCKET) * BUCKET);
      const b = Math.min(clipW, Math.ceil((ve + MARGIN) / BUCKET) * BUCKET);
      if (b <= a) {
        release();
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const cssW = b - a;
      const cssH = p.innerH;
      const dpr = Math.min(window.devicePixelRatio || 1, 2, MAX_BACKING / cssW);
      const pw = Math.max(1, Math.round(cssW * dpr));
      const ph = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== pw) canvas.width = pw;
      if (canvas.height !== ph) canvas.height = ph;
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.style.transform = `translate3d(${a}px,0,0)`;
      ctx.setTransform(dpr, 0, 0, dpr, -a * dpr, 0);
      ctx.clearRect(a, 0, cssW, cssH);
      drawFilm(ctx, p, a, b, cssH);
      drawWave(ctx, p, a, b, cssH);
      drawBeats(ctx, p, a, b, cssH);
      drawn = { a, b };
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };

    const checkNear = () => {
      if (nearRef.current) return;
      const p = latest.current;
      if (!clipNearView(p.clip.start, p.clip.duration, p.zoom, view.scrollLeft, view.width)) return;
      nearRef.current = true;
      setNear(true);
    };

    api.current = {
      invalidate() {
        checkNear();
        force = true;
        schedule();
      },
      check() {
        checkNear();
        schedule();
      },
    };
    /** would draw() do anything now? the same tests as its first lines, without the rAF and without touching the canvas */
    const needsWork = (): boolean => {
      const p = latest.current;
      const clipW = p.clip.duration * p.zoom;
      const vs = view.scrollLeft - p.clip.start * p.zoom;
      const ve = vs + view.width;
      if (ve < -MARGIN || vs > clipW + MARGIN || clipW <= 0) return drawn !== null; // far away: only a release is left
      if (force || !drawn || drawnGen !== getAppearanceGen()) return true;
      return !(Math.max(0, vs) >= drawn.a - 0.5 && Math.min(clipW, ve) <= drawn.b + 0.5);
    };
    // every scroll / resize tick reaches every mounted canvas: do nothing unless there is something to draw
    const onView = () => {
      checkNear();
      if (!raf && needsWork()) schedule();
    };
    const unsub = subscribeView(onView);
    draw();
    return () => {
      unsub();
      api.current = null;
      if (raf) cancelAnimationFrame(raf);
      canvas.width = 0;
      canvas.height = 0;
    };
  }, []);

  useEffect(() => {
    api.current?.invalidate();
  }, [film, wave, zoom, innerH, clip.duration, clip.trimStart, clip.speed, clip.bpm, clip.beatOffset, asset.id]);

  // moving a clip changes only where it sits relative to the viewport, not its pixels
  useEffect(() => {
    api.current?.check();
  }, [clip.start]);

  return <canvas ref={canvasRef} className="timeline-clip-canvas" />;
});

type DrawProps = { clip: VideoClip | AudioClip; asset: MediaAsset; zoom: number; film: Film | null; wave: WaveformData | null };

function drawFilm(ctx: CanvasRenderingContext2D, p: DrawProps, a: number, b: number, h: number): void {
  const film = p.film;
  if (!film || film.frames.length === 0 || p.clip.type !== 'video') return;
  if (!clipBands(p.clip.type, h).film) return;
  const f0 = film.frames[0]!;
  // keep the whole shot visible below a solid label. very short strips use the existing crop.
  const strip = Math.max(18, h - CLIP_LABEL_H);
  const tileW = Math.max(8, strip * (f0.width / Math.max(1, f0.height)));
  const first = Math.floor(a / tileW);
  const last = Math.ceil(b / tileW);
  for (let i = first; i < last; i++) {
    const x = i * tileW;
    const t = p.clip.trimStart + ((x + tileW / 2) / p.zoom) * p.clip.speed;
    const frame = film.frames[nearestIndex(film.times, t)];
    if (!frame) continue;
    const x0 = Math.round(x);
    if (frame.width === 0 || frame.height === 0) continue;
    try {
      ctx.drawImage(frame, x0, h - strip, Math.round(x + tileW) - x0 + 1, strip);
    } catch {
      // a closed bitmap must never break the timeline
    }
  }
}

/** closest two beat ticks may be (px). below that only every 2nd, 4th ... beat is drawn */
const MIN_TICK_PX = 6;

/** the beats of a clip with a tempo: a tick on each one, a longer one every 4th (counted from the beat at the offset) */
function drawBeats(ctx: CanvasRenderingContext2D, p: DrawProps, a: number, b: number, h: number): void {
  if (!p.asset.hasAudio) return;
  // clip-local: x = 0 is the clip's start
  const grid = clipGrid({ ...p.clip, start: 0 });
  if (!grid) return;
  let every = 1;
  while (grid.step * every * p.zoom < MIN_TICK_PX && every < 4096) every *= 2;
  const lines = gridLines({ origin: grid.origin, step: grid.step * every }, a / p.zoom, b / p.zoom, 4000);
  if (lines.length === 0) return;
  const bar = Math.max(1, 4 / every);
  ctx.fillStyle = cssVar('--clip-label');
  for (const l of lines) {
    const strong = every >= 4 || ((l.index % bar) + bar) % bar === 0;
    ctx.globalAlpha = strong ? 0.9 : 0.5;
    const len = strong ? Math.min(h, 9) : Math.min(h, 5);
    ctx.fillRect(Math.round(l.time * p.zoom), h - len, 1, len);
  }
  ctx.globalAlpha = 1;
}

function drawWave(ctx: CanvasRenderingContext2D, p: DrawProps, a: number, b: number, h: number): void {
  const wave = p.wave;
  if (!wave || wave.peaks.length === 0 || !p.asset.hasAudio) return;
  const isVideo = p.clip.type === 'video';
  const { waveTop: y0, waveH: stripH } = clipBands(p.clip.type, h);
  if (stripH < 4) return;
  const mid = y0 + stripH / 2;
  const half = stripH / 2 - 1;
  if (isVideo) {
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = cssVar('--clip-audio');
    ctx.fillRect(a, y0, b - a, stripH);
  }
  ctx.globalAlpha = isVideo ? 0.78 : 0.66;
  ctx.fillStyle = cssVar('--clip-label');
  const { peaks, peaksPerSecond: pps } = wave;
  const secPerPx = p.clip.speed / p.zoom;
  const x0 = Math.floor(a);
  const x1 = Math.ceil(b);
  for (let x = x0; x < x1; x++) {
    const t0 = p.clip.trimStart + x * secPerPx;
    const i0 = Math.floor(t0 * pps);
    const i1 = Math.max(i0 + 1, Math.ceil((t0 + secPerPx) * pps));
    if (i0 >= peaks.length) break;
    let peak = 0;
    const end = Math.min(i1, peaks.length);
    for (let i = Math.max(0, i0); i < end; i++) {
      const v = peaks[i]!;
      if (v > peak) peak = v;
    }
    const amp = Math.min(1, peak) * half;
    const hh = Math.max(0.5, amp);
    ctx.fillRect(x, mid - hh, 1, hh * 2);
  }
  ctx.globalAlpha = 1;
}
