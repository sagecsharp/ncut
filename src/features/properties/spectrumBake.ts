import { useEditor } from '../../store/editorStore';
import type { EffectClip, Keyframe, Keyframes, Project } from '../../types';
import { createAudioMixer, getAudibleClips, type TimedAudible } from '../export/audioMix';
import { MAX_KEYS_PER_PROP, MIN_GAP } from './keyTools';

function overlap(a: EffectClip, b: TimedAudible): number {
  return Math.min(a.start + a.duration, b.start + b.duration) - Math.max(a.start, b.start);
}

/** Prefer an explicit tempo link, then a music track, then the longest overlap. No bpm required. */
export function spectrumSources(project: Project, effect: EffectClip): TimedAudible[] {
  const rank = (c: TimedAudible) => c.id === effect.beat?.source ? 2 : c.type === 'audio' ? 1 : 0;
  return getAudibleClips(project)
    .filter((c) => overlap(effect, c) >= MIN_GAP)
    .sort((a, b) => rank(b) - rank(a) || overlap(effect, b) - overlap(effect, a));
}

const RATE = 32000;
const N = 2048;
const HZ = [65, 180, 500, 1500, 3000, 6000, 10000, RATE / 2];
interface Frame { t: number; power: number[] }

/** One 64 ms Hann window and one complex FFT per sample. Each stereo channel occupies one
 * component. Adding the power of opposite bins cancels the cross terms, preserving hard
 * panning and opposite-phase music without a downmix. */
function analyzer() {
  const re = new Float64Array(N), im = new Float64Array(N);
  const rev = new Uint16Array(N), win = new Float64Array(N);
  const cos = new Float64Array(N), sin = new Float64Array(N);
  const bands = new Uint8Array(N / 2);
  for (let i = 0; i < N; i++) {
    rev[i] = (rev[i >> 1]! >> 1) + (i & 1) * (N >> 1);
    const a = -2 * Math.PI * i / N;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
    win[i] = 0.5 - 0.5 * cos[i]!;
    if (i < N / 2) bands[i] = HZ.findIndex((f) => i * RATE / N < f);
  }
  return (left: Float32Array, right: Float32Array, center: number): number[] => {
    const from = Math.max(0, Math.min(left.length - N, center - N / 2));
    for (let i = 0; i < N; i++) {
      const j = rev[i]!;
      re[j] = (left[from + i] ?? 0) * win[i]!;
      im[j] = (right[from + i] ?? 0) * win[i]!;
    }
    for (let step = 1; step < N; step *= 2) {
      const stride = N / (2 * step);
      for (let base = 0; base < N; base += 2 * step) {
        for (let j = 0; j < step; j++) {
          const a = base + j, b = a + step;
          const x = cos[j * stride]!, y = sin[j * stride]!;
          const r = re[b]! * x - im[b]! * y, i = re[b]! * y + im[b]! * x;
          re[b] = re[a]! - r;
          im[b] = im[a]! - i;
          re[a] = re[a]! + r;
          im[a] = im[a]! + i;
        }
      }
    }
    const power = HZ.map(() => 0);
    for (let i = 1; i < N / 2; i++) {
      const b = bands[i]!;
      power[b] = power[b]! + re[i]! ** 2 + im[i]! ** 2 + re[N - i]! ** 2 + im[N - i]! ** 2;
    }
    return power;
  };
}

// Refine the linear curve at its biggest remaining error. A flat line needs just its
// endpoints. For dense music keep the most prominent hits within the editor's key budget.
function simplify(keys: Keyframe[], limit: number): Keyframe[] {
  if (keys.length < 3) return keys;
  const retained = [0, keys.length - 1];
  const splits: { start: number; end: number; index: number; error: number }[] = [];
  function scan(start: number, end: number) {
    let index = -1, error = 1.5;
    const a = keys[start]!, b = keys[end]!;
    const slope = (b.v - a.v) / (b.t - a.t);
    for (let i = start + 1; i < end; i++) {
      const k = keys[i]!;
      const off = Math.abs(k.v - a.v - slope * (k.t - a.t));
      if (off > error) { index = i; error = off; }
    }
    if (index >= 0) splits.push({ start, end, index, error });
  }
  scan(0, keys.length - 1);
  while (splits.length && retained.length < limit) {
    let best = 0;
    for (let i = 1; i < splits.length; i++) if (splits[i]!.error > splits[best]!.error) best = i;
    const { start, end, index } = splits.splice(best, 1)[0]!;
    retained.push(index);
    scan(start, index);
    scan(index, end);
  }
  return retained.sort((a, b) => a - b).map((i) => keys[i]!);
}

