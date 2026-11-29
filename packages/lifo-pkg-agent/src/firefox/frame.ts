// Boots Firefox (Gecko compiled to WebAssembly, github.com/HeyPuter/firefox-wasm) in a same-origin
// iframe and exposes a small RPC over its window.geckoEvalChrome hook, which runs JS in Firefox's
// privileged chrome context. Ported from the browser-in-browser experiment.
//
// Requirements (see docs/build/agents.md):
//   - the release staged at `firefoxUrl` (default /firefox/) on this page's origin, patched to take
//     its relay from ?wisp= (website: `pnpm fetch:firefox`);
//   - cross-origin isolation (Gecko's threads need SharedArrayBuffer): this page and /firefox/ are
//     served with COOP + COEP, or Document-Isolation-Policy inside an iframe (Chrome);
//   - a WISP relay: Gecko brings its own TCP/TLS stack and tunnels raw TCP over one WebSocket.
//
// Given a `box`, Firefox's WISP connection is answered in this page instead (local-network.ts):
// localhost and names /etc/hosts maps to loopback reach the box's servers, the rest goes to the relay.
import { installHelpers } from './page-helpers.js';
import { NO_BEFOREUNLOAD } from './no-beforeunload.js';
import type { BoxSource, RelaySocket } from './local-network.js';

type GeckoWindow = Window & { geckoEvalChrome?: (js: string) => Promise<string> };

export interface PageInfo {
  url: string;
  title: string;
  loading: boolean;
  ready: string;
  /** Set on Firefox's error page ("Problem loading page"): its code, e.g. connectionFailure. */
  error?: string;
  scrollY: number;
  viewport: number;
  height: number;
}

export type FirefoxStatus = 'booting' | 'ready' | 'error';

export interface FirefoxFrameOptions {
  /** Where the patched release is served, same origin. Default '/firefox/'. */
  firefoxUrl?: string;
  /**
   * The relay to use, asked before every boot (tokens are short-lived). Return null when there is
   * none (e.g. not logged in); the boot then fails with `noRelayMessage`.
   */
  wispUrl: () => string | null | Promise<string | null>;
  noRelayMessage?: string;
  /**
   * The box whose servers Firefox reaches on localhost, 127.0.0.0/8, ::1, 0.0.0.0 and names the
   * box's /etc/hosts maps to loopback (a port nothing listens on is refused). A Kernel, a Sandbox,
   * or a getter for one when the box boots later; read on every connection. Other names go to the
   * relay (to the address /etc/hosts gives, if it gives one), which is then opened per need and
   * reopened with a fresh `wispUrl` after it drops. Without it, every connection goes to the relay.
   */
  box?: BoxSource;
  onStatus?: (text: string, state: FirefoxStatus) => void;
  /**
   * Device pixels per CSS pixel Firefox renders at. Default: this page's devicePixelRatio, at most
   * 2 (Gecko paints in software here, and the work grows with the pixel count). 1 renders at CSS
   * resolution, as the release does on its own.
   */
  scale?: number;
}

