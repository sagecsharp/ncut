import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Maximize, Minimize, Pause, Play, Repeat, SkipBack, SkipForward, ChevronLeft, ChevronRight, Volume1, Volume2, VolumeX } from 'lucide-react';
import { projectDuration } from '../../lib/timelineOps';
import { useEditor } from '../../store/editorStore';
import { useFloatingMenu } from '../timeline/menuBehavior';
import { REASON_TEXT } from '../shell/reasons';
import { tip } from '../shell/tip';
import { usePlayback } from '../../store/playback';
import { TransportMix } from '../media/mixer/TransportMix';
import { useScopes } from './scopesState';
import { TimeField } from './TimeField';
import './transport.css';

const SPEEDS: readonly number[] = [0.25, 0.5, 1, 1.5, 2];

const rateLabel = (n: number) => `${+n.toFixed(2)}x`;

function SpeedMenu({ x, y, onClose }: { x: number; y: number; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const speed = usePlayback((s) => s.speed);
  const pos = useFloatingMenu(ref, x, y, onClose, { focusFirst: true });
  // keyboard: focus the current choice on open (useFloatingMenu does the arrows and escape)
  useEffect(() => {
    const items = ref.current?.querySelectorAll<HTMLButtonElement>('button');
    const i = SPEEDS.indexOf(speed);
    items?.[i >= 0 ? i : 2]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={ref} className="menu preview-speed-menu" style={{ left: pos.x, top: pos.y }} role="menu">
      {SPEEDS.map((v) => (
        <button
          key={v}
          className="menu-item"
          role="menuitemradio"
          aria-checked={speed === v}
          title={`play the preview at ${rateLabel(v)}`}
          onClick={() => {
            usePlayback.getState().setSpeed(v);
            onClose();
          }}
        >
          {rateLabel(v)}
          {speed === v && <span className="menu-hint">on</span>}
        </button>
      ))}
    </div>
  );
}

interface Props {
  fullscreen: boolean;
  onToggleFullscreen(): void;
}

export const Transport = memo(function Transport({ fullscreen, onToggleFullscreen }: Props) {
  const playing = usePlayback((s) => s.playing);
  const loop = usePlayback((s) => s.loop);
  const volume = usePlayback((s) => s.volume);
  const muted = usePlayback((s) => s.muted);
  const speed = usePlayback((s) => s.speed);
  const scopesOpen = useScopes((s) => s.open);
  const toggleScopes = useScopes((s) => s.toggleOpen);
  // the live rate: only differs from the picked speed while a j / l shuttle runs
  const rate = usePlayback((s) => (s.playing ? s.rate : s.speed));
  const [speedMenu, setSpeedMenu] = useState<{ x: number; y: number } | null>(null);
  const closeSpeed = useCallback(() => setSpeedMenu(null), []);
  const fps = useEditor((s) => s.project?.fps ?? 30);
  const total = useEditor((s) => (s.project ? projectDuration(s.project) : 0));
  const hasClips = total > 0;

  const pb = usePlayback.getState;
  const shownVolume = muted ? 0 : volume;
  const VolumeIcon = shownVolume === 0 ? VolumeX : shownVolume < 0.5 ? Volume1 : Volume2;

  return (
    <div className="preview-transport program-transport">
      <div className="transport-clock">
        <TimeField fps={fps} total={total} />
        <button
          className={`btn preview-speed mono${rate !== speed ? ' is-shuttle' : ''}`}
          {...tip('preview speed', { does: 'how fast the preview plays. the export is not affected', keys: ['shuttle-back', 'pause', 'shuttle-forward'] })}
          aria-label={`preview speed ${rateLabel(rate)}`}
          aria-haspopup="menu"
          aria-expanded={speedMenu !== null}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            // the transport sits at the bottom: open upwards (the menu clamps itself into the window)
            setSpeedMenu((m) => (m ? null : { x: r.left, y: r.top - SPEEDS.length * 30 - 8 }));
          }}
        >
          {rateLabel(rate)}
        </button>
        {speedMenu && <SpeedMenu x={speedMenu.x} y={speedMenu.y} onClose={closeSpeed} />}
      </div>
      <div className="transport-playback">
        <button className="icon-btn" {...tip('jump to start', { keys: 'seek-start' })} aria-label="jump to start" onClick={() => { pb().pause(); pb().seek(0); }}>
          <SkipBack size={15} fill="currentColor" />
        </button>
        <button className="icon-btn" {...tip('previous frame', { keys: 'frame-back' })} aria-label="previous frame" onClick={() => pb().stepFrames(-1)}>
          <ChevronLeft size={18} />
        </button>
        <button
          className="icon-btn preview-play"
          {...tip(playing ? 'pause' : 'play', { keys: 'play-pause', off: hasClips ? null : REASON_TEXT.addClip })}
          aria-label={playing ? 'pause' : 'play'}
          disabled={!hasClips}
          onClick={() => pb().toggle()}
        >
          {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
        </button>
        <button className="icon-btn" {...tip('next frame', { keys: 'frame-forward' })} aria-label="next frame" onClick={() => pb().stepFrames(1)}>
          <ChevronRight size={18} />
        </button>
        <button
          className="icon-btn"
          {...tip('jump to end', { keys: 'seek-end' })}
          aria-label="jump to end"
          onClick={() => {
            const p = useEditor.getState().project;
            pb().pause();
            pb().seek(p ? projectDuration(p) : 0);
          }}
        >
          <SkipForward size={15} fill="currentColor" />
        </button>
      </div>
      <div className="transport-output">
        <button
          className={`icon-btn${loop ? ' is-active' : ''}`}
          {...tip('loop', { does: 'start again at the end. with an in or out point: only in to out', on: loop })}
          aria-label="toggle loop"
          aria-pressed={loop}
          onClick={() => pb().setLoop(!loop)}
        >
          <Repeat size={16} />
        </button>

        <button
          className={`icon-btn${scopesOpen ? ' is-active' : ''}`}
          {...tip('scopes', { does: 'waveform, parade, vectorscope and histogram of the picture, next to it. hold alt over the picture to read one pixel', keys: 'toggle-scopes', on: scopesOpen })}
          aria-label="scopes"
          aria-pressed={scopesOpen}
          onClick={toggleScopes}
        >
          <Activity size={14} />
        </button>
        <TransportMix />
        <button
          className="icon-btn"
          {...tip('mute the preview', { does: 'only the preview. the export keeps its sound', on: muted })}
          aria-label="mute the preview"
          aria-pressed={muted}
          onClick={() => {
            if (muted && pb().volume === 0) pb().setVolume(1);
            pb().setMuted(!muted);
          }}
        >
          <VolumeIcon size={16} />
        </button>
        <input
          className="range preview-volume"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={shownVolume}
          {...tip('preview volume', { does: 'only the preview. the export keeps its sound' })}
          aria-label="preview volume"
          onChange={(e) => {
            const v = Number(e.target.value);
            // never store 0: keep the last audible volume so the mute button can bring it back
            if (v > 0) {
              pb().setVolume(v);
              pb().setMuted(false);
            } else pb().setMuted(true);
          }}
        />
        <button
          className="icon-btn"
          {...tip(fullscreen ? 'exit fullscreen' : 'fullscreen')}
          aria-label="toggle fullscreen"
          onClick={onToggleFullscreen}
        >
          {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>
      </div>
    </div>
  );
});
