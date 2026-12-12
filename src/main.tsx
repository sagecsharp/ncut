import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@fontsource-variable/inter';
import '@fontsource/kode-mono/400.css';
import '@fontsource/kode-mono/500.css';
import '@fontsource/kode-mono/700.css';
import './styles/theme.css';
import './styles/base.css';
import './components/ui/ui.css';
import { App } from './App';
import { getClipBox } from './engine/draw';
import { EFFECTS } from './engine/effects/registry';
import { checkEffects, renderEffects } from './engine/effects/runner';
import { drawTestPattern } from './engine/effects/testPattern';
import { TRANSITIONS } from './engine/transitions/registry';
import { checkTransitions, renderTransition } from './engine/transitions/runner';
import { pictureBox } from './engine/pivot';
import { projectPoint } from './engine/scene3d/camera';
import { preloadEditor } from './features/editor/loadEditor';
import { worldClip } from './features/preview/attached';
import { mixDebug } from './features/preview/mixRoute';
import { loudnessDebug } from './features/export/loudnessDebug';
import { graphDebug, useGraph } from './features/timeline/graphState';
import { keyPanelDebug, useKeyPanel } from './features/timeline/keyPanelState';
import { projectRig } from './features/preview/overlayMath';
import { clipSpots } from './features/preview/pivotMath';
import { scopeDebug } from './features/preview/scopeTap';
import { useScopes } from './features/preview/scopesState';
import { meetSpot, pivotPlan } from './features/properties/pivotPlan';
import { attachShellOpenFile } from './features/shell/openShellFile';
import { useEditTargets } from './features/timeline/editTargets';
import { initAppearance } from './lib/appearance';
import { watchTips } from './components/ui/tips';
import { watchFocusSource } from './lib/pressKey';
import { startUpdateNotice } from './lib/updateNotice';
import { initWallpaper } from './lib/wallpaper';
import { startMcp } from './mcp/dispatch';
import { callTool, listTools } from './mcp/registry';
import { importFiles } from './media/importer';
import { useEditor } from './store/editorStore';
import { usePlayback } from './store/playback';
import * as session from './store/session';
import { useSolo } from './store/solo';
import { useSource } from './store/source';
import { useUi } from './store/ui';

// a url that names a project: start loading the editor now, before indexeddb and the first render
if (session.projectIdFromHash() !== null) preloadEditor();
initAppearance();
// the ui wallpaper: its settings now, its picture a moment later (until then the app looks as it always did)
initWallpaper();
// from the first event on: was the focused control reached with the keyboard or clicked (space plays after a click)
watchFocusSource(window);
// tips on every control that opts in with tip(). after the focus source, so a keyboard focus is known when a tip asks
watchTips(window);
// the canvas (preview + export) can only draw a web font once it is loaded, so fetch both weights up front
if (document.fonts) {
  void document.fonts.load('400 16px "Kode Mono"');
  void document.fonts.load('700 16px "Kode Mono"');
}
session.startAutosave();
// a .ncut file the desktop app was started with: imported and opened like the projects screen's "import project".
// subscribed here, once; the shell only sends a file after App calls ready() (after its first paint)
attachShellOpenFile(
  {
    importFile: session.importProjectFile,
    openProject: session.openProjectById,
    toast: (message, kind) => useUi.getState().toast(message, kind),
    log: (e) => console.error(e),
  },
  preloadEditor,
);
// the desktop app's mcp server relays its tool requests to this page (docs/MCP.md). nothing in a browser
startMcp();
// the desktop app's updater: a toast when a new version is ready. nothing in a browser
startUpdateNotice();

// handy for poking at the app from the devtools console (dev builds only)
if (import.meta.env.DEV || import.meta.env.MODE === 'bench') {
  // benchmarks and pixel comparisons (src/dev/bench.ts), never in a normal build
  void import('./dev/bench').then((m) => {
    ((window as unknown as Record<string, unknown>).__ncut as Record<string, unknown>).bench = m.bench;
  });
  (window as unknown as Record<string, unknown>).__ncut = {
    useEditor,
    usePlayback,
    useUi,
    useSource,
    session,
    importFiles,
    mcp: { listTools, callTool },
    rig: { getClipBox, pictureBox, worldClip, pivotPlan, clipSpots, meetSpot, projectRig, projectPoint },
    fx: { EFFECTS, checkEffects, renderEffects, drawTestPattern, TRANSITIONS, checkTransitions, renderTransition },
    mix: { useSolo, debug: mixDebug },
    loudness: loudnessDebug,
    scopes: { debug: scopeDebug, useScopes },
    editTargets: useEditTargets,
    keys: { useKeyPanel, debug: keyPanelDebug },
    graph: { useGraph, debug: graphDebug },
  };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
