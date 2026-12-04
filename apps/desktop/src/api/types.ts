// The public desktop API: what apps (ctx.desktop), the page (window.lifo.desktop), a host page or
// an agent driving the browser, and the `desktop` command in the Terminal all use. Documented in
// docs/build/desktop.md; keep the two in step.

import type { DesktopEvents, DesktopEventName } from '../core/EventBus';
import type { AppDefinition } from '../types';
import type { SnapPosition } from '../core/WindowManager';

export type { DesktopEvents, DesktopEventName, SnapPosition };

/** CSS pixels in the desktop page; (0, 0) is its top-left corner, above the menu bar. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowInfo extends Rect {
  /** w1, w2, …: assigned in the order windows open, never reused while the page lives. */
  id: string;
  appId: string;
  appName: string;
  title: string;
  focused: boolean;
  minimized: boolean;
  maximized: boolean;
  /** Stacking order: higher is in front. */
  zIndex: number;
}

export interface AppInfo {
  id: string;
  name: string;
  /** File extensions it opens, e.g. ['.txt', '.md']. */
  extensions: string[];
  /** At most one window; launching again focuses it (and hands it the argument). */
  singleton: boolean;
  /** Not in the Dock or Spotlight. */
  hidden: boolean;
  /** Shipped with the desktop (can't be unregistered or replaced). */
  builtin: boolean;
  /** builtin: bundled with the desktop; installed: a package in the box; session: added with apps.register. */
  source: 'builtin' | 'installed' | 'session';
  /** The npm package it comes from, and its version (null for session apps). */
  package: string | null;
  version: string | null;
  pinned: boolean;
  /** Opens when the desktop starts (System Settings > Login Items). */
  launchAtStartup: boolean;
  /** Open windows. */
  windows: number;
}

/**
 * A window: its id ("w3", or just "3"), "focused" for the focused window, or an app id for that
 * app's frontmost window ("terminal").
 */
export type WindowTarget = string;

/** The content of an app or panel window, for apps.register() and windows.create(). */
export interface WindowContent {
  /**
   * A page to show in an iframe. `localhost:3000`, `:3000` or `http://localhost:3000/path` show a
   * server running in the box (through the preview service worker). `{arg}` is replaced with the
   * launch argument, URL-encoded.
   */
  url?: string;
  /** HTML shown in a sandboxed iframe (scripts run, but it can't reach the desktop page). */
  html?: string;
  /** Draw the window yourself. Return a function to clean up when the window closes. */
  mount?: (container: HTMLElement, win: AppWindow) => void | (() => void);
}

/** What an app's mount() gets to talk to its window. */
export interface AppWindow {
  readonly id: string;
  /** The launch argument (a path, a URL, anything the app understands). */
  readonly arg?: string;
  /** True when the window is being reopened from a saved session (a reload, a restored snapshot). */
  readonly restored: boolean;
  /** When it's reopened: what the function given to onSaveState() returned when the session was saved. */
  readonly restoredState?: unknown;
  setTitle(title: string): void;
  close(): void;
  /**
   * Keep some state of this window in the session (and in snapshots): `fn` is called whenever the
   * desktop saves the session and returns any JSON value; it comes back as `restoredState`.
   */
  onSaveState(fn: () => unknown): void;
}

/** A web or custom app, the short form apps.register() takes. */
export interface AppSpec extends WindowContent {
  /** Lowercase letters, digits, - and _; starts with a letter. */
  id: string;
  name: string;
  /** SVG markup, an image URL, or one or two characters (an emoji, initials) drawn on a tile. */
  icon?: string;
  /** Window title; defaults to the name. */
  title?: string;
  size?: { width: number; height: number };
  minSize?: { width: number; height: number };
  singleton?: boolean;
  hidden?: boolean;
  /** File extensions it opens, e.g. ['.csv']. Opening such a file launches it with the path. */
  extensions?: string[];
  /** Add it to the Dock. */
  pin?: boolean;
}

export interface CreateWindowOptions extends WindowContent, Partial<Rect> {
  title: string;
}

