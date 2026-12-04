import { describe, it, expect } from 'vitest';
import { boxBetween, combine, hitTest, intersects, modeFor } from '../marquee';

const box = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h });

describe('rubber-band selection', () => {
  it('makes the same rectangle whichever way the drag goes', () => {
    expect(boxBetween(10, 20, 110, 70)).toEqual({ left: 10, top: 20, right: 110, bottom: 70 });
    expect(boxBetween(110, 70, 10, 20)).toEqual({ left: 10, top: 20, right: 110, bottom: 70 });
    expect(boxBetween(110, 20, 10, 70)).toEqual({ left: 10, top: 20, right: 110, bottom: 70 });
  });

  it('counts touching as hitting, and a gap as missing', () => {
    expect(intersects(box(0, 0, 10, 10), box(10, 10, 5, 5))).toBe(true);
    expect(intersects(box(0, 0, 10, 10), box(11, 0, 5, 5))).toBe(false);
    expect(intersects(box(0, 0, 10, 10), box(2, 2, 2, 2))).toBe(true);
    expect(intersects(box(2, 2, 2, 2), box(0, 0, 10, 10))).toBe(true);
  });

  it('hits an item when the rectangle touches its icon or its name', () => {
    // A column of desktop icons: a 56px image with a name under it, every 100px.
    const items = ['a', 'b', 'c'].map((key, i) => ({ key, boxes: [box(100, i * 100, 56, 56), box(90, i * 100 + 60, 76, 16)] }));
    expect([...hitTest(boxBetween(0, 0, 120, 150), items)]).toEqual(['a', 'b']);
    // Only the name of c (y 260 to 276), not its image.
    expect([...hitTest(boxBetween(80, 265, 95, 268), items)]).toEqual(['c']);
    // Between b's name (ends at 176) and c's image (starts at 200): nothing.
    expect(hitTest(boxBetween(0, 180, 300, 195), items).size).toBe(0);
  });

  it('replaces, adds to or toggles the selection', () => {
    const hits = new Set(['b', 'c']);
    expect([...combine(['a', 'b'], hits, 'replace')]).toEqual(['b', 'c']);
    expect([...combine(['a', 'b'], hits, 'add')].sort()).toEqual(['a', 'b', 'c']);
    expect([...combine(['a', 'b'], hits, 'toggle')].sort()).toEqual(['a', 'c']);
    expect([...combine(['a'], new Set(), 'toggle')]).toEqual(['a']);
  });

  it('takes the mode from the keys held: ⌘ or Ctrl toggles, Shift adds', () => {
    expect(modeFor({ shiftKey: false, metaKey: false, ctrlKey: false })).toBe('replace');
    expect(modeFor({ shiftKey: true, metaKey: false, ctrlKey: false })).toBe('add');
    expect(modeFor({ shiftKey: false, metaKey: true, ctrlKey: false })).toBe('toggle');
    expect(modeFor({ shiftKey: true, metaKey: false, ctrlKey: true })).toBe('toggle');
  });
});
