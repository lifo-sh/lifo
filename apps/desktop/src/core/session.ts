// The desktop's session: which windows are open, where, in what order, and what's in them. It's
// saved to a file in the box as it changes, ~/Library/Application Support/Lifo Desktop/session.json,
// so a reload brings the windows back and a snapshot of the box carries them.
//
// Saving: on every window event (debounced), on a slow poll for changes inside apps that raise no
// event (a Finder window's folder, a Terminal's directory: each app's saveState()), and when the
// page is hidden or closed. Only a session that changed is written.
//
// Reopening: each window's app is launched again with the argument it was opened with, and gets
// what its saveState() returned through restoreState() (see AppInstance in ../types.ts); then the
// window goes back to its bounds, stacking order, and maximized or minimized state, and the window
// that had focus gets it. A window whose app isn't there yet (one a host page registers after the
// desktop starts) waits, and opens when that app is registered. Panels (windows.create) aren't
// saved: their content is the caller's code.
//
// No DOM here: the window manager is reached through SessionWindows, so this runs in unit tests.

import type { AppContext, AppDefinition, AppInstance, WindowState } from '../types';
import type { AppRegistry } from './AppRegistry';
import type { DesktopEventName, EventBus } from './EventBus';
import type { Rect } from './Window';
import { BoxJsonFile, type JsonFs, type KeyValueStorage } from './boxfile';
import { HOME } from './box';

export const SESSION_PATH = `${HOME}/Library/Application Support/Lifo Desktop/session.json`;
const CACHE_KEY = 'lifo-desktop:session';

/** One window, as saved. */
export interface SavedWindow {
  /** Its id when it was saved. A reopened window gets a new one. */
  id: string;
  appId: string;
  title: string;
  /** What its app was launched with (a path, a URL, a pane). */
  arg?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** A maximized window's bounds before it was maximized (where it goes back to). */
  restoreBounds?: Rect;
  minimized: boolean;
  maximized: boolean;
  focused: boolean;
  /** What its app's saveState() returned. */
  state?: unknown;
}

export interface SessionData {
  /** Back to front: the last one is in front. */
  windows: SavedWindow[];
}

export interface SessionWindow {
  readonly state: WindowState;
  appInstance: AppInstance | null;
  normalBounds?(): Rect;
}

/** The window manager, as the session needs it. */
export interface SessionWindows {
  getAllWindows(): SessionWindow[];
  getFocusedWindow(): SessionWindow | undefined;
  openSaved(def: AppDefinition, instance: AppInstance, saved: SavedWindow): SessionWindow;
  focusWindow(id: string): void;
  blurAll(): void;
}

export interface SessionDeps {
  wm: SessionWindows;
  registry: AppRegistry;
  bus: EventBus;
  /** The context apps get (for createInstance). */
  context(): AppContext;
  /** localStorage, or a stand-in (tests). */
  storage?: KeyValueStorage;
  path?: string;
  /** Milliseconds between a window event and the save. */
  debounceMs?: number;
  /** Milliseconds between checks for changes no event announces (0: no polling). */
  pollMs?: number;
}

export interface ReopenResult {
  /** The windows that opened, back to front. */
  opened: SessionWindow[];
  /** Saved windows of apps that aren't registered: they open when the app is. */
  waiting: SavedWindow[];
}

/** Windows that aren't saved: panels (windows.create) hold the caller's code. */
const UNSAVED_APPS = new Set(['panel']);

const SAVE_ON: DesktopEventName[] = [
  'window:open',
  'window:close',
  'window:focus',
  'window:minimize',
  'window:restore',
  'window:maximize',
  'window:unmaximize',
  'window:move',
  'window:resize',
  'window:title',
  'desktop:focus',
];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const rect = (v: unknown): Rect | undefined => (isObj(v) && num(v.x) && num(v.y) && num(v.width) && num(v.height) ? { x: v.x, y: v.y, width: v.width, height: v.height } : undefined);

/** A session file as read: windows with the fields they need, the rest dropped. */
export function normalizeSession(raw: unknown): SessionData {
  const list = isObj(raw) && Array.isArray(raw.windows) ? raw.windows : [];
  const windows: SavedWindow[] = [];
  for (const w of list) {
    const r = rect(w);
    if (!isObj(w) || !r || typeof w.appId !== 'string') continue;
    windows.push({
      id: typeof w.id === 'string' ? w.id : '',
      appId: w.appId,
      title: typeof w.title === 'string' ? w.title : '',
      ...(typeof w.arg === 'string' && { arg: w.arg }),
      ...r,
      ...(rect(w.restoreBounds) && { restoreBounds: rect(w.restoreBounds) }),
      minimized: !!w.minimized,
      maximized: !!w.maximized,
      focused: !!w.focused,
      ...(w.state !== undefined && { state: w.state }),
    });
  }
  return { windows };
}

/** JSON copy, or undefined for something JSON can't hold (a saveState() that returned a DOM node). */
function jsonCopy(v: unknown): unknown {
  if (v === undefined) return undefined;
  try {
    const s = JSON.stringify(v);
    return s === undefined ? undefined : JSON.parse(s);
  } catch {
    return undefined;
  }
}

export class Session {
  readonly file: BoxJsonFile<SessionData>;
  private lastWritten: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private paused = 0;
  private waiting: SavedWindow[] = [];
  private offs: (() => void)[] = [];

  constructor(private d: SessionDeps) {
    this.file = new BoxJsonFile<SessionData>(d.path ?? SESSION_PATH, CACHE_KEY, d.storage);
  }

