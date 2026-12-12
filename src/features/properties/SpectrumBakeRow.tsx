import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor } from '../../store/editorStore';
import { useUi } from '../../store/ui';
import { Row } from './controls';
import { bakeSpectrum, spectrumSources } from './spectrumBake';

export function SpectrumBakeRow({ id }: { id: string }) {
  const listed = useEditor((s) => {
    const clip = s.project?.clips.find((c) => c.id === id);
    if (!s.project || clip?.type !== 'effect') return '[]';
    return JSON.stringify(spectrumSources(s.project, clip).map((c) => [c.id, (c.name || c.type) + ' · ' + c.start.toFixed(2) + 's']));
  });
  const sources = useMemo(() => JSON.parse(listed) as [string, string][], [listed]);
  const [picked, setPicked] = useState('');
  const source = sources.find(([value]) => value === picked) ?? sources[0];
  const run = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => run.current?.abort(), []);

  async function bake() {
    if (!source || run.current) return;
    const job = new AbortController();
    run.current = job;
    setBusy(true);
    try {
      const message = await bakeSpectrum(id, source[0], job.signal);
      if (!job.signal.aborted) useUi.getState().toast(message);
    } catch {
      if (!job.signal.aborted) useUi.getState().toast('could not analyze this sound', 'error');
    } finally {
      run.current = null;
      if (!job.signal.aborted) setBusy(false);
    }
  }

  if (!source) return <div className="props-hint">overlap the ring with an unmuted sound to bake its spectrum</div>;
  return (
    <>
      <Row label="sound" title="the audio or video clip to analyze">
        <select className="select" aria-label="spectrum source" disabled={busy} value={source[0]} onChange={(e) => setPicked(e.target.value)}>
          {sources.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Row>
      <div className="props-buttons">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={bake}
          title="replace the eight band curves with keyframes from this sound. bake again after changing the sound or timing.">
          {busy ? 'analyzing...' : 'bake spectrum'}
        </button>
      </div>
    </>
  );
}
