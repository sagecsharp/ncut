/**
 * what keeps a see-through export from being see-through, found in the project before it is made. pure.
 * a sky fills the picture and a blend over nothing is drawn as normal. (an effect on everything below keeps the outline
 * of what is under it on a see-through render, see applyEffects in engine/draw.ts, so it needs no note.) each note is one line for the dialog, the export warnings and the mcp.
 */
import type { Project } from '../../types';
import { isVisualClip } from '../../types';
import { skyUsable } from '../../engine/scene3d/sky';
import { TEXT } from './delivery';
import type { TimeRange } from './range';

export interface AlphaNote { kind: 'sky' | 'blend'; text: string; clipId?: string; at: number }

/** the notes for the stretch of the timeline an export covers, sorted by time, each text once */
export function alphaNotes(project: Project, range: TimeRange): AlphaNote[] {
  const notes: AlphaNote[] = [];
  if (skyUsable(project)) notes.push({ kind: 'sky', text: TEXT.sky, at: 0 });
  const shown = new Set<string>();
  for (const track of project.tracks) if (track.kind === 'video' && !track.hidden) shown.add(track.id);
  for (const clip of project.clips) {
    if (!shown.has(clip.trackId)) continue;
    const end = clip.start + clip.duration;
    if (!(clip.start < range.end && end > range.start)) continue;
    if (isVisualClip(clip) && clip.blend && clip.blend !== 'normal') {
      notes.push({ kind: 'blend', text: TEXT.blend(clip.name, clip.blend), clipId: clip.id, at: Math.max(clip.start, range.start) });
    }
  }
  notes.sort((x, y) => x.at - y.at);
  const seen = new Set<string>();
  return notes.filter((n) => {
    if (seen.has(n.text)) return false;
    seen.add(n.text);
    return true;
  });
}