function levels(frames: Frame[], start: number, end: number, duration: number): Keyframes {
  const out: Keyframes = {};
  const peaks = HZ.map((_, i) => frames.reduce((m, f) => Math.max(m, f.power[i]!), 0));
  // A common floor prevents spectral leakage and near-silence from becoming full-scale hits.
  const floor = Math.max(1, Math.max(...peaks) * 0.015);
  for (let i = 0; i < HZ.length; i++) {
    const reference = Math.max(floor, peaks[i]!);
    let last = 0;
    const raw: Keyframe[] = frames.map((f) => {
      const v = 100 * (f.power[i]! / reference) ** 0.32;
      last = Math.max(last * 0.62, v);
      return { t: start + f.t, v: last < 2 ? 0 : Math.round(last), ease: 'linear' };
    });
    const keys = simplify(raw, MAX_KEYS_PER_PROP - 2);
    // Key times are local to the effect. Hold silence outside the sound's interval.
    if (start >= MIN_GAP) keys.unshift({ t: 0, v: 0, ease: 'hold' });
    if (end < duration - 1e-8) keys.push({ t: end, v: 0, ease: 'linear' });
    out['p.band' + i] = keys;
  }
  return out;
}

/** Use the export decoder and schedule for this sound alone. The mixer applies the trim,
 * speed, fades, pan and volume before analysis. No decoded audio is kept in the project. */
export async function bakeSpectrum(id: string, sourceId: string, signal: AbortSignal): Promise<string> {
  const project = useEditor.getState().project;
  const clip = project?.clips.find((c) => c.id === id);
  if (!project || clip?.type !== 'effect' || clip.effect !== 'spectrum-ring') return 'select a spectrum ring first';
  if (project.tracks.find((tr) => tr.id === clip.trackId)?.locked) return 'this track is locked';
  const source = spectrumSources(project, clip).find((c) => c.id === sourceId);
  if (!source) return 'choose a sound that overlaps the ring';
  const offset = Math.max(clip.start, source.start);
  const duration = overlap(clip, source);
  if (!Number.isFinite(duration) || duration > 300) return 'split the ring into sections of five minutes or less';
  let failed = false;
  const mixer = createAudioMixer({ ...project, clips: [source] }, duration, signal, () => { failed = true; }, offset, RATE);
  const frames: Frame[] = [];
  const analyze = analyzer();
  try {
    for (let i = 0; i < mixer.chunks.length; i++) {
      const buf = await mixer.renderChunk(i);
      if (failed) return 'could not read this sound';
      const left = buf.getChannelData(0);
      const right = buf.getChannelData(Math.min(1, buf.numberOfChannels - 1));
      const base = mixer.chunks[i]!.startFrame / RATE;
      for (let j = 0; j / 30 < buf.duration; j++) {
        const t = base + j / 30;
        if (j > 0 && duration - t < MIN_GAP) break;
        if (j && j % 180 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
        signal.throwIfAborted();
        frames.push({ t, power: analyze(left, right, Math.round(j * RATE / 30)) });
      }
    }
  } finally {
    mixer.dispose();
  }
  if (!frames.length) return 'could not read this sound';
  signal.throwIfAborted();
  const editor = useEditor.getState();
  if (editor.project !== project) return 'the edit changed, bake the spectrum again';
  const start = offset - clip.start;
  const next = levels(frames, start, start + duration, clip.duration);
  editor.setClipKeyframes(id, { ...clip.keyframes, ...next });
  return Object.values(next).some((keys) => keys.some((k) => k.v > 0)) ? 'spectrum baked' : 'the sound was silent, all bands set to zero';
}