/** True when this page can run Firefox (SharedArrayBuffer, i.e. cross-origin isolated). */
export function canRunFirefox(): boolean {
  return typeof window !== 'undefined' && (window as Window & { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
}

export class FirefoxFrame {
  ready: Promise<void>;
  /** Why the last boot failed, if it did. */
  error: string | null = null;
  private readonly firefoxUrl: string;
  private readonly onStatus: (text: string, state: FirefoxStatus) => void;
  private relayRetries = 0;
  private win: GeckoWindow | null = null;
  private installed = false;
  /** True once Firefox has booted and the page helpers are installed. */
  isReady = false;
  /** Set when the WISP relay socket dropped (e.g. the server restarted). Gecko never reconnects. */
  relayLost = false;
  private generation = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly frame: HTMLIFrameElement,
    private readonly opts: FirefoxFrameOptions,
  ) {
    this.firefoxUrl = (opts.firefoxUrl ?? '/firefox/').replace(/\/?$/, '/');
    this.onStatus = opts.onStatus ?? (() => {});
    this.ready = this.start();
  }

  /** Reboots Firefox from scratch (fresh engine, fresh relay connection). */
  restart(): Promise<void> {
    this.ready = this.start();
    return this.ready;
  }

  private start(): Promise<void> {
    const p = this.boot().catch((e: Error) => {
      this.error = e.message;
      this.onStatus(e.message, 'error');
      throw e;
    });
    p.catch(() => {}); // callers that never await `ready` shouldn't see an unhandled rejection
    return p;
  }

  private async boot() {
    const gen = ++this.generation;
    this.isReady = false;
    this.installed = false;
    this.relayLost = false;
    this.error = null;
    this.win = null;
    this.queue = Promise.resolve();
    if (!canRunFirefox()) throw new Error('this page is not cross-origin isolated, so Firefox (which needs SharedArrayBuffer) cannot run here');
    const wisp = await this.opts.wispUrl();
    if (!wisp) throw new Error(this.opts.noRelayMessage ?? 'no network relay for Firefox');
    const local = this.opts.box ? await import('./local-network.js') : null;
    const scale = frameScale(this.opts.scale);
    // This build of Gecko aborts while starting its threads when this page's main thread is busy
    // then (a build or a dev server running in the box): a new thread reads its stack size before
    // it is set ("stackHigh must be higher then stackLow"). So the engine starts once the page is
    // quiet, and when it aborts anyway it starts again in a fresh frame.
    for (let attempt = 1; ; attempt++) {
      try {
        this.win = await this.startEngine(gen, attempt, wisp, local, scale);
        break;
      } catch (e) {
        if (!(e instanceof EngineAborted) || attempt >= ENGINE_STARTS || gen !== this.generation) throw e;
        this.onStatus('Firefox stopped while starting; starting it again…', 'booting');
      }
    }
    await this.install();
    await this.evalChrome(PRIVACY_PREFS);
    // Pages keep their CSS layout at the device-pixel size the frame reports (applyScale).
    if (scale !== 1) await this.evalChrome(`Services.prefs.setStringPref("layout.css.devPixelsPerPx", "${scale}"); "ok"`);
    // Back or Forward on a page with a beforeunload listener (every Vite dev page) crashes this
    // build; pages get pagehide listeners instead (no-beforeunload.ts).
    await this.evalChrome(NO_BEFOREUNLOAD);
    // Firefox refuses 0.0.0.0 so web pages can't reach services on your machine through it. Here
    // 0.0.0.0, like localhost, is the box, which pages reach through localhost anyway, and it is the
    // address dev servers print (http://0.0.0.0:8000), so let it through when there is a box.
    if (local) await this.evalChrome('Services.prefs.setBoolPref("network.socket.ip_addr_any.disabled", false); "ok"');
    this.isReady = true;
    this.relayRetries = 0;
    if (!this.relayLost) this.onStatus('ready', 'ready');
  }

  /**
   * Loads the release into the frame, starts the engine once this page's main thread is quiet, and
   * resolves with its window when the chrome is up. Rejects with EngineAborted when Gecko aborts
   * on the way.
   */
  private async startEngine(gen: number, attempt: number, wisp: string, local: typeof import('./local-network.js') | null, scale: number): Promise<GeckoWindow> {
    this.onStatus('loading Firefox…', 'booting');
    const loaded = new Promise<void>((resolve) => this.frame.addEventListener('load', () => resolve(), { once: true }));
    const relayParam = local ? LOCAL_WISP_URL : wisp;
    this.frame.src = `${this.firefoxUrl}index.html?home=about:blank&boot=${gen}.${attempt}&wisp=${encodeURIComponent(relayParam)}`;
    await loaded;
    const win = this.frame.contentWindow as GeckoWindow;
    const doc = this.frame.contentDocument!;
    applyScale(win, doc, scale);
    let abort: (e: EngineAborted) => void = () => {};
    const aborted = new Promise<never>((_, reject) => (abort = reject));
    aborted.catch(() => {}); // only awaited through the races below
    win.addEventListener('error', (e) => {
      const message = engineAbortMessage(e);
      if (message) abort(new EngineAborted(message));
    });
    if (local) this.routeNetwork(win, local, wisp);
    else this.watchRelay(win, gen);

    // Press the demo's Start button, then mirror its progress until the engine exposes its hook.
    // The button stays disabled until the demo has fetched Firefox's front-end assets.
    const start = await poll(() => {
      const btn = doc.getElementById('start-btn') as HTMLButtonElement | null;
      const pct = doc.querySelector('[aria-valuenow]')?.getAttribute('aria-valuenow');
      if (pct) this.onStatus(`downloading Firefox… ${pct}%`, 'booting');
      return btn && !btn.disabled ? btn : null;
    }, 300_000, 200);
    this.onStatus('starting Firefox…', 'booting');
    await preparePrivateProfile();
    await quietMainThread();
    start.click();
    await Promise.race([poll(() => (typeof win.geckoEvalChrome === 'function' ? true : null), 300_000, 250), aborted]);
    // The chrome window keeps finishing its startup for a moment after the hook appears.
    await Promise.race([poll(async () => ((await win.geckoEvalChrome!('typeof gBrowser')) === 'object' ? true : null), 60_000, 250), aborted]);
    return win;
  }

  /**
   * Gecko opens its WISP relay WebSocket on the iframe's main thread and never reconnects it. Wrap the
   * iframe's WebSocket constructor to notice when that socket drops, then reboot Firefox as soon as
   * the server answers again, so a server restart doesn't leave a browser that can't load anything.
   */
  private watchRelay(win: Window, gen: number) {
    const Native = (win as Window & typeof globalThis).WebSocket;
    const onLost = () => this.onRelayLost(gen);
    (win as Window & typeof globalThis).WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (String(url).includes('/wisp')) this.addEventListener('close', onLost);
      }
    };
  }

  /**
   * With a box: Gecko's `new WebSocket(LOCAL_WISP_URL)` gets a RouterSocket, whose router sends
   * loopback streams to the box and the rest to the relay. The relay is the iframe's own WebSocket
   * (so it closes with the iframe), opened on the first outside stream with the URL from boot while
   * it is fresh and a new one from `wispUrl` otherwise, including after the relay drops. No reboot
   * is needed when it does: the next outside connection simply opens a new relay connection.
   */
  private routeNetwork(win: Window, local: typeof import('./local-network.js'), bootUrl: string) {
    const w = win as Window & typeof globalThis;
    const Native = w.WebSocket;
    let first: string | null = bootUrl;
    const fetchedAt = Date.now();
    const opts = {
      box: () => local.resolveBox(this.opts.box),
      openRelay: async () => {
        const url = first && Date.now() - fetchedAt < 60_000 ? first : await this.opts.wispUrl();
        first = null;
        return url ? (new Native(url) as unknown as RelaySocket) : null;
      },
    };
    w.WebSocket = new Proxy(Native, {
      construct(target, args, newTarget) {
        if (String(args[0]) !== LOCAL_WISP_URL) return Reflect.construct(target, args, newTarget);
        const socket = new local.RouterSocket(LOCAL_WISP_URL, opts);
        // A restart or unmount unloads the iframe: end its box streams and relay connection.
        win.addEventListener('pagehide', () => socket.close(), { once: true });
        return socket;
      },
    });
  }

  private async onRelayLost(gen: number) {
    if (gen !== this.generation || this.relayLost) return; // a socket from an old boot closing
    this.relayLost = true;
    if (this.relayRetries >= 5) {
      this.onStatus('network relay disconnected; `browser restart` tries again', 'error');
      return;
    }
    const wait = 2000 * 2 ** this.relayRetries++;
    this.onStatus(`network relay disconnected, reconnecting in ${Math.round(wait / 1000)} s…`, 'error');
    await sleep(wait);
    if (gen !== this.generation) return;
    await this.restart().catch(() => {});
  }

  private async install() {
    const res = await this.evalChrome(`(${installHelpers.toString()})()`);
    if (res !== 'installed') throw new Error(`could not install page helpers: ${res || 'no result'}`);
    this.installed = true;
  }


  /**
   * evalChrome with two fixes: calls are serialized, and long scripts are sent in chunks. The engine
   * passes the script through a fixed-size command buffer (somewhere between 8 and 16 KB) and
   * silently returns "" for anything longer, so big scripts are accumulated in a chrome-side buffer
   * first and evaluated from there.
   */
  evalChrome(js: string): Promise<string> {
    const run = async () => {
      const ev = this.win!.geckoEvalChrome!;
      if (js.length <= 6000) return ev(js);
      await ev('window.__bu_buf = ""; "ok"');
      for (let i = 0; i < js.length; i += 2500) {
        await ev(`window.__bu_buf += ${JSON.stringify(js.slice(i, i + 2500))}; "ok"`);
      }
      // browser.xhtml's CSP blocks eval()/Function(), so evaluate in a system-principal sandbox whose
      // prototype is the chrome window (same globals: gBrowser, Services, …; not bound by the CSP).
      return ev(
        '(() => { const s = window.__bu_buf; delete window.__bu_buf;' +
          ' const sb = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: window, wantXrays: false });' +
          ' return String(Cu.evalInSandbox(s, sb)); })()',
      );
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Calls a helper from page-helpers.ts inside Firefox. Throws with the helper's error message. */
  async call<T = unknown>(name: string, ...args: unknown[]): Promise<T> {
    await this.ready;
    if (this.relayLost && (name === 'goto' || name === 'reload')) {
      throw new Error('the network relay is disconnected; Firefox restarts by itself once the server is back (or run `browser restart`)');
    }
    const js = `window.__bu ? window.__bu.call(${JSON.stringify(name)}, ${JSON.stringify(args)}) : "__missing__"`;
    let raw = await this.evalChrome(js);
    if (raw === '__missing__' || !this.installed) {
      await this.install();
      raw = await this.evalChrome(js);
    }
    if (!raw) throw new Error(`${name}: no response from Firefox`);
    const res = JSON.parse(raw) as { ok: boolean; v?: T; e?: string };
    if (!res.ok) throw new Error(res.e);
    return res.v as T;
  }

  info() {
    return this.call<PageInfo>('info');
  }

  /**
   * Waits for a navigation started by the last action to finish. If nothing starts loading within
   * `settleMs`, the action did not navigate and this returns right away.
   */
  async waitForLoad(before: PageInfo | null, timeoutMs = 30_000, settleMs = 800): Promise<PageInfo> {
    const startedAt = Date.now();
    let sawLoad = false;
    for (;;) {
      const now = await this.info();
      if (now.loading || now.ready === 'loading') sawLoad = true;
      const changed = !before || now.url !== before.url;
      // An error page never reaches readyState "complete" in this build; it is as loaded as it gets.
      const settled = !now.loading && (now.ready === 'complete' || !!now.error);
      if (settled && (sawLoad || changed) && Date.now() - startedAt > 150) return now;
      if (settled && !sawLoad && Date.now() - startedAt > settleMs) return now;
      if (Date.now() - startedAt > timeoutMs) return now;
      await sleep(200);
    }
  }
}

// Firefox's profile lives in this origin's OPFS under "profile/" (the demo's `profile` option) and is
// shared by every tab. Delete the saved session before each boot, otherwise Firefox reopens whatever
// the last session had open (e.g. developer.puter.com from the demo's old start page).
async function preparePrivateProfile() {
  try {
    const profile = await (await navigator.storage.getDirectory()).getDirectoryHandle('profile', { create: true });
    for (const name of ['sessionstore.jsonlz4', 'sessionstore-backups', 'user.js']) {
      await profile.removeEntry(name, { recursive: true }).catch(() => undefined);
    }
  } catch (e) {
    console.warn('[firefox] could not prepare the profile:', e);
  }
}

// This build ignores profile/user.js, so privacy prefs are set at runtime once the chrome is up: no
// session restore, a blank start page, no network geolocation/region lookups, no telemetry.
const PRIVACY_PREFS = `(() => {
  const p = Services.prefs;
  p.setIntPref("browser.startup.page", 0);
  p.setStringPref("browser.startup.homepage", "about:blank");
  p.setBoolPref("browser.sessionstore.resume_from_crash", false);
  p.setBoolPref("browser.newtabpage.enabled", false);
  p.setStringPref("geo.provider.network.url", "");
  p.setStringPref("browser.region.network.url", "");
  p.setBoolPref("browser.region.update.enabled", false);
  p.setBoolPref("datareporting.healthreport.uploadEnabled", false);
  p.setBoolPref("toolkit.telemetry.enabled", false);
  return "ok";
})()`;

/** The relay URL Firefox is given when the page answers its WISP connection itself. */
const LOCAL_WISP_URL = 'wss://local-network.lifo.invalid/wisp/';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Device pixels per CSS pixel to render at: `scale`, else the page's devicePixelRatio, at most 2. */
export function frameScale(scale?: number, devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio : 1): number {
  const s = scale ?? Math.min(2, devicePixelRatio || 1);
  return Number.isFinite(s) && s > 0 ? Math.round(s * 100) / 100 : 1;
}

/**
 * Render at the screen's resolution. The release sizes Gecko to its page's innerWidth and
 * innerHeight, in CSS pixels, and stretches that canvas over the page with image-rendering:
 * pixelated, which is blocky on a HiDPI screen. Its page reports the size in device pixels
 * instead, so the canvas gets one pixel per screen pixel (its input already maps clicks by the
 * canvas's size over its box), and boot() tells Gecko the ratio so pages keep their layout.
 */
export function applyScale(win: Window, doc: Document, scale: number): void {
  if (scale === 1) return;
  const root = doc.documentElement;
  const sizes: [string, () => number][] = [['innerWidth', () => root.clientWidth], ['innerHeight', () => root.clientHeight]];
  for (const [prop, cssSize] of sizes) {
    Object.defineProperty(win, prop, { configurable: true, get: () => Math.round(cssSize() * scale) });
  }
  const style = doc.createElement('style');
  // The release also sets the canvas's CSS size (and in GPU mode its wrapper's and the popup
  // overlay's) to its pixel size; keep them filling the page.
  style.textContent =
    '#screen, [data-libxul-glwrap], #popup-overlay { width: 100vw !important; height: 100vh !important; }' +
    ' #screen { image-rendering: auto !important; }';
  doc.head.append(style);
  // Gecko takes pointer positions in CSS pixels, while the release maps them to canvas pixels (its
  // box size over its pixel size, which was 1 before). The canvas reports its box at pixel size to
  // that mapping, so clicks, hovers and the wheel land where they're aimed.
  const canvas = doc.getElementById('screen');
  if (canvas) {
    const box = canvas.getBoundingClientRect.bind(canvas);
    canvas.getBoundingClientRect = () => {
      const r = box();
      return new (win as Window & typeof globalThis).DOMRect(r.left, r.top, r.width * scale, r.height * scale);
    };
  }
}

/** How many times one boot starts the engine before it gives up on aborts. */
const ENGINE_STARTS = 3;

/** Gecko aborted while starting (see boot()). */
export class EngineAborted extends Error {}

/** The abort message when an error event in Firefox's frame is Gecko aborting, else null. */
export function engineAbortMessage(e: { message?: unknown; error?: unknown }): string | null {
  const inner = e.error as { message?: unknown } | null | undefined;
  for (const m of [e.message, inner?.message]) {
    if (typeof m === 'string' && /Aborted\(/.test(m)) return m.replace(/^Uncaught (RuntimeError: )?/, '');
  }
  return null;
}

/**
 * Resolves once this page's main thread has kept up with short timers `calmNeeded` times in a row
 * (true), or after `maxMs` either way (false). Gecko starts its threads from this thread.
 */
export async function quietMainThread(maxMs = 15_000, calmNeeded = 5): Promise<boolean> {
  const end = Date.now() + maxMs;
  let calm = 0;
  while (calm < calmNeeded) {
    if (Date.now() > end) return false;
    const t = performance.now();
    await sleep(50);
    calm = performance.now() - t < 90 ? calm + 1 : 0;
  }
  return true;
}

async function poll<T>(fn: () => T | null | undefined | Promise<T | null | undefined>, timeoutMs: number, everyMs = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not ready yet */
    }
    if (Date.now() > end) throw new Error('timed out waiting for Firefox');
    await sleep(everyMs);
  }
}
