// Firefox's boot waits for a quiet main thread and recognises Gecko aborting (frame.ts). The
// boot itself needs a browser; these cover the two pieces it decides with.
import { describe, expect, it } from 'vitest';
import { applyScale, engineAbortMessage, frameScale, quietMainThread } from '../src/firefox/frame.js';

describe('engineAbortMessage', () => {
  const ABORT = 'Aborted(Assertion failed: stackHigh must be higher then stackLow)';

  it('recognises Gecko aborting, from the message or the thrown error', () => {
    expect(engineAbortMessage({ message: `Uncaught RuntimeError: ${ABORT}` })).toBe(ABORT);
    // Emscripten rethrows the worker's ErrorEvent: the event's error is that ErrorEvent.
    expect(engineAbortMessage({ message: 'Uncaught [object ErrorEvent]', error: { message: `Uncaught RuntimeError: ${ABORT}` } })).toBe(ABORT);
  });

  it('ignores other errors in the frame', () => {
    expect(engineAbortMessage({ message: 'Uncaught TypeError: x is not a function' })).toBeNull();
    expect(engineAbortMessage({ message: undefined, error: null })).toBeNull();
  });
});

describe('quietMainThread', () => {
  it('resolves quickly when nothing is running', async () => {
    const t = Date.now();
    expect(await quietMainThread(5000)).toBe(true);
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('waits while the thread is busy, then resolves once it is quiet', async () => {
    const busyUntil = Date.now() + 800;
    const hog = setInterval(() => {
      if (Date.now() > busyUntil) return clearInterval(hog);
      const s = Date.now();
      while (Date.now() - s < 150) {
        /* busy */
      }
    }, 10);
    const t = Date.now();
    expect(await quietMainThread(5000)).toBe(true);
    expect(Date.now() - t).toBeGreaterThanOrEqual(700);
  });

  it('gives up after maxMs on a thread that stays busy', async () => {
    const hog = setInterval(() => {
      const s = Date.now();
      while (Date.now() - s < 150) {
        /* busy */
      }
    }, 10);
    try {
      expect(await quietMainThread(600)).toBe(false);
    } finally {
      clearInterval(hog);
    }
  });
});

describe('rendering at the screen resolution', () => {
  it('frameScale: the page ratio, at most 2, unless one is given', () => {
    expect(frameScale(undefined, 2)).toBe(2);
    expect(frameScale(undefined, 3)).toBe(2);
    expect(frameScale(undefined, 1.25)).toBe(1.25);
    expect(frameScale(undefined, 0)).toBe(1);
    expect(frameScale(1, 2)).toBe(1);
    expect(frameScale(3, 2)).toBe(3);
  });

  it('applyScale: the page reports its size in device pixels and stops pixelating the canvas', () => {
    const appended: { textContent?: string }[] = [];
    const canvas = { getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 500 }) };
    const doc = {
      documentElement: { clientWidth: 800, clientHeight: 500 },
      createElement: () => ({}),
      head: { append: (el: { textContent?: string }) => appended.push(el) },
      getElementById: (id: string) => (id === 'screen' ? canvas : null),
    } as unknown as Document;
    const win = { DOMRect: class { constructor(public left: number, public top: number, public width: number, public height: number) {} } } as unknown as Window;
    applyScale(win, doc, 2);
    // The release's pointer mapping (canvas pixels / box size) comes out at 1: positions stay in CSS pixels.
    expect(canvas.getBoundingClientRect()).toMatchObject({ left: 10, top: 20, width: 1600, height: 1000 });
    expect([win.innerWidth, win.innerHeight]).toEqual([1600, 1000]);
    (doc.documentElement as { clientWidth: number }).clientWidth = 640; // the frame resized
    expect(win.innerWidth).toBe(1280);
    expect(appended[0].textContent).toContain('image-rendering: auto');
    expect(appended[0].textContent).toContain('[data-libxul-glwrap], #popup-overlay { width: 100vw !important');
  });

  it('applyScale(…, 1) leaves the page alone', () => {
    const win = {} as Window;
    applyScale(win, {} as Document, 1);
    expect('innerWidth' in win).toBe(false);
  });
});
