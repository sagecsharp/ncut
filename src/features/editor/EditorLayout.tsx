import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { EditorStatus } from './EditorStatus';
import { setTipReason } from '../../components/ui/tips';
import { clamp } from '../../lib/time';
import { useUi } from '../../store/ui';
import { MediaPanel } from '../media/MediaPanel';
import { Preview } from '../preview/Preview';
import { PropertiesPanel } from '../properties/PropertiesPanel';
import { Header } from '../shell/Header';
import { reasonFor, reasonSnapshot } from '../shell/reasons';
import { loadExportDialog, loadProjectSettingsDialog, loadShortcutsDialog, preloadDialogsWhenIdle } from '../shell/lazyDialogs';
import { useShortcuts } from '../shell/useShortcuts';
import { Timeline } from '../timeline/Timeline';
import { LAYOUT_RESET_EVENT, LAYOUT_STORAGE_KEY as STORAGE_KEY } from './layoutReset';
import './editor.css';

// dialogs are chunks of their own, fetched when first opened (and early, in idle time). a key that opens one only
// sets the store's dialog name, so the first press is never lost: the dialog shows as soon as its code is there
const ExportDialog = lazy(() => loadExportDialog().then((m) => ({ default: m.ExportDialog })));
const ProjectSettingsDialog = lazy(() => loadProjectSettingsDialog().then((m) => ({ default: m.ProjectSettingsDialog })));
const ShortcutsDialog = lazy(() => loadShortcutsDialog().then((m) => ({ default: m.ShortcutsDialog })));

interface Sizes {
  left: number;
  right: number;
  bottom: number;
}

/** the five media tabs need about 280px */
export const MIN_LEFT = 280;

// Only explicitly dragged edges are fixed. Untouched panes follow the window.
function defaults(): Sizes {
  const side = Math.round(window.innerWidth * 0.21);
  return {
    left: clamp(side, MIN_LEFT, 410),
    right: clamp(side, 290, 390),
    bottom: Math.round(clamp(window.innerHeight * 0.365, 245, 480)),
  };
}

/**
 * single source of the panel limits. the state (and what is saved) holds the sizes the user asked
 * for; this is applied on top when drawing, so a window that was small for a moment does not
 * shrink the panels for good.
 */
function clampSizes(s: Partial<Sizes>): Sizes {
  const base = defaults();
  const w = window.innerWidth;
  // Keep the viewer usable even when both sidebars were expanded on a larger screen.
  const maxSide = Math.max(280, Math.min(w * 0.4, (w - 380) / 2));
  return {
    left: clamp(s.left ?? base.left, MIN_LEFT, maxSide),
    right: clamp(s.right ?? base.right, 280, maxSide),
    bottom: clamp(s.bottom ?? base.bottom, 140, Math.max(140, window.innerHeight - 280)),
  };
}

function loadSizes(): Partial<Sizes> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Sizes>;
      // Older versions wrote all three fixed defaults even when nothing had been moved.
      if (saved.left === 300 && saved.right === 300 && saved.bottom === 320) return {};
      const pick = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
      return { left: pick(saved.left), right: pick(saved.right), bottom: pick(saved.bottom) };
    }
  } catch {
    // A missing or unreadable preference leaves the editor responsive.
  }
  return {};
}

type Edge = keyof Sizes;

/**
 * the editor screen:
 *
 *   header
 *   media | preview | properties
 *   ------ timeline ------
 *
 * the three splitters are draggable and remembered in localStorage.
 */
export function EditorLayout() {
  const [sizes, setSizes] = useState<Partial<Sizes>>(loadSizes);
  // bumped when the window changes size, so the limits are applied again
  const [, setViewport] = useState(0);
  const shown = clampSizes(sizes);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const dialog = useUi((s) => s.dialog);
  const closeDialog = useUi((s) => s.closeDialog);
  const drag = useRef<{ edge: Edge; startPos: number; startSize: number } | null>(null);

  useShortcuts();
  useEffect(() => preloadDialogsWhenIdle(), []);

  // the third line of a tip: why an action would do nothing now, asked only when a tip shows
  useEffect(() => {
    setTipReason((id) => reasonFor(id, reasonSnapshot()));
    return () => setTipReason(null);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sizes));
    } catch {
      // ignore
    }
  }, [sizes]);

  useEffect(() => {
    const onResize = () => setViewport((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // settings > reset layout: the saved sizes are already cleared, go back to the defaults
  useEffect(() => {
    const onReset = () => setSizes({});
    window.addEventListener(LAYOUT_RESET_EVENT, onReset);
    return () => window.removeEventListener(LAYOUT_RESET_EVENT, onReset);
  }, []);

  const onDown = useCallback(
    (edge: Edge) => (e: ReactPointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { edge, startPos: edge === 'bottom' ? e.clientY : e.clientX, startSize: shownRef.current[edge] };
    },
    [],
  );

  const onMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const pos = d.edge === 'bottom' ? e.clientY : e.clientX;
    const delta = pos - d.startPos;
    const raw = d.edge === 'left' ? d.startSize + delta : d.startSize - delta;
    const next = clampSizes({ [d.edge]: raw })[d.edge];
    setSizes((s) => ({ ...s, [d.edge]: next }));
  }, []);

  const onUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
  }, []);

  const splitter = (edge: Edge) => (
    <div
      className={`splitter splitter-${edge === 'bottom' ? 'h' : 'v'}`}
      onPointerDown={onDown(edge)}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={() => setSizes((s) => ({ ...s, [edge]: undefined }))}
      role="separator"
      aria-orientation={edge === 'bottom' ? 'horizontal' : 'vertical'}
    />
  );

  return (
    <div className="editor">
      <Header />
      <div className="editor-top">
        <div className="editor-pane" style={{ width: shown.left }}>
          <MediaPanel />
        </div>
        {splitter('left')}
        <div className="editor-pane editor-pane-grow">
          <Preview />
        </div>
        {splitter('right')}
        <div className="editor-pane" style={{ width: shown.right }}>
          <PropertiesPanel />
        </div>
      </div>
      {splitter('bottom')}
      <div className="editor-bottom" style={{ height: shown.bottom }}>
        <Timeline />
      </div>

      <EditorStatus />
      <Suspense fallback={null}>
        {dialog === 'export' ? <ExportDialog open onClose={closeDialog} /> : null}
        {dialog === 'settings' ? <ProjectSettingsDialog open onClose={closeDialog} /> : null}
        {dialog === 'shortcuts' ? <ShortcutsDialog open onClose={closeDialog} /> : null}
      </Suspense>
    </div>
  );
}