  /** The box has loaded: the saved session (null on a first start). */
  attach(fs: JsonFs): SessionData | null {
    const data = this.file.attach(fs);
    if (data) this.lastWritten = JSON.stringify(normalizeSession(data));
    return data ? normalizeSession(data) : null;
  }

  /** Read the session file again (a snapshot was restored into the box); null when there's none. */
  reload(): SessionData | null {
    const data = this.file.reload();
    if (data) this.lastWritten = JSON.stringify(normalizeSession(data));
    return data ? normalizeSession(data) : null;
  }

  /** The windows as they are now, back to front (plus those waiting for their app). */
  capture(): SessionData {
    const focused = this.d.wm.getFocusedWindow()?.state.id ?? null;
    const wins = this.d.wm
      .getAllWindows()
      .filter((w) => !UNSAVED_APPS.has(w.state.appId))
      .sort((a, b) => a.state.zIndex - b.state.zIndex);
    const windows: SavedWindow[] = wins.map((w) => {
      const s = w.state;
      let state: unknown;
      try {
        state = jsonCopy(w.appInstance?.saveState?.());
      } catch (e) {
        console.warn(`[desktop] ${s.appId}'s saveState() threw; its window is saved without it:`, e);
      }
      const normal = s.maximized ? w.normalBounds?.() : undefined;
      return {
        id: s.id,
        appId: s.appId,
        title: s.title,
        ...(s.arg !== undefined && { arg: s.arg }),
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
        ...(normal && { restoreBounds: normal }),
        minimized: s.minimized,
        maximized: s.maximized,
        focused: s.id === focused,
        ...(state !== undefined && { state }),
      };
    });
    return { windows: [...this.waiting, ...windows] };
  }

  /** Write the session now, if it changed since the last write (and saving isn't paused). */
  save(): boolean {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.paused) return false;
    const data = this.capture();
    const json = JSON.stringify(data);
    if (json === this.lastWritten) return false;
    this.lastWritten = json;
    this.file.write(data);
    return true;
  }

  /** Save soon (window events come in bursts). */
  schedule(): void {
    if (this.paused) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), this.d.debounceMs ?? 400);
  }

  /** Stop saving (while the windows are being closed and reopened for a restore). Pairs with resume(). */
  pause(): void {
    this.paused++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  resume(): void {
    this.paused = Math.max(0, this.paused - 1);
  }

  /** Save as windows change, and watch for apps registered later whose windows are waiting. */
  start(): () => void {
    this.stop();
    for (const ev of SAVE_ON) this.offs.push(this.d.bus.on(ev, () => this.schedule()));
    this.offs.push(this.d.bus.on('app:register', ({ appId }) => this.openWaiting(appId)));
    const pollMs = this.d.pollMs ?? 2000;
    if (pollMs > 0) this.poll = setInterval(() => this.save(), pollMs);
    if (typeof addEventListener === 'function') {
      // The page is going away or into the background: write it now (localStorage at once, the box's file on its next save).
      const flush = () => this.save();
      const onVisibility = () => typeof document !== 'undefined' && document.visibilityState === 'hidden' && flush();
      addEventListener('pagehide', flush);
      addEventListener('visibilitychange', onVisibility);
      this.offs.push(() => {
        removeEventListener('pagehide', flush);
        removeEventListener('visibilitychange', onVisibility);
      });
    }
    return () => this.stop();
  }

  stop(): void {
    for (const off of this.offs.splice(0)) off();
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
  }

  /**
   * Open the windows of a saved session, back to front, and focus the one that had focus.
   * Saving is paused meanwhile, then the result is saved.
   */
  reopen(data: SessionData): ReopenResult {
    const opened: SessionWindow[] = [];
    const waiting: SavedWindow[] = [];
    let focus: SessionWindow | null = null;
    this.pause();
    try {
      for (const saved of normalizeSession(data).windows) {
        if (UNSAVED_APPS.has(saved.appId)) continue;
        const def = this.d.registry.get(saved.appId);
        if (!def) {
          waiting.push(saved);
          continue;
        }
        const win = this.open(def, saved);
        if (!win) continue;
        opened.push(win);
        if (saved.focused && !saved.minimized) focus = win;
      }
      this.waiting = waiting;
      if (focus) this.d.wm.focusWindow(focus.state.id);
      else this.d.wm.blurAll();
    } finally {
      this.resume();
    }
    this.save();
    return { opened, waiting };
  }

  /** App ids with windows waiting for the app to be registered. */
  waitingApps(): string[] {
    return [...new Set(this.waiting.map((w) => w.appId))];
  }

  private open(def: AppDefinition, saved: SavedWindow): SessionWindow | null {
    const ctx = this.d.context();
    try {
      const instance = def.createInstance(ctx, saved.arg);
      if (instance.restoreState) {
        try {
          instance.restoreState(saved.state);
        } catch (e) {
          console.warn(`[desktop] ${def.id}'s restoreState() threw; the window opens without its state:`, e);
        }
      }
      this.d.bus.emit('app:launch', saved.arg === undefined ? { appId: def.id } : { appId: def.id, arg: saved.arg });
      return this.d.wm.openSaved(def, instance, saved);
    } catch (e) {
      console.warn(`[desktop] a saved ${def.name} window could not be reopened:`, e);
      return null;
    }
  }

  private openWaiting(appId: string): void {
    // Paused: a restore is replacing the session (and its waiting windows) right now.
    if (this.paused) return;
    const mine = this.waiting.filter((w) => w.appId === appId);
    if (!mine.length) return;
    this.waiting = this.waiting.filter((w) => w.appId !== appId);
    const def = this.d.registry.get(appId);
    if (!def) return;
    for (const saved of mine) this.open(def, saved);
    this.schedule();
  }
}
