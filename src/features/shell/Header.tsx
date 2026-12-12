import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { ChevronDown, CircleCheck, Download, Keyboard, Redo2, Search, Settings, Undo2 } from 'lucide-react';
import { Brand } from '../../components/ui/Brand';
import { useCanRedo, useCanUndo, useEditor } from '../../store/editorStore';
import { closeProject, useSaveState } from '../../store/session';
import type { SaveStatus } from '../../store/session';
import { useUi } from '../../store/ui';
import { loadCommandPalette } from './lazyDialogs';
import { REASON_TEXT } from './reasons';
import { tip } from './tip';
import { closePalette, openPalette, usePalette } from './paletteStore';
import './shell.css';

const CommandPalette = lazy(() => loadCommandPalette().then((m) => ({ default: m.CommandPalette })));

/** the palette's code is loaded the first time it opens (idle time after the editor opened, or the first ctrl+k) */
function PaletteHost() {
  const open = usePalette((s) => s.open);
  // leaving the editor with the palette open must not leave it open for the next project
  useEffect(() => closePalette, []);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <CommandPalette />
    </Suspense>
  );
}

const SAVE_LABEL: Record<SaveStatus, string> = {
  saved: 'saved',
  saving: 'saving...',
  unsaved: 'unsaved changes',
  error: 'could not save',
};

const openExport = () => useUi.getState().openDialog('export');
const openShortcuts = () => useUi.getState().openDialog('shortcuts');
const openSettings = () => useUi.getState().openDialog('settings');
const undo = () => useEditor.getState().undo();
const redo = () => useEditor.getState().redo();
const back = () => {
  void closeProject();
};

function SaveIndicator() {
  const saveState = useSaveState((s) => s.state);
  return (
    <span
      className={`shell-saved${saveState === 'error' ? ' is-error' : ''}`}
      role="status"
      title="projects are stored in this browser and saved automatically"
    >
      {saveState === 'saved' && <CircleCheck size={13} />}
      {SAVE_LABEL[saveState]}
    </span>
  );
}

function ProjectName() {
  const name = useEditor((s) => s.project?.name ?? '');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    setEditing(false);
    const next = draft.trim();
    if (next && next !== name) useEditor.getState().updateProject({ name: next });
  };

  if (!editing) {
    return (
      <button
        className="shell-name"
        {...tip('rename project', { does: 'click and type a new name' })}
        onClick={() => {
          cancelled.current = false;
          setDraft(name);
          setEditing(true);
        }}
      >
        {name}
      </button>
    );
  }
  return (
    <input
      ref={inputRef}
      className="input shell-name-input"
      value={draft}
      maxLength={80}
      spellCheck={false}
      title="project name. enter to save, escape to cancel"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          cancelled.current = true;
          setEditing(false);
        }
      }}
    />
  );
}

export function Header() {
  const canUndo = useCanUndo();
  const canRedo = useCanRedo();
  const hasClips = useEditor((s) => (s.project?.clips.length ?? 0) > 0);

  return (
    <header className="shell-header">
      <div className="shell-header-left">
        <button className="shell-brand" onClick={back} {...tip('back to projects', { does: 'close the project, it is saved' })} aria-label="back to projects">
          <Brand />
        </button>
        <span className="shell-sep" />
        <button className="icon-btn" onClick={undo} disabled={!canUndo} {...tip('undo', { keys: 'undo', off: canUndo ? null : REASON_TEXT.noUndo })} aria-label="undo">
          <Undo2 size={17} />
        </button>
        <button className="icon-btn" onClick={redo} disabled={!canRedo} {...tip('redo', { keys: 'redo', off: canRedo ? null : REASON_TEXT.noRedo })} aria-label="redo">
          <Redo2 size={17} />
        </button>
      </div>
      <div className="shell-project">
        <ProjectName />
        <button className="icon-btn icon-btn-sm" onClick={openSettings} aria-label="project settings" {...tip('project settings')}>
          <ChevronDown size={13} />
        </button>
        <span className="shell-sep" />
        <SaveIndicator />
      </div>
      <div className="shell-header-right">
        <button className="icon-btn" onClick={openPalette} {...tip('search actions', { does: 'every action by name, also the ones without a key', keys: 'palette' })} aria-label="search actions">
          <Search size={17} />
        </button>
        <button className="icon-btn" onClick={openShortcuts} {...tip('keyboard shortcuts', { does: 'every key and mouse move, searchable', keys: 'shortcuts' })} aria-label="keyboard shortcuts">
          <Keyboard size={17} />
        </button>
        <button className="icon-btn" onClick={openSettings} {...tip('settings', { does: 'theme, layout, 3d controls, mcp, updates and this project', keys: 'settings' })} aria-label="settings">
          <Settings size={17} />
        </button>
        <span className="shell-sep" />
        <button
          className="btn btn-primary shell-export"
          onClick={openExport}
          disabled={!hasClips}
          {...tip('export', { does: 'a video, gif, picture or sound file', keys: 'export', off: hasClips ? null : REASON_TEXT.addClip })}
        >
          <Download size={16} />
          export
        </button>
      </div>
      <PaletteHost />
    </header>
  );
}
