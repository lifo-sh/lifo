// Firefox in WebAssembly crashes (a wasm `unreachable` trap, after which the engine is dead) when
// it goes back or forward in history while the current document has a beforeunload listener:
// Back, Forward, history.back(), any session-history traversal. Navigating away by a link or a
// typed URL is fine. Vite's client adds such a listener to every dev page, so Back froze Firefox on
// any Vite app (Lifo News, a create-vite app), and plenty of sites add one too.
//
// The workaround keeps pages from registering beforeunload listeners at all: before a content
// window's scripts run, addEventListener/removeEventListener("beforeunload") and onbeforeunload are
// mapped to pagehide, which fires at the same moment for a page that is going away. What is lost is
// the "leave this page?" prompt, which this build can't show anyway. A `<body onbeforeunload>`
// attribute is not covered.

/**
 * Patches one content window. Runs inside the window (serialized with toString), so it must stay
 * self-contained.
 */
export function noBeforeUnload(win: Window & typeof globalThis): void {
  const proto = win.EventTarget.prototype;
  const add = proto.addEventListener;
  const remove = proto.removeEventListener;
  const swap = (type: string) => (type === 'beforeunload' ? 'pagehide' : type);
  proto.addEventListener = function addEventListener(this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
    return add.call(this, swap(type), listener, options);
  };
  proto.removeEventListener = function removeEventListener(this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
    return remove.call(this, swap(type), listener, options);
  };
  let handler: EventListener | null = null;
  Object.defineProperty(win, 'onbeforeunload', {
    configurable: true,
    enumerable: true,
    get: () => handler,
    set(fn: unknown) {
      if (handler) remove.call(win, 'pagehide', handler);
      handler = typeof fn === 'function' ? (fn as EventListener) : null;
      if (handler) add.call(win, 'pagehide', handler);
    },
  });
}

/**
 * Chrome-side: patch every content window as its global is created, before any of its scripts
 * run. Idempotent per engine.
 */
export const NO_BEFOREUNLOAD = `(() => {
  if (window.__lifoNoBeforeUnload) return "ok";
  window.__lifoNoBeforeUnload = true;
  const patch = ${JSON.stringify(`(${noBeforeUnload.toString()})(window)`)};
  Services.obs.addObserver((win) => {
    try {
      const principal = win.document && win.document.nodePrincipal;
      if (!principal || principal.isSystemPrincipal) return;
      Cu.evalInSandbox(patch, Cu.Sandbox(win, { sandboxPrototype: win, wantXrays: false, sameZoneAs: win }));
    } catch (e) {
      Cu.reportError(e);
    }
  }, "content-document-global-created");
  return "ok";
})()`;
