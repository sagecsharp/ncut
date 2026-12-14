import { memo, useCallback } from 'react';
import { RotateCcw, Shuffle } from 'lucide-react';
import { EFFECT_CATEGORIES } from '../../engine/effects/types';
import { EFFECTS, effectParamValue, getEffect } from '../../engine/effects/registry';
import { GRADE_EFFECT } from '../../lib/gradeData';
import { effectBeatGrid } from '../../lib/tempo';
import { useClip, useEditor } from '../../store/editorStore';
import type { ClipPatch } from '../../store/editorStore';
import type { Clip } from '../../types';
import { isVisualClip } from '../../types';
import { tip } from '../shell/tip';
import { showGrade } from './gradeActions';
import { ParentSelect } from './AttachSection';
import { AnimField } from './AnimField';
import { overlapsInTime } from './clipEffects';
import { effectTargetOptions } from './parentOptions';
import { lockedParam } from './effectBeatLogic';
import { currentLabel } from './selectModel';
import { Row, Section, Switch } from './controls';
import { type EffectLoopKind, effectLoopKind } from '../../engine/effects/loop';
import { effectFeel } from './fieldFeel';
import { SpectrumBakeRow } from './SpectrumBakeRow';

const actions = () => useEditor.getState();

interface EffectSectionProps {
  id: string;
  name: string;
  effect: string;
  params: Record<string, number>;
  /** the one clip this effect is put on (missing / null = everything below) */
  target?: string | null;
  /** EffectClip.loop: missing = on */
  loop?: boolean;
}

/** the loop switch of an effect that moves (engine/effects/loop.ts) */
function LoopRow({ id, on, kind, locked }: { id: string; on: boolean; kind: EffectLoopKind; locked: boolean }) {
  const title = locked
    ? 'the tempo lock in pulse on the beat sets the rhythm of this effect, so it does not loop over the clip'
    : kind === 'fit'
      ? 'on: its rhythm is nudged so a whole number of cycles fits the clip, the last frame runs into the first. off: it keeps the exact rate'
      : kind === 'both'
        ? 'on: its rhythm is nudged to fit the clip and the first second mixes into the look of the end, so the last frame runs into the first. off: it just plays on'
        : 'on: the first second mixes into the look of the end, so the last frame runs into the first. off: it just plays on';
  return (
    <Row label="loop" title={title}>
      {locked ? <span className="props-hint">follows the tempo</span> : <Switch checked={on} title={title} onChange={(next) => actions().updateClip(id, { loop: next })} />}
    </Row>
  );
}

/** "applies to": everything below the effect's track, or one visual clip. a clip that is gone can be cleared. */
function AppliesTo({ id, target, own }: { id: string; target: string | null; own: boolean }) {
  const self = useClip(id);
  const picked = useClip(target ?? undefined);
  const found = !!picked && isVisualClip(picked);
  // label of the clip it is put on, from the full list (null: none or not a choice). the list itself is only built while the select is open.
  const label = useEditor((s) => (target && s.project ? currentLabel(effectTargetOptions(s.project, id), target) : null));
  const build = useCallback((clips: readonly Clip[]) => effectTargetOptions({ clips }, id), [id]);
  const set = (next: string | null) => actions().updateClip(id, { target: next });
  return (
    <>
      <ParentSelect
        label="applies to"
        title={own ? 'put this effect on one clip, or let it key the video or picture right under it' : 'put this effect on one clip, or on everything below it'}
        noneLabel={own ? 'the clip under it' : 'everything below'}
        value={target ?? ''}
        current={label}
        build={build}
        onPick={set}
      />
      {target && found ? (
        <>
          <button
            type="button"
            className="btn btn-sm props-link"
            title="select this clip"
            onClick={() => actions().select([target])}
          >
            {label || picked.name || picked.type}
          </button>
          {self && !overlapsInTime(self, picked) ? (
            <div className="props-hint">this effect and its clip are never on screen together</div>
          ) : null}
        </>
      ) : null}
      {target && !found ? (
        <div className="props-buttons">
          <span className="props-hint">missing clip, the effect does nothing</span>
          <button type="button" className="btn btn-sm" title={own ? 'go back to the clip under it' : 'go back to everything below'} onClick={() => set(null)}>
            clear
          </button>
        </div>
      ) : null}
    </>
  );
}

