import { describe, expect, it } from 'vitest';
import { NO_BEFOREUNLOAD, noBeforeUnload } from '../src/firefox/no-beforeunload.js';

/**
 * Firefox in WebAssembly traps on Back/Forward while the document has a beforeunload listener
 * (every Vite dev page has one), so pages get pagehide listeners instead. A stand-in window with
 * its own EventTarget class, so the real one stays untouched.
 */
function fakeWindow() {
  class Target extends EventTarget {}
  const win = new Target() as unknown as Window & typeof globalThis;
  (win as unknown as { EventTarget: typeof EventTarget }).EventTarget = Target;
  noBeforeUnload(win);
  return win;
}

describe('noBeforeUnload', () => {
  it('registers a beforeunload listener as a pagehide listener', () => {
    const win = fakeWindow();
    const seen: string[] = [];
    const fn = (e: Event) => seen.push(e.type);
    win.addEventListener('beforeunload', fn);
    win.dispatchEvent(new Event('beforeunload'));
    expect(seen).toEqual([]); // nothing listens for beforeunload, so Firefox never checks for it
    win.dispatchEvent(new Event('pagehide'));
    expect(seen).toEqual(['pagehide']);
    win.removeEventListener('beforeunload', fn);
    win.dispatchEvent(new Event('pagehide'));
    expect(seen).toEqual(['pagehide']);
  });

  it('maps onbeforeunload too, replacing and clearing like an event handler property', () => {
    const win = fakeWindow();
    const seen: string[] = [];
    const a = () => seen.push('a');
    const b = () => seen.push('b');
    win.onbeforeunload = a;
    expect(win.onbeforeunload).toBe(a);
    win.dispatchEvent(new Event('pagehide'));
    win.onbeforeunload = b;
    win.dispatchEvent(new Event('pagehide'));
    win.onbeforeunload = null;
    win.dispatchEvent(new Event('pagehide'));
    expect(seen).toEqual(['a', 'b']);
    expect(win.onbeforeunload).toBeNull();
  });

  it('leaves every other event alone', () => {
    const win = fakeWindow();
    const seen: string[] = [];
    const fn = (e: Event) => seen.push(e.type);
    win.addEventListener('click', fn);
    win.addEventListener('pagehide', fn, { once: true });
    win.dispatchEvent(new Event('click'));
    win.dispatchEvent(new Event('pagehide'));
    win.dispatchEvent(new Event('pagehide'));
    win.removeEventListener('click', fn);
    win.dispatchEvent(new Event('click'));
    expect(seen).toEqual(['click', 'pagehide']);
  });

  it('ships to Firefox as a chrome script that parses and carries the patch', () => {
    expect(() => new Function(`return ${NO_BEFOREUNLOAD}`)).not.toThrow();
    expect(NO_BEFOREUNLOAD).toContain('content-document-global-created');
    expect(NO_BEFOREUNLOAD).toContain('pagehide');
    // Short enough for one evalChrome call (longer scripts go through the chunked path).
    expect(NO_BEFOREUNLOAD.length).toBeLessThan(6000);
  });
});
