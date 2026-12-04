// Rubber-band selection: press on empty space and drag, and a translucent rectangle selects the
// items it touches, live, as on a Mac or Windows desktop. Shift adds to the selection, ⌘ or Ctrl
// toggles; a click on empty space clears it, Escape puts back what was selected before. Used by
// the desktop's icons and Finder's views. The hit testing below is plain functions, so it's
// unit-tested without a DOM.

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type MarqueeMode = 'replace' | 'add' | 'toggle';

/** The rectangle between two corners, whichever way the drag went. */
export function boxBetween(ax: number, ay: number, bx: number, by: number): Box {
  return { left: Math.min(ax, bx), top: Math.min(ay, by), right: Math.max(ax, bx), bottom: Math.max(ay, by) };
}

/** Touching counts, like Finder: any overlap, edges included. */
export function intersects(a: Box, b: Box): boolean {
  return a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;
}

/** The keys of the items the rectangle touches (an item is one or more boxes: its icon and its name). */
export function hitTest(rect: Box, items: { key: string; boxes: Box[] }[]): Set<string> {
  const hits = new Set<string>();
  for (const it of items) if (it.boxes.some((b) => intersects(rect, b))) hits.add(it.key);
  return hits;
}

/** The selection while dragging: the hits alone, added to what was selected, or toggled against it. */
export function combine(before: Iterable<string>, hits: Set<string>, mode: MarqueeMode): Set<string> {
  if (mode === 'replace') return new Set(hits);
  const out = new Set(before);
  for (const k of hits) {
    if (mode === 'toggle' && out.has(k)) out.delete(k);
    else out.add(k);
  }
  return out;
}

export const modeFor = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): MarqueeMode =>
  e.metaKey || e.ctrlKey ? 'toggle' : e.shiftKey ? 'add' : 'replace';

export interface MarqueeOptions {
  /** Where the rectangle is drawn and measured; it may scroll (Finder). */
  container: HTMLElement;
  /** Put the rectangle before this child (the desktop keeps it under the windows). */
  before?: Element | null;
  /** Whether a press starts a selection (empty space, not an item, window or menu). */
  canStart(e: PointerEvent): boolean;
  /** The selectable items: a key and the elements that count for hitting it. */
  items(): { key: string; els: Element[] }[];
  selection(): Iterable<string>;
  select(keys: string[]): void;
  /** A press that didn't turn into a drag, after the selection was cleared (if it was a plain click). */
  onClick?(e: PointerEvent): void;
  /** The drag ended with a selection (to move keyboard focus to it). */
  onEnd?(): void;
}

/** Minimum movement, in pixels, before a press becomes a rectangle. */
const THRESHOLD = 4;

export function installMarquee(o: MarqueeOptions): () => void {
  const { container } = o;

  const onDown = (e: PointerEvent) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || !o.canStart(e)) return;
    e.preventDefault(); // no text selection, no native drag
    const mode = modeFor(e);
    const before = [...o.selection()];
    if (mode === 'replace' && before.length) o.select([]);
    const local = (x: number, y: number) => {
      const r = container.getBoundingClientRect();
      return { x: x - r.left + container.scrollLeft, y: y - r.top + container.scrollTop };
    };
    const start = local(e.clientX, e.clientY);
    // Items don't move while dragging; measure them once, in the container's coordinates.
    const cr = container.getBoundingClientRect();
    const items = o.items().map((it) => ({
      key: it.key,
      boxes: it.els.map((el) => {
        const b = el.getBoundingClientRect();
        const dx = -cr.left + container.scrollLeft;
        const dy = -cr.top + container.scrollTop;
        return { left: b.left + dx, top: b.top + dy, right: b.right + dx, bottom: b.bottom + dy };
      }),
    }));
    let band: HTMLElement | null = null;
    let last = '';
    try {
      container.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is gone already */
    }

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const p = local(ev.clientX, ev.clientY);
      if (!band) {
        if (Math.hypot(p.x - start.x, p.y - start.y) < THRESHOLD) return;
        band = document.createElement('div');
        band.className = 'lf-marquee';
        container.insertBefore(band, o.before && o.before.parentNode === container ? o.before : null);
        document.body.classList.add('lf-marqueeing');
      }
      const rect = boxBetween(start.x, start.y, p.x, p.y);
      Object.assign(band.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.right - rect.left}px`, height: `${rect.bottom - rect.top}px` });
      const next = [...combine(before, hitTest(rect, items), mode)];
      const sig = next.sort().join('\n');
      if (sig !== last) {
        last = sig;
        o.select(next);
      }
    };
    const finish = (ev: PointerEvent | null, cancelled: boolean) => {
      if (ev && ev.pointerId !== e.pointerId) return;
      container.removeEventListener('pointermove', move);
      container.removeEventListener('pointerup', up);
      container.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      try {
        container.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
      document.body.classList.remove('lf-marqueeing');
      const dragged = !!band;
      band?.remove();
      band = null;
      if (cancelled) o.select(before);
      else if (dragged) o.onEnd?.();
      else if (ev) o.onClick?.(ev);
    };
    const up = (ev: PointerEvent) => finish(ev, false);
    const cancel = (ev: PointerEvent) => finish(ev, true);
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(null, true);
    };
    container.addEventListener('pointermove', move);
    container.addEventListener('pointerup', up);
    container.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  };

  container.addEventListener('pointerdown', onDown);
  return () => container.removeEventListener('pointerdown', onDown);
}