/** back to defaults in one undo step: animated params lose their keys, then the static values reset */
function resetEffect(id: string): void {
  const st = actions();
  const clip = st.project?.clips.find((c) => c.id === id);
  if (!clip) return;
  st.pushHistory();
  for (const prop of Object.keys(clip.keyframes ?? {})) {
    if (prop === 'amount' || prop.startsWith('p.')) st.clearKeyframes(id, clip.start, prop, { skipHistory: true });
  }
  // the grade effect keeps its wheels and curves in the grade field: null takes them and their keys off in the same step
  const grade = clip.type === 'effect' && clip.effect === GRADE_EFFECT;
  st.updateClip(id, grade ? { params: {}, amount: 1, grade: null } : { params: {}, amount: 1 }, { skipHistory: true });
}

export const EffectSection = memo(function EffectSection({ id, name, effect, params, target, loop }: EffectSectionProps) {
  const def = getEffect(effect);
  // the param the tempo drives (lock on in "pulse on the beat" and a tempo to follow)
  const locked = useEditor((s) => {
    const clip = s.project?.clips.find((c) => c.id === id);
    return s.project && clip?.type === 'effect' ? lockedParam(def, clip.beat, effectBeatGrid(s.project, clip) !== null) : null;
  });

  const loopKind = def ? effectLoopKind(def) : null;

  if (!def) {
    return (
      <Section id="effect" title="effect">
        <div className="props-hint" title="this project uses an effect this version does not have">
          unknown effect
        </div>
      </Section>
    );
  }

  const switchTo = (nextId: string) => {
    const next = getEffect(nextId);
    if (!next || next.id === effect) return;
    // away from the grade effect, its grade and the keys on it go with it
    const patch: ClipPatch = name === def.name ? { effect: next.id, name: next.name } : { effect: next.id };
    if (effect === GRADE_EFFECT) patch.grade = null;
    actions().updateClip(id, patch);
  };

  return (
    <Section id="effect" title="effect">
      <Row label="type" title="which effect this clip applies">
        <select className="select" title="effect" value={effect} onChange={(e) => switchTo(e.target.value)}>
          {EFFECT_CATEGORIES.map((cat) => {
            const list = EFFECTS.filter((x) => x.category === cat.id);
            if (list.length === 0) return null;
            return (
              <optgroup key={cat.id} label={cat.label}>
                {list.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>
      </Row>
      <div className="props-hint">{def.description}</div>
      {effect === 'spectrum-ring' ? <SpectrumBakeRow key={id} id={id} /> : null}
      {effect === GRADE_EFFECT ? (
        <>
          <div className="props-hint">the wheels and curves are in its look tab</div>
          <div className="props-buttons">
            <button type="button" className="btn btn-sm" {...tip('open grade', { does: 'shows the grade section in the look tab' })} onClick={() => showGrade([id])}>
              open grade
            </button>
          </div>
        </>
      ) : null}
      <AppliesTo id={id} target={target ?? null} own={def?.alpha === 'own'} />
      {loopKind ? <LoopRow id={id} on={loop !== false} kind={loopKind} locked={locked !== null && loopKind !== 'blend'} /> : null}
      <AnimField id={id} prop="amount" label="strength" title="overall strength of the effect (%)" feel="effectAmount" fallback={1} />
      {def.params.map((p) =>
        p.key === locked ? (
          <Row key={p.key} label={p.label} title="the tempo drives this one while the lock in pulse on the beat is on">
            <span className="props-hint">follows the tempo</span>
          </Row>
        ) : p.options ? (
          <Row key={p.key} label={p.label} title={p.label}>
            <select
              className="select"
              title={p.label}
              aria-label={p.label}
              value={String(Math.round(effectParamValue(def, params, p.key)))}
              onChange={(e) => actions().setEffectParam(id, p.key, Number(e.target.value))}
            >
              {p.options.map((o, i) => (
                <option key={o} value={i}>
                  {o}
                </option>
              ))}
            </select>
          </Row>
        ) : (
          <AnimField
            key={p.key}
            id={id}
            prop={`p.${p.key}`}
            label={p.label}
            title={p.label}
            feel={effectFeel(p)}
            fallback={p.default}
          />
        ),
      )}
      <div className="props-buttons">
        <button
          type="button"
          className="btn btn-sm"
          title="back to the default settings and full strength"
          onClick={() => resetEffect(id)}
        >
          <RotateCcw size={14} />
          reset
        </button>
        <button
          type="button"
          className="btn btn-sm"
          title="pick a new random pattern (changes the shake path, noise and other random parts)"
          onClick={() => actions().updateClip(id, { seed: Math.floor(Math.random() * 1000) })}
        >
          <Shuffle size={14} />
          reseed
        </button>
      </div>
    </Section>
  );
});
