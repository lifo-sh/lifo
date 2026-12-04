import '@xterm/xterm/css/xterm.css';
import './styles/theme.css';
import './styles/desktop.css';
import './styles/window.css';
import './styles/menubar.css';
import './styles/dock.css';
import './styles/spotlight.css';
import './styles/apps.css';
import './styles/notifications.css';

import { DesktopBox, HOME } from './core/box';
import { EventBus } from './core/EventBus';
import { AppRegistry } from './core/AppRegistry';
import { Desktop } from './core/Desktop';
import { WindowManager } from './core/WindowManager';
import { MenuBar, type MenuModel } from './core/MenuBar';
import { Dock } from './core/Dock';
import { Spotlight } from './core/Spotlight';
import { AppSwitcher } from './core/AppSwitcher';
import { FileOps } from './core/files';
import { Settings, WALLPAPERS } from './core/settings';
import { Session } from './core/session';
import { DesktopSnapshots } from './core/snapshot';
import { installShortcuts } from './core/shortcuts';
import { h, download, pickFile, confirmDialog, choiceDialog, infoDialog, type MenuEntry } from './core/ui';
import { LIFO_MARK } from './icons';
import { PINNED, BUNDLED_APPS, SYSTEM_ORDER, SYSTEM_VERSION, provideSystemModules, registerInternalApps, systemBundleFiles } from './apps/index';
import { AppPackages } from './core/packages';
import { createLifoCommand } from '@lifo-sh/core';
import { newTerminalTab, runInTerminal } from './apps/terminal/TerminalApp';
import { ExampleRegistry } from './examples/registry';
import { ExampleRunner } from './examples/runner';
import type { AppContext, MenuCategory } from './types';
import { firefoxSupport } from './apps/firefox/support';
import { Notifications } from './core/Notifications';
import { createDesktopAPI, createDesktopCommand, appFromSpec, createPanel, snapshotFileName, DesktopError, type DesktopAPI, type MenuItemSpec } from './api';
import { contentInstance } from './api/webapp';

let esbuildWarm: Promise<void> | null = null;

/**
 * Load esbuild-wasm in the box once, from a throwaway script. A cold `vite` otherwise returns to
 * the prompt before it listens: Lifo's node doesn't count esbuild's start-up as pending work
 * (tasker item-mwcftl2q-jjcgu; lifo.sh's live demos warm it the same way). Never rejects.
 */
function warmEsbuild(box: DesktopBox): Promise<void> {
  const script = '/tmp/.lifo-esbuild-warm.mjs';
  box.vfs.writeFile(script, "const esbuild = await import('esbuild');\nawait esbuild.transform('let ok = true', { loader: 'js' });\n");
  return box.sandbox.commands.run(`node ${script}`, { timeout: 60000 }).then(
    () => undefined,
    () => undefined,
  );
}

