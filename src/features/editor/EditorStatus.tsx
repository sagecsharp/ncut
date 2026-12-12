import { Monitor } from 'lucide-react';
import { InterfaceFontPicker } from '../../components/ui/AppearanceSettings';
import { FpsCounter } from '../../components/ui/FpsCounter';
import { useEditor } from '../../store/editorStore';

export function EditorStatus() {
  const width = useEditor((s) => s.project?.width);
  const height = useEditor((s) => s.project?.height);
  const fps = useEditor((s) => s.project?.fps);
  const count = useEditor((s) => s.project?.clips.length ?? 0);
  return (
    <footer className="editor-status">
      <Monitor size={13} />
      <span className="mono">{width} × {height}</span>
      <span className="mono">{fps} fps</span>
      <span>{count} {count === 1 ? 'clip' : 'clips'}</span>
      <FpsCounter />
      <InterfaceFontPicker />
    </footer>
  );
}