export interface NotifyOptions {
  title?: string;
  body?: string;
  /** The app it's from: its icon and name label the notification. */
  appId?: string;
  /** Milliseconds on screen; 0 keeps it until it's clicked or closed. Default 5000. */
  timeout?: number;
  onClick?: () => void;
}

export interface NotificationHandle {
  id: string;
  close(): void;
}

export interface MenuItemSpec {
  label: string;
  shortcut?: string;
  action?: () => void;
  separator?: boolean;
  disabled?: boolean;
}

export interface DesktopInfo {
  version: number;
  /** The page's size. */
  screen: { width: number; height: number };
  /** Where windows go: below the menu bar, above the Dock. */
  workArea: Rect;
  /** Phones and narrow windows: every window fills the work area and can't be moved. */
  compact: boolean;
  theme: 'dark' | 'light';
  focused: string | null;
  windows: number;
  apps: number;
}

export type ExampleRunState = 'starting' | 'ready' | 'stopped';

/** One run of an example. Window ids are null when that window isn't open. */
export interface ExampleRun {
  id: string;
  name: string;
  /** The example's folder in the box, ~/Examples/<id>. */
  folder: string;
  /** starting: installing, or waiting for the server; ready: the server answered (or there's nothing to wait for); stopped: its Terminal closed. */
  state: ExampleRunState;
  terminal: string | null;
  browser: string | null;
  code: string | null;
  /** The port the server listens on, once it does. */
  port: number | null;
  /** Where the Browser shows it, like localhost:5173. */
  url: string | null;
}

/** An example project (the playground's templates) the desktop can run. */
export interface ExampleInfo {
  id: string;
  name: string;
  description: string;
  category: string;
  folder: string;
  /** What runs in the Terminal. */
  command: string;
  /** The port its server listens on; null when it only prints. */
  port: number | null;
  /** The file Code opens, relative to the folder. */
  main: string;
  note: string | null;
  /** The current or last run. */
  run: ExampleRun | null;
}

export interface OpenExampleOptions {
  /** Write the example's files again, replacing edits (and stop a run in progress first). */
  fresh?: boolean;
  /** Resolve once the server answers and the Browser is open, not as soon as the Terminal starts. */
  wait?: boolean;
}

export interface SnapshotSaveOptions {
  /** Keep node_modules and .cache folders too (they're left out by default). */
  full?: boolean;
  /** Folder names to leave out, instead of node_modules and .cache ([] keeps everything). */
  exclude?: string[];
}

export interface SnapshotRestoreOptions {
  /** Close the open windows without asking their apps (unsaved changes are lost). */
  force?: boolean;
}

export interface SnapshotRestoreResult {
  /** When the snapshot was saved, from its manifest. */
  savedAt: string | null;
  /** The windows it brought back, frontmost first (with new ids). */
  windows: WindowInfo[];
  /** Apps whose windows wait to open until the app is registered (apps a host page adds). */
  waiting: string[];
}

export type DesktopErrorCode = 'not_found' | 'invalid' | 'refused' | 'unavailable';

/** Every API failure is one of these; the `desktop` command maps them to exit codes. */
export class DesktopError extends Error {
  constructor(
    readonly code: DesktopErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DesktopError';
  }
}

export interface DesktopAPI {
  /** Bumped when something changes incompatibly. */
  readonly version: 1;
  info(): DesktopInfo;

  windows: {
    /** Open windows, frontmost first. */
    list(filter?: { appId?: string }): WindowInfo[];
    /** Null when there's no such window (doesn't throw). */
    get(target: WindowTarget): WindowInfo | null;
    focused(): WindowInfo | null;
    focus(target: WindowTarget): WindowInfo;
    move(target: WindowTarget, x: number, y: number): WindowInfo;
    resize(target: WindowTarget, width: number, height: number): WindowInfo;
    /** Any of x, y, width, height. Kept on screen and at least the app's minimum size. */
    setBounds(target: WindowTarget, bounds: Partial<Rect>): WindowInfo;
    minimize(target: WindowTarget): Promise<WindowInfo>;
    maximize(target: WindowTarget): WindowInfo;
    /** Un-minimize a minimized window, or un-maximize a maximized one. */
    restore(target: WindowTarget): WindowInfo;
    snap(target: WindowTarget, position: SnapPosition): WindowInfo;
    setTitle(target: WindowTarget, title: string): WindowInfo;
    /** False when the app kept it open (e.g. unsaved changes and the user cancelled). */
    close(target: WindowTarget, opts?: { force?: boolean }): Promise<boolean>;
    /** A window with your own content that isn't an app (a report, a preview, a panel). */
    create(opts: CreateWindowOptions): WindowInfo;
  };