async function boot() {
  const root = document.getElementById('desktop-root')!;
  // From localStorage's copy until the box has loaded (the splash screen's appearance), then
  // from the preferences file in the box (core/settings.ts).
  const settings = new Settings();
  const applyTheme = () => {
    document.documentElement.dataset.theme = settings.theme();
  };
  applyTheme();
  settings.onChange(applyTheme);

  const splash = h('div', { class: 'lf-splash' }, h('div', { class: 'lf-splash-logo', html: LIFO_MARK }), h('div', { class: 'lf-splash-bar' }, h('div', { class: 'lf-splash-fill' })));
  root.append(splash);
  const progress = (p: number) => ((splash.querySelector('.lf-splash-fill') as HTMLElement).style.width = `${p}%`);
  progress(15);

  const box = await DesktopBox.create();
  settings.attach(box.vfs);
  progress(70);

  const bus = new EventBus();
  settings.onChange(() => bus.emit('settings:change', {}));
  const registry = new AppRegistry();
  /** The Dock's pinned apps; the API pins and unpins in place. */
  const pinned = [...PINNED];
  const files = new FileOps(box, bus);
  const overlay = h('div', { id: 'lf-overlay' });

  // eslint-disable-next-line prefer-const
  let wm: WindowManager;
  // eslint-disable-next-line prefer-const
  let api: DesktopAPI;
  const ctx: AppContext = {
    box,
    eventBus: bus,
    get windowManager() {
      return wm;
    },
    get desktop() {
      return api;
    },
    appRegistry: registry,
    settings,
    files,
    open(path: string) {
      if (!box.vfs.exists(path)) return null;
      if (box.vfs.stat(path).type === 'directory') return registry.launch('finder', ctx, path);
      const app = registry.appsForFile(path)[0];
      return app ? registry.launch(app.id, ctx, path) : null;
    },
    launch(appId: string, arg?: string) {
      return registry.launch(appId, ctx, arg);
    },
  };
  // Apps are packages in the box (src/core/packages.ts): the system apps in /System/Applications,
  // installed ones in /Applications, all loaded the same way.
  const packages = new AppPackages({
    vfs: box.vfs,
    registry,
    bus,
    pinned,
    importModule: async (source) => {
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      try {
        return await import(/* @vite-ignore */ url);
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    fileUrl: (bytes, type) => URL.createObjectURL(new Blob([bytes as BlobPart], { type })),
    run: (line, cwd) => box.sandbox.commands.run(line, { cwd }).then((r) => ({ exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr })),
    registerCommand: (name, file) => box.registry.register(name, createLifoCommand(file, box.vfs)),
    registerCommandImpl: (name, command) => box.registry.register(name, command),
    hasCommand: (name) => box.registry.has(name),
    unregisterCommand: (name) => box.registry.unregister(name),
    context: () => ctx,
    quit: (id) => wm.quitApp(id, true),
    contentInstance,
  });
  // The system apps: their bundles in /System/Applications (written when they changed), loaded
  // from there like any app, before the Dock draws.
  provideSystemModules();
  registerInternalApps(registry);
  await packages.materializeSystem(BUNDLED_APPS.map(systemBundleFiles), SYSTEM_VERSION, (url) => fetch(url).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)));
  for (const def of await packages.loadSystem(SYSTEM_ORDER)) registry.register(def, { builtin: true });

  /** Menus added through the API, shown after the focused app's menus. */
  const extraMenus: MenuCategory[] = [];

  const desktop = new Desktop(root, { box, settings, files, open: (p) => ctx.open(p), launch: (id, arg) => ctx.launch(id, arg), blur: () => wm.blurAll() });
  wm = new WindowManager(bus, desktop.windowLayer, settings);

  // The open windows, saved in the box as they change and reopened at startup (core/session.ts).
  const session = new Session({ wm, registry, bus, context: () => ctx });
  const savedSession = session.attach(box.vfs);

  /** Close every window; without force, first ask each app that may refuse (unsaved changes), and close none if one does. */
  const closeAll = async (force: boolean): Promise<boolean> => {
    if (!force) {
      for (const w of wm.getAllWindows()) {
        if (!w.appInstance?.canClose || !wm.getWindow(w.state.id)) continue;
        wm.focusWindow(w.state.id);
        if (!(await w.appInstance.canClose())) return false;
      }
    }
    await Promise.all(wm.getAllWindows().map((w) => wm.closeWindow(w.state.id, true)));
    return true;
  };

  const menuModel = (): MenuModel => {
    const focused = wm.getFocusedWindow();
    const appId = focused?.state.appId ?? 'finder';
    const def = registry.get(appId) ?? registry.get('finder')!;
    const appMenus: MenuCategory[] = focused?.appInstance?.getMenus?.() ?? (focused ? [] : desktopFinderMenus());
    return {
      lifo: lifoMenu(),
      appName: def.name,
      appMenu: [
        { label: `About ${def.name}`, action: () => aboutApp(def.name, def.icon) },
        { separator: true, label: '' },
        { label: 'Settings…', shortcut: '⌥,', action: () => ctx.launch('settings') },
        { separator: true, label: '' },
        { label: `Hide ${def.name}`, disabled: !focused, action: () => wm.getWindowsByApp(appId).forEach((w) => void wm.minimizeWindow(w.state.id)) },
        { label: `Quit ${def.name}`, shortcut: '⌥Q', disabled: !wm.getWindowsByApp(appId).length, action: () => void wm.quitApp(appId) },
      ],
      categories: mergeMenus(appMenus, standardMenus(appId)),
    };
  };

  const lifoMenu = (): MenuEntry[] => [
    { label: 'About This Box', action: () => ctx.launch('about') },
    { separator: true, label: '' },
    { label: 'System Settings…', action: () => ctx.launch('settings') },
    { label: 'Activity Monitor', action: () => ctx.launch('activity') },
    { separator: true, label: '' },
    { label: 'Save Snapshot…', action: () => void downloadSnapshot() },
    { label: 'Restore Snapshot…', action: () => void restoreSnapshot() },
    { separator: true, label: '' },
    { label: 'Show All Windows', shortcut: 'F3', action: () => wm.toggleOverview() },
    { label: 'Restart Box…', action: () => void restart() },
  ];

  const desktopFinderMenus = (): MenuCategory[] => [
    {
      label: 'File',
      items: [
        { label: 'New Finder Window', shortcut: '⌥N', action: () => ctx.launch('finder') },
        { label: 'New Folder on Desktop', action: () => void files.newFolder(`${HOME}/Desktop`) },
      ],
    },
    {
      label: 'Go',
      items: [
        { label: 'Home', action: () => ctx.launch('finder', HOME) },
        { label: 'Desktop', action: () => ctx.launch('finder', `${HOME}/Desktop`) },
        { label: 'Projects', action: () => ctx.launch('finder', `${HOME}/Projects`) },
        { label: 'Lifo HD', action: () => ctx.launch('finder', '/') },
        { label: 'Trash', action: () => ctx.launch('finder', `${HOME}/.Trash`) },
      ],
    },
  ];

  const editCommand = (cmd: string) => () => {
    if (cmd === 'paste') {
      void navigator.clipboard?.readText().then((t) => document.execCommand('insertText', false, t)).catch(() => {});
      return;
    }
    document.execCommand(cmd);
  };

  const standardMenus = (appId: string): MenuCategory[] => {
    const focused = wm.getFocusedWindow();
    return [
      {
        label: 'File',
        items: [
          { label: 'New Window', shortcut: '⌥N', disabled: registry.get(appId)?.singleton, action: () => ctx.launch(appId) },
          { label: 'Close Window', shortcut: '⌥W', disabled: !focused, action: () => focused && void wm.closeWindow(focused.state.id) },
        ],
      },
      {
        label: 'Edit',
        items: [
          { label: 'Undo', shortcut: '⌘Z', action: editCommand('undo') },
          { label: 'Redo', shortcut: '⇧⌘Z', action: editCommand('redo') },
          { separator: true, label: '' },
          { label: 'Cut', shortcut: '⌘X', action: editCommand('cut') },
          { label: 'Copy', shortcut: '⌘C', action: editCommand('copy') },
          { label: 'Paste', shortcut: '⌘V', action: editCommand('paste') },
          { label: 'Select All', shortcut: '⌘A', action: editCommand('selectAll') },
        ],
      },
      {
        label: 'View',
        items: [
          { label: 'Enter Full Screen', action: () => void document.documentElement.requestFullscreen?.().catch(() => {}) },
          { label: 'Show All Windows', shortcut: 'F3', action: () => wm.toggleOverview() },
        ],
      },
      {
        label: 'Window',
        items: [
          { label: 'Minimize', shortcut: '⌥M', disabled: !focused, action: () => focused && void wm.minimizeWindow(focused.state.id) },
          { label: 'Zoom', disabled: !focused, action: () => focused && wm.zoom(focused.state.id) },
          { label: 'Bring All to Front', action: () => wm.activateApp(appId) },
          { separator: true, label: '' },
          ...wm.getAllWindows().map((w) => ({ label: w.state.title, checked: w === focused, action: () => wm.focusWindow(w.state.id) })),
        ],
      },
      {
        label: 'Help',
        items: [
          { label: 'Lifo Documentation', action: () => window.open('https://lifo.sh/docs', '_blank', 'noopener') },
          { label: 'Keyboard Shortcuts', action: () => ctx.launch('settings', 'keyboard') },
          { label: 'Welcome', action: () => ctx.open(`${HOME}/Desktop/Welcome.md`) },
        ],
      },
    ];
  };

  /** App menus first; File/Edit/View get the standard items after the app's own. */
  const mergeMenus = (app: MenuCategory[], std: MenuCategory[]): MenuCategory[] => {
    const out: MenuCategory[] = [];
    const appBy = new Map(app.map((c) => [c.label, c]));
    for (const s of std.filter((c) => ['File', 'Edit', 'View'].includes(c.label))) {
      const a = appBy.get(s.label);
      appBy.delete(s.label);
      if (!a) out.push(s);
      else {
        const extra = s.items.filter((i) => !a.items.some((x) => x.label === i.label));
        out.push({ label: s.label, items: extra.length ? [...a.items, { separator: true, label: '' }, ...extra] : a.items });
      }
    }
    out.push(...appBy.values());
    out.push(...extraMenus);
    out.push(...std.filter((c) => c.label === 'Window' || c.label === 'Help'));
    return out;
  };

  const aboutApp = (name: string, icon: string) => {
    infoDialog(name, h('div', { class: 'lf-about-app' }, h('div', { class: 'lf-about-app-icon', html: icon }), h('p', {}, `${name} for Lifo Desktop`), h('p', { class: 'lf-muted' }, 'Runs in this tab, on the same Lifo box as every other app.')));
  };

  // ─── Snapshots: the box, with the desktop's settings and windows in it (core/snapshot.ts) ───

  const snapshots = new DesktopSnapshots({
    exportSnapshot: (opts) => box.sandbox.exportSnapshot(opts),
    importSnapshot: (data) => box.sandbox.importSnapshot(data),
    settings,
    session,
    bus,
    closeAll,
    // The snapshot may hold other installed apps, or system apps from another desktop version.
    afterImport: async () => {
      await packages.materializeSystem(BUNDLED_APPS.map(systemBundleFiles), SYSTEM_VERSION, (url) => fetch(url).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)));
      const found = await packages.scan();
      for (const err of found.errors) console.warn('[desktop] an app in the snapshot could not load:', err);
    },
  });

  const downloadSnapshot = async () => {
    const choice = await choiceDialog(
      'Save a snapshot of this desktop?',
      'A .tar.gz of the box with the desktop in it: your files, settings, apps and open windows. node_modules and .cache folders are left out (npm install brings them back); Save Everything keeps them too.',
      [{ label: 'Cancel' }, { label: 'Save Everything' }, { label: 'Save', primary: true }],
    );
    if (choice !== 1 && choice !== 2) return;
    try {
      const bytes = await snapshots.save({ full: choice === 1 });
      download(snapshotFileName(), bytes, 'application/gzip');
    } catch (e) {
      infoDialog('The snapshot could not be saved', h('p', {}, String((e as Error)?.message ?? e)));
    }
  };

  const restoreSnapshot = async () => {
    const file = await pickFile('.gz,.tgz,application/gzip');
    if (!file) return;
    const ok = await confirmDialog(
      `Restore “${file.name}”?`,
      'The desktop comes back as it was when the snapshot was saved: its files, settings, apps and windows. Open windows close first. Files in the box with the same paths are replaced; other files stay.',
      'Restore',
    );
    if (!ok) return;
    try {
      const r = await api.snapshot.restore(file);
      notifications.show({ title: 'Snapshot restored', body: `${file.name}: ${r.windows.length} window${r.windows.length === 1 ? '' : 's'} back${r.waiting.length ? `, waiting for ${r.waiting.join(', ')}` : ''}.`, appId: 'finder' });
    } catch (e) {
      const refused = e instanceof DesktopError && e.code === 'refused';
      infoDialog(refused ? 'The snapshot was not restored' : 'The snapshot could not be restored', h('p', {}, String((e as Error)?.message ?? e)));
    }
  };

  const restart = async () => {
    const ok = await confirmDialog('Restart the box?', 'Running programs stop. Your files are kept.', 'Restart');
    if (ok) location.reload();
  };

  const menubar = new MenuBar(root, {
    bus,
    settings,
    model: menuModel,
    ports: () => box.ports(),
    openPort: (p) => ctx.launch('browser', String(p)),
    spotlight: () => spotlight.toggle(),
  });
  void menubar;

  new Dock(root, {
    bus,
    wm,
    registry,
    settings,
    ctx: () => ctx,
    pinned,
    trashCount: () => files.trashCount(),
    moveToTrash: (paths) => files.moveToTrash(paths),
    emptyTrash: () => void files.emptyTrash(),
  });

  const spotlight = new Spotlight(root, registry, box, (id, arg) => ctx.launch(id, arg), (p) => ctx.open(p));
  const switcher = new AppSwitcher(root, wm, registry);
  root.append(overlay);

  installShortcuts({
    spotlight: () => spotlight.toggle(),
    switcher: (back) => switcher.next(back),
    switcherActive: () => switcher.active,
    overview: () => wm.toggleOverview(),
    exitOverlays: () => {
      if (wm.overviewActive) {
        wm.exitOverview();
        return true;
      }
      if (switcher.active) {
        switcher.cancel();
        return true;
      }
      return false;
    },
    newWindow: () => {
      const id = wm.getFocusedWindow()?.state.appId ?? 'finder';
      ctx.launch(id === 'about' ? 'finder' : id);
    },
    newTab: () => {
      const f = wm.getFocusedWindow();
      if (!f || !newTerminalTab(f.appInstance)) ctx.launch('terminal');
    },
    closeWindow: () => {
      const f = wm.getFocusedWindow();
      if (f) void wm.closeWindow(f.state.id);
    },
    minimize: () => {
      const f = wm.getFocusedWindow();
      if (f) void wm.minimizeWindow(f.state.id);
    },
    quitApp: () => {
      const f = wm.getFocusedWindow();
      if (f) void wm.quitApp(f.state.appId);
    },
    settings: () => ctx.launch('settings'),
  });

  // ─── The public API, on the page and in the shell ───

  const notifications = new Notifications(root, bus, (appId) => registry.get(appId));
  const examples = new ExampleRunner({
    registry: new ExampleRegistry(),
    home: HOME,
    vfs: box.vfs,
    ports: () => box.ports(),
    // "Answers": a request to the server comes back (Vite's first page, Next's first compile), or 30 s pass.
    answers: (port, path) => box.sandbox.fetch(`http://localhost:${port}${path}`, { timeout: 30000 }).then(
      () => undefined,
      () => undefined,
    ),
    launch: (appId, arg) => ctx.launch(appId, arg),
    runInTerminal: (id, command, env) => runInTerminal(wm.getWindow(id)?.appInstance ?? null, command, env),
    isOpen: (id) => !!wm.getWindow(id),
    focus: (id) => wm.focusWindow(id),
    close: (id) => wm.closeWindow(id, true),
    place: (id, r) => wm.setWindowBounds(id, r),
    area: () => wm.area(),
    compact: () => wm.compact(),
    onWindowClose: (fn) => bus.on('window:close', ({ windowId }) => fn(windowId)),
    warmEsbuild: () => (esbuildWarm ??= warmEsbuild(box)),
  });
  examples.onChange((run) => bus.emit('example:change', { id: run.id, state: run.state, port: run.port }));
  api = createDesktopAPI({
    wm,
    registry,
    bus,
    launch: (appId, arg) => ctx.launch(appId, arg),
    openPath: (path) => ctx.open(path),
    exists: (path) => box.vfs.exists(path),
    home: HOME,
    webApp: async () => ((await firefoxSupport()).ok ? 'firefox' : 'browser'),
    appFromSpec,
    createPanel: (opts) => createPanel(ctx, opts),
    notify: (opts) => notifications.show(opts),
    pinned,
    addMenu(menu) {
      const cat: MenuCategory = { label: menu.label, items: menu.items.map((i: MenuItemSpec) => ({ ...i, label: i.separator ? '' : i.label })) };
      extraMenus.push(cat);
      bus.emit('menu:update', {});
      return () => {
        const i = extraMenus.indexOf(cat);
        if (i >= 0) extraMenus.splice(i, 1);
        bus.emit('menu:update', {});
      };
    },
    theme: () => settings.theme(),
    screen: () => ({ width: window.innerWidth, height: window.innerHeight }),
    packages,
    startup: {
      get: (def) => settings.opensAtLogin(def.id, !!def.launchAtStartup),
      set: (id, on) => settings.setOpensAtLogin(id, on),
    },
    examples,
    snapshots,
  });

  box.registry.register('desktop', createDesktopCommand(() => api));
  for (const def of registry.getAll()) if (def.source === 'builtin') packages.registerCommands(def);

  // For host pages (same origin) and agents driving the browser: window.lifo.desktop, plus an
  // event once it's there. Not over postMessage: any page that frames the desktop could drive it.
  const w = window as unknown as { lifo?: Record<string, unknown>; __lifoDesktop?: unknown };
  w.lifo = { ...(w.lifo ?? {}), desktop: api };
  // Exposed for debugging in development, and for tests that drive the desktop.
  w.__lifoDesktop = { box, wm, registry, ctx, settings, session, snapshots, api, examples, wallpapers: WALLPAPERS.map((x) => x.id) };

  progress(100);
  await new Promise((r) => setTimeout(r, 250));
  splash.classList.add('fade-out');
  setTimeout(() => splash.remove(), 500);

  // The apps in /Applications, and the ones installed into the box (before the login items, so
  // an installed app can open at startup too); then watch for npm installs from a Terminal.
  const found = await packages.scan().catch((e) => ({ errors: [String(e)] }));
  for (const err of found.errors) console.warn('[desktop] an installed app could not load:', err);
  packages.watch();
  w.__lifoDesktop = { ...(w.__lifoDesktop as object), packages };

  // The windows that were open last time, as macOS reopens them (System Settings > Login Items
  // turns that off). Then the login items: all of them when there was no session to reopen (a
  // first start), else only the ones the person switched on that aren't open already. In registry
  // order: Finder first, so the last one (Examples by default) is in front.
  const reopened = savedSession && settings.get('reopenWindows') ? session.reopen(savedSession) : null;
  const explicit = settings.get('openAtLogin');
  for (const def of registry.getAll()) {
    if (!settings.opensAtLogin(def.id, !!def.launchAtStartup)) continue;
    if (reopened && (explicit[def.id] !== true || wm.getWindowsByApp(def.id).length || reopened.waiting.some((s) => s.appId === def.id))) continue;
    registry.launch(def.id, ctx);
  }
  session.start();
  window.dispatchEvent(new CustomEvent('lifo:desktop-ready', { detail: api }));
}

boot().catch((e) => {
  console.error(e);
  const root = document.getElementById('desktop-root');
  if (root) root.innerHTML = `<div class="lf-boot-error">Lifo Desktop could not start: ${String((e as Error)?.message ?? e)}</div>`;
});
