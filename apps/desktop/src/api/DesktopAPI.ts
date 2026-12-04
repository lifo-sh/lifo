// The desktop API's implementation. It only talks to the window manager, the app registry and the
// event bus through the narrow interfaces below (main.ts passes the real ones), so it runs without
// a DOM in unit tests. See ./types.ts for the contract.

import type { AppDefinition, AppInstance, WindowState } from '../types';
import type { AppRegistry } from '../core/AppRegistry';
import type { EventBus, DesktopEventName } from '../core/EventBus';
import { SNAP_POSITIONS, type SnapPosition } from '../core/WindowManager';
import {
  DesktopError,
  type AppInfo,
  type AppSpec,
  type CreateWindowOptions,
  type DesktopAPI,
  type DesktopInfo,
  type ExampleInfo,
  type ExampleRun,
  type OpenExampleOptions,
  type MenuItemSpec,
  type NotificationHandle,
  type NotifyOptions,
  type Rect,
  type SnapshotRestoreOptions,
  type SnapshotSaveOptions,
  type WindowInfo,
  type WindowTarget,
} from './types';
import { APP_ID, normalizeWindowId, parseUrlTarget, reservedAppId } from './targets';

export interface WindowLike {
  readonly state: WindowState;
  appInstance: AppInstance | null;
}

/** The parts of WindowManager the API uses. */
export interface WindowSystem {
  getAllWindows(): WindowLike[];
  getWindow(id: string): WindowLike | undefined;
  getFocusedWindow(): WindowLike | undefined;
  getWindowsByApp(appId: string): WindowLike[];
  focusWindow(id: string): void;
  closeWindow(id: string, force?: boolean): Promise<boolean>;
  minimizeWindow(id: string): Promise<void>;
  maximizeWindow(id: string): void;
  restoreWindow(id: string): void;
  setWindowBounds(id: string, r: Partial<Rect>, animate?: boolean): void;
  snapWindow(id: string, pos: SnapPosition): void;
  setTitle(id: string, title: string): void;
  quitApp(appId: string, force?: boolean): Promise<boolean>;
  area(): Rect;
  compact(): boolean;
}

export interface DesktopDeps {
  wm: WindowSystem;
  registry: AppRegistry;
  bus: EventBus;
  /** The desktop's launch (AppContext.launch). */
  launch(appId: string, arg?: string): WindowLike | null;
  /** Open a path with the app for it (AppContext.open). */
  openPath(path: string): WindowLike | null;
  exists(path: string): boolean;
  home: string;
  /** The app that shows a public web page here: 'firefox' when it can run, else 'browser'. */
  webApp(url: string): Promise<string>;
  /** An AppDefinition for an AppSpec (DOM code, ./webapp.ts). */
  appFromSpec(spec: AppSpec): AppDefinition;
  /** A window with content that isn't an app's (./webapp.ts). */
  createPanel(opts: CreateWindowOptions): WindowLike;
  notify(opts: NotifyOptions): NotificationHandle;
  /** The Dock's pinned app ids; changed in place, then 'dock:change' is emitted. */
  pinned: string[];
  addMenu(menu: { label: string; items: MenuItemSpec[] }): () => void;
  theme(): 'dark' | 'light';
  screen(): { width: number; height: number };
  /** App packages in the box (src/core/packages.ts). */
  packages: { install(spec: string): Promise<AppDefinition>; uninstall(appId: string): Promise<boolean> };
  /** Login items: whether an app opens at startup (the person's choice, else its default), and changing it. */
  startup: { get(def: AppDefinition): boolean; set(appId: string, on: boolean): void };
  /** The example runner (src/examples/runner.ts). */
  examples: {
    list(): ExampleInfo[];
    get(id: string): ExampleInfo | null;
    open(id: string, opts: OpenExampleOptions): Promise<ExampleRun>;
  };
  /** Desktop snapshots (src/core/snapshot.ts). */
  snapshots: {
    save(opts: SnapshotSaveOptions): Promise<Uint8Array>;
    restore(data: Uint8Array, opts: SnapshotRestoreOptions): Promise<{ savedAt: string | null; opened: WindowLike[]; waiting: { appId: string }[] }>;
  };
}

/** Bytes from what snapshot.restore() takes: a Uint8Array, an ArrayBuffer (or a view of one), or a Blob/File. */
async function bytesOf(data: unknown): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof Blob !== 'undefined' && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  throw invalid('restore takes the snapshot as a Uint8Array, an ArrayBuffer or a Blob');
}

