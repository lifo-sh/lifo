import type { DesktopBox } from './core/box';
import type { EventBus } from './core/EventBus';
import type { WindowManager } from './core/WindowManager';
import type { AppRegistry } from './core/AppRegistry';
import type { Settings } from './core/settings';
import type { DesktopWindow } from './core/Window';
import type { FileOps } from './core/files';
import type { DesktopAPI } from './api/types';
import type { AppManifest, AppSource } from './apps/manifest';

// ─── App Context ───

/** Everything an app can reach: the box (shared by every app), the desktop's systems. */
export interface AppContext {
  box: DesktopBox;
  eventBus: EventBus;
  windowManager: WindowManager;
  appRegistry: AppRegistry;
  settings: Settings;
  files: FileOps;
  /** The public desktop API (window.lifo.desktop): windows, apps, notifications, events. */
  desktop: DesktopAPI;
  /** Open a path with the right app (folders in Finder, files by extension). */
  open(path: string): DesktopWindow | null;
  /** Launch an app (a new window, or the open one for single-window apps), optionally with a path or URL. */
  launch(appId: string, arg?: string): DesktopWindow | null;
}

// ─── App Definition ───

export interface AppDefinition {
  id: string;
  name: string;
  /** Dock/launcher icon: an SVG string (see icons.ts). */
  icon: string;
  /** File extensions this app opens (e.g. ['.txt', '.md']). */
  extensions?: string[];
  /** Initial window size. */
  size?: { width: number; height: number };
  minSize?: { width: number; height: number };
  /**
   * 'standard': the window draws a title bar. 'unified': the app draws its own toolbar (marked
   * with data-drag) and the traffic lights float over its top-left corner, like Finder.
   */
  chrome?: 'standard' | 'unified';
  /** One window at most (System Settings, About): launching again focuses it. */
  singleton?: boolean;
  /** Don't show in the dock or Spotlight's app list. */
  hidden?: boolean;
  /**
   * Open a window when the desktop starts, like a login item. People can turn it off (or on) in
   * System Settings > Login Items; their choice is remembered and wins over this.
   */
  launchAtStartup?: boolean;
  /** URL schemes it opens: `desktop open clock://…` launches it with the URL. */
  schemes?: string[];
  /** Its package's manifest (package.json lifo.app), for apps that come from a package. */
  manifest?: AppManifest;
  /** Bundled with the desktop, installed into the box, or added for this session. */
  source?: AppSource;
  /** The package's folder in the box: its bundle (/Applications/<Name>.app, or /System/Applications for system apps). */
  packageDir?: string;
  /** Implementations of its lifo.commands, when its entry module exports `commands` (else they're files run by the Lifo runtime). */
  commands?: (ctx: AppContext) => Record<string, import('@lifo-sh/core').Command>;
  createInstance(ctx: AppContext, arg?: string): AppInstance;
}

// ─── App Instance ───

export interface AppInstance {
  readonly appId: string;
  mount(container: HTMLElement, win: DesktopWindow): void;
  unmount(): void;
  focus?(): void;
  /**
   * A single-window app was launched again while open, with an argument (a path, a URL, a pane):
   * show it. Without this, the window is only focused.
   */
  openArg?(arg: string): void;
  getTitle(): string;
  /** App-specific menus, merged into the standard File/Edit/View/Window/Help. */
  getMenus?(): MenuCategory[];
  /** Return false (or a promise of false) to keep the window open, e.g. unsaved changes. */
  canClose?(): boolean | Promise<boolean>;
  /** Called after the window was resized (terminals refit). */
  onResize?(): void;
  /**
   * What to keep of this window in the desktop's session (and so in a snapshot of the box): any
   * JSON value, like the folder a Finder window shows or a Terminal's working directory. Called
   * whenever the desktop saves the session, so keep it quick. Return undefined to keep only the
   * argument the window was opened with.
   */
  saveState?(): unknown;
  /**
   * The window is being reopened from a saved session (a reload, a restored snapshot). Called
   * after createInstance() and before mount(), with what saveState() returned then (undefined
   * when it returned nothing). Without it, the window just opens again with its argument, as if
   * it were launched; implement it when the argument does something you don't want done twice
   * (runs a command, say).
   */
  restoreState?(state: unknown): void;
}

// ─── Menu ───

export interface MenuCategory {
  label: string;
  items: MenuItem[];
}

export interface MenuItem {
  label: string;
  shortcut?: string;
  action?: () => void;
  separator?: boolean;
  disabled?: boolean;
  checked?: boolean;
}

// ─── Window State ───

export interface WindowState {
  id: string;
  appId: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  maximized: boolean;
  zIndex: number;
  /** What the window's app was launched with (a path, a URL, a pane); the session reopens it with this. */
  arg?: string;
}
