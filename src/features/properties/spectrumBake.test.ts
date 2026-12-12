import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../../lib/factory';
import { evalKeys } from '../../lib/anim';
import { registerAsset, releaseAsset } from '../../media/registry';
import { useEditor } from '../../store/editorStore';
import type { AudioClip, EffectClip, Project } from '../../types';
import { clipSchedule, createAudioMixer, type TimedAudible } from '../export/audioMix';
import { bakeSpectrum, spectrumSources } from './spectrumBake';
import { MAX_KEYS_PER_PROP } from './keyTools';

vi.mock('../export/audioMix', async (orig) => ({
  ...(await orig<typeof import('../export/audioMix')>()),
  createAudioMixer: vi.fn(),
}));

const editor = () => useEditor.getState();
const fx = (): EffectClip => editor().project!.clips[0] as EffectClip;
const bake = () => bakeSpectrum('ring', 'song', new AbortController().signal);

function open(start = 3, duration = 2) {
  const p = createProject('spectrum');
  const ring: EffectClip = {
    id: 'ring', type: 'effect', name: 'ring', effect: 'spectrum-ring', trackId: p.tracks[0]!.id,
    start: 2, duration: 10, fadeIn: 0, fadeOut: 0, seed: 1, params: {}, amount: 1,
    keyframes: { amount: [{ t: 0, v: 0.5, ease: 'linear' }] },
  };
  const song: AudioClip = {
    id: 'song', type: 'audio', name: 'song', trackId: p.tracks[1]!.id, assetId: 'sound',
    start, duration, fadeIn: 0, fadeOut: 0, speed: 2, trimStart: 4, volume: 1, muted: false,
  };
  const project: Project = {
    ...p, clips: [ring, song],
    assets: [{ id: 'sound', name: 'sound', size: 10, mime: 'audio/wav', kind: 'audio', width: 0, height: 0, duration: 1800, hasAudio: true, createdAt: 0 }],
  };
  registerAsset('sound', new Blob(['sound']));
  editor().openProject(project);
  return { project, ring, song };
}

afterEach(() => { releaseAsset('sound'); vi.clearAllMocks(); });

// Stub only the browser decoder. Leave clip selection, frequency analysis and history live.
function audio(tone: (t: number) => number, error = false) {
  const dispose = vi.fn();
  vi.mocked(createAudioMixer).mockImplementation((_p, duration, _signal, warn, _offset, rate = 0) => {
    const frames = Math.ceil(duration * rate);
    const left = Float32Array.from({ length: frames }, (_, i) => tone(i / rate));
    const right = left.map((x) => -x);
    return {
      dispose, totalFrames: frames, chunks: [{ startFrame: 0, frames }], hasAudio: true, sampleRate: rate,
      renderChunk: async () => {
        if (error) warn?.('failed');
        return { duration, numberOfChannels: 2, getChannelData: (ch: number) => ch ? right : left } as AudioBuffer;
      },
    };
  });
  return dispose;
}

describe('spectrum ring bake', () => {
  it('prefers the linked sound, excluding muted and non-overlapping clips', () => {
    const { project, ring, song } = open();
    project.clips.push({ ...song, id: 'short', duration: 1 }, { ...song, id: 'far', start: 12 }, { ...song, id: 'off', muted: true });
    expect(spectrumSources(project, ring).map((s) => s.id)).toEqual(['song', 'short']);
    ring.beat = { source: 'short', every: 1, pulse: 0, lock: false };
    expect(spectrumSources(project, ring)[0]?.id).toBe('short');
  });

  it('isolates the selected source at the correct timeline offset including trim and speed', async () => {
    open(1, 4);
    audio(() => 0);
    await bake();
    const [mix, duration, , , start] = vi.mocked(createAudioMixer).mock.calls[0]!;
    expect([start, duration]).toEqual([2, 3]);
    expect(mix.clips.map((c) => c.id)).toEqual(['song']);
    expect(clipSchedule(mix.clips[0] as TimedAudible, start!, duration)).toMatchObject({ rate: 2, from: 6, span: 6 });
    for (let b = 0; b < 8; b++) expect(fx().keyframes!['p.band' + b]!.every((k) => k.v === 0)).toBe(true);
  });

  it('tracks bass then treble even with opposite stereo phase and holds zero outside the overlap', async () => {
    const { ring } = open();
    const dispose = audio((t) => Math.sin(2 * Math.PI * t * (t < 1 ? 46.875 : 12000)));
    await bake();
    const keys = fx().keyframes!;
    const band = (i: number, t: number) => evalKeys(keys['p.band' + i]!, t);
    expect(band(0, 0.9)).toBe(0);
    expect(band(0, 1.6)).toBeGreaterThan(95);
    expect(band(7, 1.6)).toBeLessThan(3);
    expect(band(0, 2.6)).toBeLessThan(3);
    expect(band(7, 2.6)).toBeGreaterThan(95);
    expect(band(7, 3)).toBe(0);
    expect(keys.amount).toEqual(ring.keyframes!.amount);
    expect(dispose).toHaveBeenCalledOnce();
    expect(editor().past).toHaveLength(1);
    await bake();
    expect(editor().past).toHaveLength(1);
    editor().undo();
    expect(fx().keyframes).toEqual(ring.keyframes);
  });

  it('limits keys per band and rebakes over the previous result in one undo step', async () => {
    open(2, 10);
    audio((t) => Math.sin(2 * Math.PI * t * 1000) * (0.5 + 0.5 * Math.cos(t * 80)));
    await bake();
    const before = fx().keyframes!;
    expect(before['p.band3']!.length).toBeLessThanOrEqual(MAX_KEYS_PER_PROP);
    expect(before['p.band3']!.length).toBeGreaterThan(100);
    audio(() => 0);
    await bake();
    expect(editor().past).toHaveLength(2);
    expect(fx().keyframes!['p.band3']!.every((k) => k.v === 0)).toBe(true);
    editor().undo();
    expect(fx().keyframes).toEqual(before);
  });

  it('disposes and leaves the project alone on failure or a concurrent edit', async () => {
    const { ring } = open();
    const dispose = audio(() => 0, true);
    expect(await bake()).toContain('could not');
    expect(dispose).toHaveBeenCalledOnce();
    audio(() => 0);
    const pending = bake();
    editor().updateClip('ring', { amount: 0.7 });
    expect(await pending).toContain('changed');
    expect(fx().keyframes).toEqual(ring.keyframes);
  });

  it('prevents long overlaps and locked tracks from starting a decode', async () => {
    const { project, ring } = open(2, 600);
    useEditor.setState({ project: { ...project, clips: [{ ...ring, duration: 600 }, project.clips[1]!] } });
    expect(await bake()).toContain('split');
    useEditor.setState({ project: { ...project, tracks: project.tracks.map((t) => ({ ...t, locked: true })) } });
    expect(await bake()).toContain('locked');
    expect(createAudioMixer).not.toHaveBeenCalled();
  });
});
