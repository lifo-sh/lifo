// An in-memory desktop for the unit tests: a window manager without a DOM, the real AppRegistry
// and EventBus, and the real createDesktopAPI over them.

import type { CommandContext } from '@lifo-sh/core';
import type { AppDefinition, AppInstance, WindowState } from '../../types';
import type { SnapPosition } from '../../core/WindowManager';
import { AppRegistry } from '../../core/AppRegistry';
import { EventBus } from '../../core/EventBus';
import { createDesktopAPI, type WindowLike, type WindowSystem } from '../DesktopAPI';
import { appFromSpec } from '../webapp';
import { DesktopError, type NotifyOptions, type Rect } from '../types';
import { ExampleRegistry, type TemplateModules } from '../../examples/registry';
import { ExampleRunner } from '../../examples/runner';

/** Stand-ins for two playground templates: vite-react and express (and nothing else). */
export const FAKE_TEMPLATES: TemplateModules = {
  '../../../playground/src/data/templates/vite-react.ts': async () => ({
    viteReactAppFiles: (root: string, ts: boolean) => ({ [`${root}/package.json`]: '{"name":"app"}', [`${root}/src/App.${ts ? 'tsx' : 'jsx'}`]: 'export default 1' }),
  }),
  '../../../playground/src/data/templates/express.ts': async () => ({
    expressAppFiles: (root: string) => ({ [`${root}/package.json`]: '{"name":"api"}', [`${root}/server.js`]: 'listen(3000)' }),
  }),
  '../../../playground/src/data/templates/pglite.ts': async () => ({
    pgliteFiles: (root: string) => ({ [`${root}/package.json`]: '{}', [`${root}/test.mjs`]: 'query()' }),
  }),
};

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
    app('finder', 'Finder', { launchAtStartup: true }),
    app('terminal', 'Terminal'),
    app('browser', 'Browser', { extensions: ['.html', '.htm'] }),
    app('firefox', 'Firefox', { singleton: true }),
    app('code', 'Code', { singleton: true, extensions: ['.js', '.jsx'] }),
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
  const loginItems: Record<string, boolean> = {};
  const installs: string[] = [];
  /** The box's files (path -> text) and listening ports, for the example runner. */
  const written = new Map<string, string>();
  const dirs = new Set<string>();
  const ports: number[] = [];
  const typed: [string, string, Record<string, string> | undefined][] = [];
  const placed: [string, Rect][] = [];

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

  const examples = new ExampleRunner({
    registry: new ExampleRegistry(FAKE_TEMPLATES),
    home: '/home/user',
    vfs: {
      exists: (p) => written.has(p) || dirs.has(p),
      mkdir: (p) => void dirs.add(p),
      writeFile: (p, t) => void written.set(p, t),
    },
    ports: () => [...ports],
    answers: async () => {},
    launch: (appId, arg) => launch(appId, arg),
    runInTerminal: (windowId, command, env) => {
      typed.push([windowId, command, env]);
      return true;
    },
    isOpen: (id) => !!wm.getWindow(id),
    focus: (id) => wm.focusWindow(id),
    close: (id) => wm.closeWindow(id, true),
    place: (id, r) => {
      placed.push([id, r]);
      wm.setWindowBounds(id, r);
    },
    area: () => wm.area(),
    compact: () => false,
    onWindowClose: (fn) => bus.on('window:close', ({ windowId }) => fn(windowId)),
    pollMs: 5,
  });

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
    packages: {
      // Stands in for src/core/packages.ts (tested on its own): "lifo-app-<id>" installs app <id>.
      install: async (spec) => {
        const id = spec.replace(/^.*lifo-app-/, '').replace(/@.*$/, '');
        if (!/^[a-z]+$/.test(id)) throw new DesktopError('not_found', `npm install -g ${spec} failed: 404`);
        const def = app(id, id[0].toUpperCase() + id.slice(1), {
          source: 'installed',
          packageDir: `/usr/lib/node_modules/lifo-app-${id}`,
          schemes: [id],
          manifest: { package: `lifo-app-${id}`, version: '1.0.0' } as AppDefinition['manifest'],
        });
        registry.register(def);
        installs.push(spec);
        return def;
      },
      uninstall: async (id) => registry.unregister(id),
    },
    startup: {
      get: (def) => loginItems[def.id] ?? !!def.launchAtStartup,
      set: (id, on) => void (loginItems[id] = on),
    },
    examples,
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
    examples,
    installs,
    written,
    ports,
    typed,
    placed,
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
