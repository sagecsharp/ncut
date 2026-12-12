import { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AudioLines,
  Brackets,
  Camera,
  ChevronDown,
  CopyPlus,
  Diamond,
  Ellipsis,
  Flag,
  Link2,
  ListEnd,
  Magnet,
  MousePointer2,
  Music,
  PanelLeftClose,
  PanelRightClose,
  Plus,
  Scan,
  Scissors,
  Snowflake,
  Trash2,
  UnfoldHorizontal,
  Video,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { hasSound } from '../../lib/audioCross';
import { showBpm, timelineBpm } from '../../lib/tempo';
import { formatTimecode } from '../../lib/time';
import { isTimedClip } from '../../types';
import type { TimedClip } from '../../types';
import { MAX_ZOOM, MIN_ZOOM, useEditor } from '../../store/editorStore';
import { usePlayback } from '../../store/playback';
import { useUi } from '../../store/ui';
import { MenuKeys } from '../shell/MenuKeys';
import { REASON_TEXT } from '../shell/reasons';
import { tip } from '../shell/tip';
import { freezeAtPlayhead, trimToPlayhead } from './actions';
import { toggleKeyPanel } from './keyLaneActions';
import { useKeyPanel } from './keyPanelState';
import { useFloatingMenu } from './menuBehavior';
import { toggleSoundNow } from './soundActions';
import { toggleTrimMode } from './trimActions';
import { TrackSizeButtons } from './TrackSizeButtons';

interface Props {
  /** zoom to an absolute px/second value, keeping the playhead steady in the viewport */
  onZoom(zoom: number): void;
  onFit(): void;
  onFitSelection(): void;
}

const SLIDER_STEPS = 1000;
const LOG_RANGE = Math.log(MAX_ZOOM / MIN_ZOOM);

function zoomToSlider(zoom: number): number {
  return Math.round((Math.log(Math.max(MIN_ZOOM, zoom) / MIN_ZOOM) / LOG_RANGE) * SLIDER_STEPS);
}
function sliderToZoom(v: number): number {
  return MIN_ZOOM * Math.exp((v / SLIDER_STEPS) * LOG_RANGE);
}

interface ToolMenu {
  type: 'tempo' | 'edit';
  trigger: HTMLElement;
  x: number;
  y: number;
}

/** use the inspector's own tempo controls so detection, tapping and manual edits always agree */
function TempoItems() {
  const project = useEditor((s) => s.project);
  if (!project) return null;
  const sounds = project.clips.filter((c): c is TimedClip => isTimedClip(c) && hasSound(project, c));
  const locked = new Set(project.tracks.filter((t) => t.locked).map((t) => t.id));
  return (
    <>
      <div className="menu-hint">edit clip tempo</div>
      {sounds.sort((a, b) => a.start - b.start).map((c) => {
        const bpm = timelineBpm(c);
        return (
          <button
            key={c.id}
            className="menu-item"
            role="menuitem"
            disabled={locked.has(c.trackId)}
            onClick={() => {
              useEditor.getState().select([c.id]);
              useUi.getState().showProjectPanel(false);
              useUi.getState().revealSection('tempo');
            }}
          >
            <span className="mono">{formatTimecode(c.start, project.fps)}</span>
            <span className="timeline-clip-name">{c.name}</span>
            <span className="menu-hint">{locked.has(c.trackId) ? 'locked' : bpm === null ? 'set bpm' : showBpm(bpm) + ' bpm'}</span>
          </button>
        );
      })}
    </>
  );
}

function ToolsPopup({ menu, close }: { menu: ToolMenu; close(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = useFloatingMenu(ref, menu.x, menu.y, close, { focusFirst: true, trigger: menu.trigger });
  const hasSelection = useEditor((s) => s.selection.length > 0);
  const hasClips = useEditor((s) => !!s.project?.clips.length);
  const ed = () => useEditor.getState();
  return createPortal(
    <div
      ref={ref}
      className="menu timeline-menu timeline-tools-popup"
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      onClick={(e) => { if ((e.target as Element).closest('button')) close(); }}
    >
      {menu.type === 'tempo' ? <TempoItems /> : (
        <>
          <button
            className="menu-item" role="menuitem"
            onClick={() => trimToPlayhead('start')}
            disabled={!hasClips}
            aria-label="trim start"
            {...tip('trim start', {
              does: 'the selected clips start at the playhead. nothing selected: the clips under it',
              keys: 'trim-start',
              off: hasClips ? null : REASON_TEXT.addClip,
              why: 'trim-start',
            })}
          >
            <PanelLeftClose size={16} />
            trim start
            <MenuKeys id="trim-start" />
          </button>
          <button
            className="menu-item" role="menuitem"
            onClick={() => trimToPlayhead('end')}
            disabled={!hasClips}
            aria-label="trim end"
            {...tip('trim end', {
              does: 'the selected clips end at the playhead. nothing selected: the clips under it',
              keys: 'trim-end',
              off: hasClips ? null : REASON_TEXT.addClip,
              why: 'trim-end',
            })}
          >
            <PanelRightClose size={16} />
            trim end
            <MenuKeys id="trim-end" />
          </button>
          <button
            className="menu-item" role="menuitem"
            onClick={() => ed().deleteClips(ed().selection, { ripple: true })}
            disabled={!hasSelection}
            aria-label="ripple delete"
            {...tip('ripple delete', { does: 'delete the selected clips and close the gap', keys: 'ripple-delete', off: hasSelection ? null : REASON_TEXT.selectClip })}
          >
            <ListEnd size={16} />
            ripple delete
            <MenuKeys id="ripple-delete" />
          </button>
          <button
            className="menu-item" role="menuitem"
            onClick={freezeAtPlayhead}
            disabled={!hasClips}
            aria-label="freeze frame"
            {...tip('freeze frame', {
              does: 'the frame at the playhead becomes a still',
              keys: 'freeze-frame',
              off: hasClips ? null : REASON_TEXT.addClip,
              why: 'freeze-frame',
            })}
          >
            <Snowflake size={16} />
            freeze frame
            <MenuKeys id="freeze-frame" />
          </button>
          <button
            className="menu-item" role="menuitem"
            onClick={() => ed().addCamera({ start: usePlayback.getState().time })}
            aria-label="add 3d camera"
            {...tip('add 3d camera', { does: 'a camera clip at the playhead. 3d clips are seen through it', keys: 'add-camera' })}
          >
            <Camera size={16} />
            add 3d camera
            <MenuKeys id="add-camera" />
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

export function TimelineToolbar({ onZoom, onFit, onFitSelection }: Props) {
  const selectedCount = useEditor((s) => s.selection.length);
  const hasSelection = selectedCount > 0;
  const hasClips = useEditor((s) => (s.project?.clips.length ?? 0) > 0);
  const snapping = useEditor((s) => s.snapping);
  const trimMode = useUi((s) => s.trimMode);
  const keyPanelOpen = useKeyPanel((s) => s.open);
  const zoom = useEditor((s) => s.zoom);
  const [menu, setMenu] = useState<ToolMenu | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const open = (el: HTMLElement, type: ToolMenu['type']) => {
    const box = el.getBoundingClientRect();
    setMenu(menu?.type === type ? null : { type, trigger: el, x: box.left, y: box.bottom + 4 });
  };
  // the selected sound takes priority. otherwise show a tempo already set on the timeline.
  const tempo = useEditor(({ project, selection }) => {
    if (!project) return null;
    const selected = project.clips.find((c) => c.id === selection[0]);
    if (selected && isTimedClip(selected) && hasSound(project, selected)) return timelineBpm(selected) ?? 0;
    let fallback: number | null = null;
    for (const c of project.clips) {
      if (!isTimedClip(c) || !hasSound(project, c)) continue;
      const bpm = timelineBpm(c);
      if (bpm !== null) return bpm;
      fallback = 0;
    }
    return fallback;
  });
  const ed = () => useEditor.getState();

  return (
    <div className="panel-header timeline-toolbar">
      <button
        className="icon-btn timeline-select-tool"
        onClick={() => useUi.getState().setTrimMode(false)}
        aria-label="selection tool"
        aria-pressed={!trimMode}
        {...tip('selection tool', { does: 'select and move clips, or drag their ends to trim', on: !trimMode })}
      >
        <MousePointer2 size={16} fill="currentColor" />
      </button>
      <button
        className={`icon-btn${trimMode ? ' is-active' : ''}`}
        onClick={() => toggleTrimMode()}
        aria-label="trim mode"
        aria-pressed={trimMode}
        {...tip('trim mode', {
          does: 'edges ripple trim, where two clips touch the edit moves, the middle of a clip slips (alt: slides), shift on an edge stretches',
          keys: 'trim-mode',
          on: trimMode,
        })}
      >
        <Brackets size={16} />
      </button>
      <button
        className="icon-btn"
        onClick={() => ed().splitClips(usePlayback.getState().time)}
        disabled={!hasClips}
        aria-label="split at playhead"
        {...tip('split', {
          does: 'the selected clips become two at the playhead. nothing selected: every clip under it',
          keys: 'split',
          off: hasClips ? null : REASON_TEXT.addClip,
          why: 'split',
        })}
      >
        <Scissors size={16} />
      </button>
      <button
        className="icon-btn"
        onClick={() => ed().duplicateClips(ed().selection)}
        disabled={!hasSelection}
        aria-label="duplicate"
        {...tip('duplicate', { does: 'copies of the selected clips, right after them', keys: 'duplicate', off: hasSelection ? null : REASON_TEXT.selectClip })}
      >
        <CopyPlus size={16} />
      </button>
      <button
        className="icon-btn"
        onClick={() => ed().deleteClips(ed().selection)}
        disabled={!hasSelection}
        aria-label="delete"
        {...tip('delete', { does: 'delete the selected clips. the gap stays', keys: 'delete', off: hasSelection ? null : REASON_TEXT.selectClip })}
      >
        <Trash2 size={16} />
      </button>
      <button
        className="icon-btn"
        aria-label="more clip tools"
        aria-haspopup="menu"
        aria-expanded={menu?.type === 'edit'}
        {...tip('more clip tools', { does: 'trim to the playhead, ripple delete, freeze a frame or add a camera' })}
        onClick={(e) => open(e.currentTarget, 'edit')}
      >
        <Ellipsis size={17} />
      </button>
      <span className="timeline-toolbar-sep" />
      <button
        className={`icon-btn${snapping ? ' is-active' : ''}`}
        onClick={() => ed().setSnapping(!snapping)}
        aria-label="snapping"
        aria-pressed={snapping}
        {...tip('snapping', {
          does: 'clips stick to clip edges, markers and the playhead while you drag',
          keys: 'snapping',
          on: snapping,
        })}
      >
        <Magnet size={16} />
      </button>
      <button
        className="icon-btn"
        aria-label="separate or join sound"
        disabled={!hasSelection}
        onClick={() => toggleSoundNow(ed().selection)}
        {...tip('separate or join sound', { keys: 'separate-sound', why: 'separate-sound', off: hasSelection ? null : REASON_TEXT.selectClip })}
      >
        <Link2 size={16} />
      </button>
      <button
        className="icon-btn"
        onClick={() => ed().addMarker(usePlayback.getState().time)}
        aria-label="add marker"
        {...tip('add marker', { does: 'a marker at the playhead', keys: 'marker-add' })}
      >
        <Flag size={16} />
      </button>
      <button
        className={'icon-btn' + (keyPanelOpen ? ' is-active' : '')}
        onClick={() => toggleKeyPanel()}
        aria-label="keyframe panel"
        aria-pressed={keyPanelOpen}
        {...tip('keyframe panel', {
          does: 'one row per animated value of the selected clips, under the tracks. select keyframes there to move, stretch, copy or delete them',
          keys: 'key-panel',
          on: keyPanelOpen,
        })}
      >
        <Diamond size={16} />
      </button>
      <span className="timeline-toolbar-sep" />
      <button
        className="icon-btn timeline-add-track"
        onClick={() => ed().addTrack('video')}
        aria-label="add video track"
        {...tip('add video track', { does: 'a new empty video track' })}
      >
        <Plus size={11} />
        <Video size={15} />
      </button>
      <button
        className="icon-btn timeline-add-track"
        onClick={() => ed().addTrack('audio')}
        aria-label="add audio track"
        {...tip('add audio track', { does: 'a new empty audio track' })}
      >
        <Plus size={11} />
        <Music size={15} />
      </button>
      <span className="spacer" />
      {selectedCount > 1 && <span className="timeline-selection">{selectedCount} selected</span>}
      <button
        className="icon-btn timeline-bpm"
        aria-label="clip tempo"
        disabled={tempo === null}
        aria-haspopup="menu"
        aria-expanded={menu?.type === 'tempo'}
        onClick={(e) => open(e.currentTarget, 'tempo')}
        {...tip('clip tempo', { does: 'pick a sound to detect, tap or type its tempo', off: tempo === null ? 'add a clip with sound' : null })}
      >
        <AudioLines size={16} />
        <span>{tempo ? showBpm(tempo) + ' bpm' : 'bpm'}</span>
        <ChevronDown size={13} />
      </button>
      <span className="timeline-toolbar-sep" />
      {menu && <ToolsPopup menu={menu} close={close} />}
      <button
        className="icon-btn"
        onClick={() => onZoom(zoom / 1.4)}
        disabled={zoom <= MIN_ZOOM}
        aria-label="zoom out"
        {...tip('zoom out', { keys: 'zoom-out', off: zoom <= MIN_ZOOM ? REASON_TEXT.zoomedOut : null })}
      >
        <ZoomOut size={16} />
      </button>
      <input
        className="range timeline-zoom"
        type="range"
        min={0}
        max={SLIDER_STEPS}
        step={1}
        value={zoomToSlider(zoom)}
        onChange={(e) => onZoom(sliderToZoom(Number(e.target.value)))}
        onPointerUp={(e) => e.currentTarget.blur()}
        aria-label="timeline zoom"
        {...tip('timeline zoom', { does: 'ctrl + wheel over the timeline zooms too', keys: ['zoom-out', 'zoom-in'] })}
      />
      <button
        className="icon-btn"
        onClick={() => onZoom(zoom * 1.4)}
        disabled={zoom >= MAX_ZOOM}
        aria-label="zoom in"
        {...tip('zoom in', { keys: 'zoom-in', off: zoom >= MAX_ZOOM ? REASON_TEXT.zoomedIn : null })}
      >
        <ZoomIn size={16} />
      </button>
      <span className="timeline-toolbar-sep" />
      <button
        className="icon-btn"
        onClick={onFitSelection}
        disabled={!hasSelection}
        aria-label="zoom to selection"
        {...tip('zoom to selection', { does: 'the selected clips fill the timeline', off: hasSelection ? null : REASON_TEXT.selectClip })}
      >
        <Scan size={16} />
      </button>
      <button
        className="icon-btn"
        onClick={onFit}
        aria-label="zoom to fit"
        {...tip('zoom to fit', { does: 'the whole project fits the timeline', keys: 'zoom-fit' })}
      >
        <UnfoldHorizontal size={16} />
      </button>
      <TrackSizeButtons />
    </div>
  );
}