const EVENT_NAMES: Record<DesktopEventName, true> = {
  'window:open': true,
  'window:close': true,
  'window:focus': true,
  'window:minimize': true,
  'window:restore': true,
  'window:maximize': true,
  'window:unmaximize': true,
  'window:move': true,
  'window:resize': true,
  'window:title': true,
  'desktop:focus': true,
  'app:launch': true,
  'app:register': true,
  'app:unregister': true,
  'notification:show': true,
  'notification:click': true,
  'notification:close': true,
  'example:change': true,
  'dock:change': true,
  'menu:update': true,
  'settings:change': true,
  'trash:change': true,
};

const notFound = (msg: string) => new DesktopError('not_found', msg);
const invalid = (msg: string) => new DesktopError('invalid', msg);

function finite(n: unknown, what: string): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw invalid(`${what} must be a number`);
  return n;
}

export function createDesktopAPI(d: DesktopDeps): DesktopAPI {
  const { wm, registry, bus } = d;

  const info = (w: WindowLike): WindowInfo => {
    const s = w.state;
    return {
      id: s.id,
      appId: s.appId,
      appName: registry.get(s.appId)?.name ?? s.appId,
      title: s.title,
      x: s.x,
      y: s.y,
      width: s.width,
      height: s.height,
      focused: wm.getFocusedWindow()?.state.id === s.id,
      minimized: s.minimized,
      maximized: s.maximized,
      zIndex: s.zIndex,
    };
  };

  const appInfo = (def: AppDefinition): AppInfo => ({
    id: def.id,
    name: def.name,
    extensions: def.extensions ?? [],
    singleton: !!def.singleton,
    hidden: !!def.hidden,
    builtin: registry.isBuiltin(def.id),
    source: def.source ?? (registry.isBuiltin(def.id) ? 'builtin' : 'session'),
    package: def.manifest?.package ?? null,
    version: def.manifest?.version ?? null,
    pinned: d.pinned.includes(def.id),
    launchAtStartup: d.startup.get(def),
    windows: wm.getWindowsByApp(def.id).length,
  });

  /** An app by id, or by name ignoring case ("TextEdit", "system settings"). */
  const findApp = (name: string): AppDefinition | undefined => {
    const t = name.trim();
    return registry.get(t) ?? registry.get(t.toLowerCase()) ?? registry.getAll().find((a) => a.name.toLowerCase() === t.toLowerCase());
  };

  const front = (wins: WindowLike[]) => wins.reduce((a, b) => (b.state.zIndex > a.state.zIndex ? b : a));

  const resolve = (target: WindowTarget): WindowLike => {
    const t = typeof target === 'string' ? target.trim() : '';
    if (!t) throw invalid('which window? Give a window id (w3), "focused", or an app id');
    const byId = wm.getWindow(normalizeWindowId(t));
    if (byId) return byId;
    if (t === 'focused') {
      const f = wm.getFocusedWindow();
      if (!f) throw notFound('no window is focused');
      return f;
    }
    const app = findApp(t);
    if (app) {
      const wins = wm.getWindowsByApp(app.id);
      if (!wins.length) throw notFound(`${app.name} has no open window`);
      return front(wins);
    }
    throw notFound(`no window "${t}" (see: desktop windows)`);
  };

  const launched = (w: WindowLike | null, what: string): WindowInfo => {
    if (!w) throw notFound(`no app "${what}" (see: desktop apps)`);
    return info(w);
  };

  const emitDock = () => bus.emit('dock:change', {});

  const api: DesktopAPI = {
    version: 1,

    info(): DesktopInfo {
      return {
        version: 1,
        screen: d.screen(),
        workArea: d.wm.area(),
        compact: wm.compact(),
        theme: d.theme(),
        focused: wm.getFocusedWindow()?.state.id ?? null,
        windows: wm.getAllWindows().length,
        apps: registry.getAll().length,
      };
    },

    windows: {
      list(filter = {}) {
        return wm
          .getAllWindows()
          .filter((w) => !filter.appId || w.state.appId === filter.appId)
          .sort((a, b) => b.state.zIndex - a.state.zIndex)
          .map(info);
      },
      get(target) {
        try {
          return info(resolve(target));
        } catch {
          return null;
        }
      },
      focused() {
        const f = wm.getFocusedWindow();
        return f ? info(f) : null;
      },
      focus(target) {
        const w = resolve(target);
        wm.focusWindow(w.state.id);
        return info(w);
      },
      move(target, x, y) {
        const w = resolve(target);
        wm.setWindowBounds(w.state.id, { x: finite(x, 'x'), y: finite(y, 'y') });
        return info(w);
      },
      resize(target, width, height) {
        const w = resolve(target);
        wm.setWindowBounds(w.state.id, { width: finite(width, 'width'), height: finite(height, 'height') });
        return info(w);
      },
      setBounds(target, bounds) {
        const w = resolve(target);
        const r: Partial<Rect> = {};
        for (const k of ['x', 'y', 'width', 'height'] as const) if (bounds?.[k] !== undefined) r[k] = finite(bounds[k], k);
        if (!Object.keys(r).length) throw invalid('setBounds needs x, y, width or height');
        wm.setWindowBounds(w.state.id, r);
        return info(w);
      },
      async minimize(target) {
        const w = resolve(target);
        await wm.minimizeWindow(w.state.id);
        return info(w);
      },
      maximize(target) {
        const w = resolve(target);
        wm.maximizeWindow(w.state.id);
        return info(w);
      },
      restore(target) {
        const w = resolve(target);
        wm.restoreWindow(w.state.id);
        return info(w);
      },
      snap(target, position) {
        const w = resolve(target);
        if (!SNAP_POSITIONS.includes(position)) throw invalid(`snap to one of: ${SNAP_POSITIONS.join(', ')}`);
        wm.snapWindow(w.state.id, position);
        return info(w);
      },
      setTitle(target, title) {
        const w = resolve(target);
        if (typeof title !== 'string') throw invalid('title must be a string');
        wm.setTitle(w.state.id, title);
        return info(w);
      },
      async close(target, opts = {}) {
        const w = resolve(target);
        return wm.closeWindow(w.state.id, !!opts.force);
      },
      create(opts) {
        if (!opts || typeof opts.title !== 'string') throw invalid('create needs a title');
        const kinds = [opts.url, opts.html, opts.mount].filter((v) => v !== undefined).length;
        if (kinds !== 1) throw invalid('create needs exactly one of url, html or mount');
        return info(d.createPanel(opts));
      },
    },

    apps: {
      list(opts = {}) {
        return registry
          .getAll()
          .filter((a) => opts.all || !a.hidden)
          .map(appInfo);
      },
      get(appId) {
        const def = findApp(appId ?? '');
        return def ? appInfo(def) : null;
      },
      launch(appId, arg) {
        const def = findApp(appId ?? '');
        if (!def) throw notFound(`no app "${appId}" (see: desktop apps)`);
        return launched(d.launch(def.id, arg), appId);
      },
      register(input) {
        if (!input || typeof input !== 'object') throw invalid('register needs an app definition');
        const id = input.id;
        if (typeof id !== 'string' || !APP_ID.test(id)) throw invalid(`app id "${id}" must be lowercase letters, digits, - or _, starting with a letter`);
        if (reservedAppId(id)) throw invalid(`"${id}" is reserved; pick another id`);
        if (registry.isBuiltin(id)) throw new DesktopError('refused', `"${id}" is a built-in app and can't be replaced`);
        if (typeof input.name !== 'string' || !input.name.trim()) throw invalid('an app needs a name');
        let def: AppDefinition;
        if ('createInstance' in input && typeof input.createInstance === 'function') {
          if (typeof input.icon !== 'string') throw invalid('an AppDefinition needs an icon (SVG markup)');
          def = input;
        } else {
          const spec = input as AppSpec;
          const kinds = [spec.url, spec.html, spec.mount].filter((v) => v !== undefined).length;
          if (kinds !== 1) throw invalid('an app needs exactly one of url, html or mount');
          def = d.appFromSpec(spec);
        }
        registry.register(def);
        const pin = (input as AppSpec).pin;
        if (pin && !d.pinned.includes(id)) d.pinned.push(id);
        bus.emit('app:register', { appId: id });
        if (pin) emitDock();
        return appInfo(def);
      },
      async unregister(appId) {
        if (!registry.get(appId)) return false;
        if (registry.isBuiltin(appId)) throw new DesktopError('refused', `"${appId}" is a built-in app and can't be removed`);
        await wm.quitApp(appId, true);
        registry.unregister(appId);
        const i = d.pinned.indexOf(appId);
        if (i >= 0) d.pinned.splice(i, 1);
        bus.emit('app:unregister', { appId });
        emitDock();
        return true;
      },
      async quit(appId, opts = {}) {
        const def = findApp(appId ?? '');
        if (!def) throw notFound(`no app "${appId}"`);
        return wm.quitApp(def.id, !!opts.force);
      },
      async install(spec) {
        if (typeof spec !== 'string' || !spec.trim()) throw invalid('install what? An npm package name or a folder in the box');
        return appInfo(await d.packages.install(spec.trim()));
      },
      async uninstall(appId) {
        const def = findApp(appId ?? '');
        if (!def) throw notFound(`no app "${appId}" (see: desktop apps)`);
        if (registry.isBuiltin(def.id)) throw new DesktopError('refused', `"${def.id}" comes with the desktop and can't be uninstalled`);
        if (def.source === 'installed') return d.packages.uninstall(def.id);
        return api.apps.unregister(def.id);
      },
      setLaunchAtStartup(appId, on) {
        const def = findApp(appId ?? '');
        if (!def) throw notFound(`no app "${appId}"`);
        if (typeof on !== 'boolean') throw invalid('setLaunchAtStartup needs true or false');
        d.startup.set(def.id, on);
        return appInfo(def);
      },
    },

    async open(target, arg) {
      const t = typeof target === 'string' ? target.trim() : '';
      if (!t) throw invalid('open what? An app id, a path or a URL');
      const app = findApp(t);
      if (app) return launched(d.launch(app.id, arg), t);
      if (t.startsWith('/') || t === '~' || t.startsWith('~/')) {
        const path = t.startsWith('~') ? d.home + t.slice(1) : t;
        if (!d.exists(path)) throw notFound(`no such file or folder: ${path}`);
        const w = d.openPath(path);
        if (!w) throw notFound(`no app opens ${path}`);
        return info(w);
      }
      const scheme = t.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
      const schemeApp = scheme && !['http', 'https', 'file'].includes(scheme) ? registry.getAll().find((a) => a.schemes?.includes(scheme)) : undefined;
      if (schemeApp) return launched(d.launch(schemeApp.id, t), schemeApp.id);
      const url = parseUrlTarget(t);
      if (url?.kind === 'box') return launched(d.launch('browser', url.text), 'browser');
      if (url?.kind === 'web') {
        const appId = await d.webApp(url.url);
        return launched(d.launch(appId, url.url), appId);
      }
      throw notFound(`no app, file or URL "${t}" (apps: desktop apps; paths start with / or ~)`);
    },

    notify(message) {
      const opts: NotifyOptions = typeof message === 'string' ? { body: message } : { ...message };
      if (!opts.title?.trim() && !opts.body?.trim()) throw invalid('a notification needs a title or a body');
      if (opts.timeout !== undefined && !(opts.timeout >= 0)) throw invalid('timeout must be 0 or more milliseconds');
      return d.notify(opts);
    },

    examples: {
      list: () => d.examples.list(),
      get(id) {
        return typeof id === 'string' ? d.examples.get(id) : null;
      },
      async open(id, opts = {}) {
        if (typeof id !== 'string' || !id.trim()) throw invalid('which example? (see: desktop examples)');
        if (!d.examples.get(id)) throw notFound(`no example "${id}" (see: desktop examples)`);
        return d.examples.open(id.trim().toLowerCase(), { fresh: !!opts.fresh, wait: !!opts.wait });
      },
    },

    dock: {
      pinned: () => [...d.pinned],
      pin(appId, index) {
        const def = findApp(appId ?? '');
        if (!def) throw notFound(`no app "${appId}"`);
        const i = d.pinned.indexOf(def.id);
        if (i >= 0) d.pinned.splice(i, 1);
        const at = index === undefined ? d.pinned.length : Math.max(0, Math.min(d.pinned.length, Math.floor(finite(index, 'index'))));
        d.pinned.splice(at, 0, def.id);
        emitDock();
        return [...d.pinned];
      },
      unpin(appId) {
        const id = findApp(appId ?? '')?.id ?? appId;
        if (id === 'finder') throw new DesktopError('refused', 'Finder stays in the Dock');
        const i = d.pinned.indexOf(id);
        if (i < 0) throw notFound(`"${appId}" isn't in the Dock`);
        d.pinned.splice(i, 1);
        emitDock();
        return [...d.pinned];
      },
    },

    menu: {
      add(menu) {
        if (!menu || typeof menu.label !== 'string' || !Array.isArray(menu.items)) throw invalid('a menu needs a label and items');
        return d.addMenu(menu);
      },
    },

    snapshot: {
      async save(opts = {}) {
        if (opts === null || typeof opts !== 'object') throw invalid('save takes { full?, exclude? }');
        if (opts.exclude !== undefined && (!Array.isArray(opts.exclude) || !opts.exclude.every((e) => typeof e === 'string'))) throw invalid('exclude is a list of folder names');
        return d.snapshots.save({ full: !!opts.full, ...(opts.exclude && { exclude: opts.exclude }) });
      },
      async restore(data, opts = {}) {
        const bytes = await bytesOf(data);
        const r = await d.snapshots.restore(bytes, { force: !!opts?.force });
        return {
          savedAt: r.savedAt,
          windows: r.opened.filter((w) => !!wm.getWindow(w.state.id)).sort((a, b) => b.state.zIndex - a.state.zIndex).map(info),
          waiting: [...new Set(r.waiting.map((w) => w.appId))],
        };
      },
    },

    on(event, handler) {
      if (!EVENT_NAMES[event]) throw invalid(`unknown event "${event}"; one of: ${Object.keys(EVENT_NAMES).join(', ')}`);
      if (typeof handler !== 'function') throw invalid('on() needs a handler function');
      return bus.on(event, handler);
    },

    events: Object.keys(EVENT_NAMES) as DesktopEventName[],
  };
  return api;
}
