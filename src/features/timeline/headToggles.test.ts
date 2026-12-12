import { describe, expect, it } from 'vitest';
import { headToggles, inlineToggles, singleLineHead } from './headToggles';
import type { HeadState } from './headToggles';

const base: HeadState = { video: true, target: true, muted: false, solo: false, hidden: false, locked: false, syncOff: false };
const st = (p: Partial<HeadState>): HeadState => ({ ...base, ...p });

describe('head toggles', () => {
  it('full: every toggle in order', () => {
    expect(headToggles(base, false)).toEqual(['target', 'mute', 'solo', 'hide', 'lock', 'sync']);
    expect(headToggles(st({ target: false }), false)).toEqual(['mute', 'solo', 'hide', 'lock', 'sync']);
    expect(headToggles(st({ video: false }), false)).toEqual(['target', 'mute', 'solo', 'lock', 'sync']);
  });

  it('compact: three at most, lit first', () => {
    expect(headToggles(base, true)).toEqual(['target', 'mute', 'lock']);
    expect(headToggles(st({ video: false, target: false, syncOff: true }), true)).toEqual(['mute', 'lock', 'sync']);
    expect(headToggles(st({ muted: true, hidden: true, locked: true, syncOff: true }), true)).toEqual(['mute', 'hide', 'lock']);
  });

  it('uses one row at normal heights and keeps mixer controls visible if they fit', () => {
    expect(singleLineHead(56, false)).toBe(true);
    expect(singleLineHead(48, false)).toBe(true);
    expect(singleLineHead(48, true)).toBe(false);
    expect(singleLineHead(28, true)).toBe(true);
    expect(singleLineHead(72, false)).toBe(false);
  });

  it('shows the primary pair, with room for source targeting and lit controls', () => {
    expect(inlineToggles(st({ target: false }))).toEqual(['hide', 'lock']);
    expect(inlineToggles(st({ target: false, video: false }))).toEqual(['mute', 'lock']);
    expect(inlineToggles(st({ target: false, solo: true }))).toContain('solo');
    expect(inlineToggles(st({ target: false, muted: true }))).toContain('mute');
    expect(inlineToggles(base)).toContain('target');
  });

  it('room is a limit', () => {
    expect(headToggles(base, true, 1)).toEqual(['target']);
    expect(headToggles(st({ locked: true }), true, 1)).toEqual(['lock']);
    expect(headToggles(base, true, 0)).toEqual([]);
  });
});
