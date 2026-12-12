import { memo } from 'react';
import { ClipboardPaste, Copy, RotateCcw } from 'lucide-react';
import type { BlendMode, VisualClip } from '../../types';
import { useEditor } from '../../store/editorStore';
import { usePlayback } from '../../store/playback';
import { valueAt } from '../../lib/anim';
import { clamp } from '../../lib/time';
import { useUi } from '../../store/ui';
import { AnimField } from './AnimField';
import { resetWithKeys } from './animEdit';
import { SelectRow, Section } from './controls';
import { patchClip } from './edit';
import { BLEND_LABELS } from './look';
import { copyLook, pasteLook, useLookClipboard } from './lookClipboard';

const EDGES = [
  { edge: 'left', label: 'crop left', title: 'crop the left edge (%)' },
  { edge: 'top', label: 'crop top', title: 'crop the top edge (%)' },
  { edge: 'right', label: 'crop right', title: 'crop the right edge (%)' },
  { edge: 'bottom', label: 'crop bottom', title: 'crop the bottom edge (%)' },
] as const;
const CROP_FEEL = { left: 'cropLeft', top: 'cropTop', right: 'cropRight', bottom: 'cropBottom' } as const;
const CROP_PROPS = EDGES.map((e) => 'crop.' + e.edge);

/** the crop has something to reset: an edge is cut, or an edge is animated */
function cropActive(clip: VisualClip): boolean {
  return !!clip.crop || CROP_PROPS.some((p) => !!clip.keyframes?.[p]?.length);
}

/** copy look / paste look buttons. `ids` = the clips the paste goes to. */
export function LookButtons({ source, ids }: { source: VisualClip; ids: string[] }) {
  const look = useLookClipboard();
  return (
    <div className="props-buttons">
      <button
        type="button"
        className="btn btn-sm"
        title="copy blend, crop, corners, opacity, motion, color, green screen, mask, transition and text style"
        onClick={() => {
          copyLook(source);
          useUi.getState().toast('look copied');
        }}
      >
        <Copy size={14} />
        copy look
      </button>
      <button
        type="button"
        className="btn btn-sm"
        title={look ? 'paste the copied look on the selected clips' : 'copy a look first'}
        disabled={!look}
        onClick={() => {
          const n = pasteLook(ids);
          useUi.getState().toast(n > 0 ? `look pasted on ${n} clip${n === 1 ? '' : 's'}` : 'select a video, image, text or shape clip first');
        }}
      >
        <ClipboardPaste size={14} />
        paste look
      </button>
    </div>
  );
}

function BlendRow({ clip }: { clip: VisualClip }) {
  return (
    <SelectRow
      label="blend mode"
      title="how the picture mixes with what is under it"
      value={clip.blend ?? 'normal'}
      options={BLEND_LABELS}
      onChange={(v) => patchClip(clip.id, { blend: v === 'normal' ? null : v as BlendMode })}
    />
  );
}

export function CompositingSection({ clip }: { clip: VisualClip }) {
  const reset = () => {
    const st = useEditor.getState();
    const t = clamp(usePlayback.getState().time, clip.start, clip.start + clip.duration);
    const changeOpacity = valueAt(clip, 'opacity', t) !== 1;
    const changeBlend = !!clip.blend && clip.blend !== 'normal';
    if (!changeOpacity && !changeBlend) return;
    st.pushHistory();
    if (changeOpacity) st.setClipValue(clip.id, 'opacity', t, 1, { skipHistory: true });
    if (changeBlend) st.updateClip(clip.id, { blend: 'normal' }, { skipHistory: true });
  };
  return (
    <Section id="compositing" title="compositing" onReset={reset}>
      <AnimField id={clip.id} prop="opacity" label="opacity" title="opacity (%)" feel="opacity" slider={[0, 100]} />
      <BlendRow clip={clip} />
    </Section>
  );
}

function CropFields({ id }: { id: string }) {
  return (
    <>
      {EDGES.map(({ edge, label, title }) => (
        <AnimField key={edge} id={id} prop={'crop.' + edge} label={label} title={title} feel={CROP_FEEL[edge]} />
      ))}
    </>
  );
}

export function CropSection({ clip }: { clip: VisualClip }) {
  return (
    <Section id="crop" title="crop" defaultOpen={false}
      onReset={() => { if (cropActive(clip)) resetWithKeys(clip.id, CROP_PROPS, { crop: null }); }}>
      <CropFields id={clip.id} />
    </Section>
  );
}

export const LookSection = memo(function LookSection({ clip }: { clip: VisualClip }) {
  const id = clip.id;
  const isText = clip.type === 'text';

  return (
    <Section id="look" title="look">
      <BlendRow clip={clip} />
      {!isText ? (
        <AnimField
          id={id}
          prop="radius"
          label="corners"
          title="round the corners (0 square, 100 fully round)"
          feel="corners"
        />
      ) : null}
      {!isText ? (
        <>
          <CropFields id={id} />
          <div className="props-buttons">
            <button type="button" className="btn btn-sm" title="remove the crop" disabled={!cropActive(clip)} onClick={() => resetWithKeys(id, CROP_PROPS, { crop: null })}>
              <RotateCcw size={14} />
              reset crop
            </button>
          </div>
        </>
      ) : null}
      <LookButtons source={clip} ids={[id]} />
    </Section>
  );
});
