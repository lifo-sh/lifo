// Firefox's boot waits for a quiet main thread and recognises Gecko aborting (frame.ts). The
// boot itself needs a browser; these cover the two pieces it decides with.
import { describe, expect, it } from 'vitest';
import { engineAbortMessage, quietMainThread } from '../src/firefox/frame.js';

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