  apps: {
    /** Registered apps; hidden ones only with { all: true }. */
    list(opts?: { all?: boolean }): AppInfo[];
    get(appId: string): AppInfo | null;
    /** A new window (or the open one, for single-window apps), with an optional argument. */
    launch(appId: string, arg?: string): WindowInfo;
    /** Add an app: an AppSpec, or a full AppDefinition (createInstance) like the built-in apps. */
    register(def: AppSpec | AppDefinition): AppInfo;
    /** Remove an app you registered, closing its windows. */
    unregister(appId: string): Promise<boolean>;
    /** Close all of an app's windows; false when one refused. */
    quit(appId: string, opts?: { force?: boolean }): Promise<boolean>;
    /** Open the app when the desktop starts, or not. Kept in the preferences file in the box. */
    setLaunchAtStartup(appId: string, on: boolean): AppInfo;
    /**
     * Install an app package: an npm package name ("lifo-app-clock", "@me/app@1.2.0") or a folder
     * in the box with a package.json whose lifo.app is its manifest. Lasts across reloads.
     */
    install(spec: string): Promise<AppInfo>;
    /** Remove an installed app (its package, commands and /Applications entry) or a session app. */
    uninstall(appId: string): Promise<boolean>;
  };

  /**
   * Open an app id, a path (absolute or ~/…; folders in Finder, files by type) or a URL (public
   * pages in Firefox when it can run here, else Browser; box servers like localhost:3000 in
   * Browser). `arg` goes to the app when `target` is an app id.
   */
  open(target: string, arg?: string): Promise<WindowInfo>;

  /** A notification banner at the top right. A string is the body. */
  notify(message: string | NotifyOptions): NotificationHandle;

  examples: {
    /** The examples that can run here, in the Examples app's order. */
    list(): ExampleInfo[];
    /** Null when there's no such example. */
    get(id: string): ExampleInfo | null;
    /**
     * Write the example's files into ~/Examples/<id> (keeping files you edited), open a Terminal
     * there running its commands, and when its server listens, the Browser next to it. Opening an
     * example that's running brings its windows forward.
     */
    open(id: string, opts?: OpenExampleOptions): Promise<ExampleRun>;
  };

  dock: {
    /** App ids pinned to the Dock, in order. */
    pinned(): string[];
    /** Pin an app (at `index`, or the end). */
    pin(appId: string, index?: number): string[];
    unpin(appId: string): string[];
  };

  menu: {
    /** A menu of your own in the menu bar, after the focused app's menus. Returns a remover. */
    add(menu: { label: string; items: MenuItemSpec[] }): () => void;
  };

  /**
   * Snapshots of the whole desktop. The desktop keeps its state in its box (preferences in
   * ~/Library/Preferences/lifo.desktop.json, open windows in ~/Library/Application Support/Lifo
   * Desktop/session.json, apps in /Applications), so the box's snapshot carries it.
   */
  snapshot: {
    /** The box as a .tar.gz, with the desktop's settings and windows as they are now. */
    save(opts?: SnapshotSaveOptions): Promise<Uint8Array>;
    /**
     * Bring the desktop back to a snapshot, in the page (no reload): the windows close (apps may
     * ask to save first; a refusal stops the restore and throws "refused"), the snapshot's files
     * are written into the box (replacing files at the same paths, keeping others), then its
     * settings, apps and windows come back.
     */
    restore(data: Uint8Array | ArrayBuffer | Blob, opts?: SnapshotRestoreOptions): Promise<SnapshotRestoreResult>;
  };

  /** Subscribe to a desktop event; returns the unsubscribe function. */
  on<K extends DesktopEventName>(event: K, handler: (data: DesktopEvents[K]) => void): () => void;
  /** Every event name on() takes. */
  readonly events: DesktopEventName[];
}
