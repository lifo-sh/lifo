// An in-memory desktop for the unit tests: a window manager without a DOM, the real AppRegistry
// and EventBus, and the real createDesktopAPI over them.

import type { CommandContext } from '@lifo-sh/core';
import type { AppDefinition, AppInstance, WindowState } from '../../types';
import type { SnapPosition } from '../../core/WindowManager';
import { AppRegistry } from '../../core/AppRegistry';
import { EventBus } from '../../core/EventBus';
import { createDesktopAPI, type WindowLike, type WindowSystem } from '../DesktopAPI';
import { appFromSpec } from '../webapp';
import type { NotifyOptions, Rect } from '../types';

type FakeWindow = WindowLike & { refuseClose?: boolean };

export class FakeWM implements WindowSystem {
  wins: FakeWindow[] = [];
  focusedId: string | null = null;
  snaps: [string, SnapPosition][] = [];
  private z = 100;
  private seq = 0;

  constructor(private bus: EventBus) {}

  open(appId: string, title = appId): FakeWindow {
    const state: WindowState = { id: `w${++this.seq}`, appId, title, x: 100, y: 100, width: 600, height: 400, minimized: false, maximized: false, zIndex: ++this.z };
    const w: FakeWindow = { state, appInstance: null };
    this.wins.push(w);
    this.bus.emit('window:open', { windowId: state.id, appId });
    this.focusWindow(state.id);
    return w;
  }

  getAllWindows() {
    return [...this.wins];
  }
  getWindow(id: string) {
    return this.wins.find((w) => w.state.id === id);
  }
  getFocusedWindow() {
    return this.focusedId ? this.getWindow(this.focusedId) : undefined;
  }
  getWindowsByApp(appId: string) {
    return this.wins.filter((w) => w.state.appId === appId);
  }
  focusWindow(id: string) {
    const w = this.getWindow(id);
    if (!w) return;
    w.state.minimized = false;
    w.state.zIndex = ++this.z;
    this.focusedId = id;
  }
  async closeWindow(id: string, force = false) {
    const w = this.getWindow(id);
    if (!w) return true;
    if (w.refuseClose && !force) return false;
    this.wins = this.wins.filter((x) => x !== w);
    if (this.focusedId === id) this.focusedId = null;
    this.bus.emit('window:close', { windowId: id, appId: w.state.appId });
    return true;
  }
  async minimizeWindow(id: string) {
    const w = this.getWindow(id);
    if (!w) return;
    w.state.minimized = true;
    if (this.focusedId === id) this.focusedId = null;
  }
  maximizeWindow(id: string) {
    const w = this.getWindow(id);
    if (w) Object.assign(w.state, this.area(), { maximized: true });
  }
  restoreWindow(id: string) {
    const w = this.getWindow(id);
    if (!w) return;
    if (w.state.minimized) this.focusWindow(id);
    else w.state.maximized = false;
  }
  setWindowBounds(id: string, r: Partial<Rect>) {
    const w = this.getWindow(id);
    if (w) Object.assign(w.state, r, { maximized: false });
  }
  snapWindow(id: string, pos: SnapPosition) {
    this.snaps.push([id, pos]);
  }
  setTitle(id: string, title: string) {
    const w = this.getWindow(id);
    if (w) w.state.title = title;
  }
  async quitApp(appId: string, force = false) {
    for (const w of this.getWindowsByApp(appId)) if (!(await this.closeWindow(w.state.id, force))) return false;
    return true;
  }
  area(): Rect {
    return { x: 0, y: 28, width: 1280, height: 700 };
  }
  compact() {
    return false;
  }
}

const app = (id: string, name: string, extra: Partial<AppDefinition> = {}): AppDefinition => ({
  id,
  name,
  icon: '<svg/>',
  createInstance: () => ({}) as AppInstance,
  ...extra,
});

export function fakeDesktop() {
  const bus = new EventBus();
  const registry = new AppRegistry();
  for (const def of [
    app('finder', 'Finder'),
    app('terminal', 'Terminal'),
    app('browser', 'Browser', { extensions: ['.html', '.htm'] }),
    app('firefox', 'Firefox', { singleton: true }),
    app('textedit', 'TextEdit', { extensions: ['.txt', '.md'] }),
    app('settings', 'System Settings', { singleton: true }),
    app('about', 'About This Box', { singleton: true, hidden: true }),
    app('panel', 'Panel', { hidden: true }),
  ])
    registry.register(def, { builtin: true });
  const wm = new FakeWM(bus);
  const files = new Set(['/home/user', '/home/user/notes.md', '/home/user/Projects', '/home/user/page.html', '/home/user/icon.svg']);
  const contents: Record<string, string> = { '/home/user/page.html': '<h1>hi</h1>', '/home/user/icon.svg': '<svg id="mine"/>' };
  const launches: [string, string | undefined][] = [];
  const opened: string[] = [];
  const notes: NotifyOptions[] = [];
  const menus: string[] = [];
  const pinned = ['finder', 'terminal', 'browser', 'firefox', 'textedit'];
  let webApp = 'firefox';

  const launch = (appId: string, arg?: string) => {
    launches.push([appId, arg]);
    const def = registry.get(appId);
    if (!def) return null;
    if (def.singleton) {
      const open = wm.getWindowsByApp(appId)[0];
      if (open) {
        wm.focusWindow(open.state.id);
        return open;
      }
    }
    bus.emit('app:launch', { appId });
    return wm.open(appId, def.name);
  };

  const api = createDesktopAPI({
    wm,
    registry,
    bus,
    launch,
    openPath: (path) => {
      opened.push(path);
      return launch(path.endsWith('.md') ? 'textedit' : 'finder', path);
    },
    exists: (p) => files.has(p),
    home: '/home/user',
    webApp: async () => webApp,
    appFromSpec,
    createPanel: (opts) => wm.open('panel', opts.title),
    notify: (opts) => {
      notes.push(opts);
      return { id: `n${notes.length}`, close: () => {} };
    },
    pinned,
    addMenu: (menu) => {
      menus.push(menu.label);
      return () => menus.splice(menus.indexOf(menu.label), 1);
    },
    theme: () => 'dark',
    screen: () => ({ width: 1280, height: 812 }),
  });

  return {
    api,
    bus,
    registry,
    wm,
    files,
    contents,
    launches,
    opened,
    notes,
    menus,
    pinned,
    setWebApp: (id: string) => (webApp = id),
  };
}

export type Fake = ReturnType<typeof fakeDesktop>;

/** A CommandContext for `desktop`, capturing its output. */
export function commandContext(fake: Fake, args: string[], signal = new AbortController().signal) {
  const out: string[] = [];
  const err: string[] = [];
  const ctx = {
    args,
    env: { HOME: '/home/user' },
    cwd: '/home/user',
    vfs: {
      exists: (p: string) => fake.files.has(p),
      readFileString: (p: string) => {
        if (!(p in fake.contents)) throw new Error(`ENOENT: ${p}`);
        return fake.contents[p];
      },
    },
    stdout: { write: (s: string) => void out.push(s) },
    stderr: { write: (s: string) => void err.push(s) },
    signal,
  } as unknown as CommandContext;
  return { ctx, stdout: () => out.join(''), stderr: () => err.join('') };
}
