// Desktop state in the box, end to end, without a page: the real preferences (Settings), session
// (Session) and snapshots (DesktopSnapshots) over a real Lifo VFS and its tar.gz snapshots, with
// the test window manager from the API tests. Change settings, open windows, save a snapshot,
// reset (a new box in a new browser), restore it: the same settings and windows come back.

import { describe, it, expect } from 'vitest';
import { VFS, exportVfsSnapshot, importVfsSnapshot, readSnapshotMetadata } from '@lifo-sh/core';
import { AppRegistry } from '../AppRegistry';
import { EventBus } from '../EventBus';
import { Settings, PREFERENCES_PATH, LEGACY_KEYS } from '../settings';
import { Session, SESSION_PATH } from '../session';
import { BoxJsonFile, type KeyValueStorage } from '../boxfile';
import { DesktopSnapshots, SNAPSHOT_EXCLUDE } from '../snapshot';
import { FakeWM } from '../../api/__tests__/fakes';
import type { AppContext, AppDefinition, AppInstance } from '../../types';

/** localStorage for one "browser". */
class MemoryStorage implements KeyValueStorage {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

/** Storage that throws on every call, like a private window with storage blocked. */
const BLOCKED: KeyValueStorage = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('SecurityError');
  },
  removeItem: () => {
    throw new Error('SecurityError');
  },
};

/**
 * Apps like the system ones, as far as the session goes: each instance keeps a "place" (the folder
 * a Finder window shows, a Terminal's directory), starting from its argument, and saves and
 * restores it. "plain" implements neither, so it's reopened with its argument alone.
 */
interface PlaceInstance extends AppInstance {
  place: string | null;
  restoredWith?: unknown;
}
function placeApp(id: string, extra: Partial<AppDefinition> = {}, stateful = true): AppDefinition {
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    icon: '<svg/>',
    ...extra,
    createInstance: (_ctx, arg) => {
      const inst: PlaceInstance = {
        appId: id,
        place: arg ?? null,
        mount() {},
        unmount() {},
        getTitle: () => id,
      };
      if (stateful) {
        inst.saveState = () => ({ place: inst.place });
        inst.restoreState = (state) => {
          inst.restoredWith = state;
          inst.place = (state as { place?: string } | undefined)?.place ?? inst.place;
        };
      }
      return inst;
    },
  };
}

function box(): VFS {
  const vfs = new VFS();
  for (const d of ['/home/user/Documents', '/home/user/Projects/app/node_modules/react', '/home/user/.cache/npm', '/Applications']) vfs.mkdir(d, { recursive: true });
  return vfs;
}

/** One desktop on one box, in one browser (its storage). */
function desktop(vfs: VFS, storage: KeyValueStorage, apps = ['finder', 'terminal', 'code', 'settings', 'plain']) {
  const bus = new EventBus();
  const registry = new AppRegistry();
  const defs: Record<string, AppDefinition> = {
    finder: placeApp('finder'),
    terminal: placeApp('terminal'),
    code: placeApp('code', { singleton: true }),
    settings: placeApp('settings', { singleton: true }),
    plain: placeApp('plain', {}, false),
    clock: placeApp('clock'),
  };
  for (const id of apps) registry.register(defs[id], { builtin: true });
  const wm = new FakeWM(bus);
  const ctx = {} as AppContext;
  const settings = new Settings({ storage });
  settings.attach(vfs);
  const session = new Session({ wm, registry, bus, context: () => ctx, storage, pollMs: 0, debounceMs: 0 });
  const saved = session.attach(vfs);
  // As main.ts: without force, every app is asked first, and none closes if one refuses.
  const closeAll = async (force: boolean) => {
    if (!force && wm.getAllWindows().some((w) => (w as { refuseClose?: boolean }).refuseClose)) return false;
    for (const w of wm.getAllWindows()) await wm.closeWindow(w.state.id, true);
    return true;
  };
  const snapshots = new DesktopSnapshots({
    exportSnapshot: (opts) => exportVfsSnapshot(vfs, { ...opts, metadata: { cwd: '/home/user' } }),
    importSnapshot: (data) => importVfsSnapshot(vfs, data),
    settings,
    session,
    bus,
    closeAll,
  });
  /** registry.launch, over the fake window manager. */
  const launch = (appId: string, arg?: string) => {
    const def = registry.get(appId)!;
    return wm.open(appId, def.name, { instance: def.createInstance(ctx, arg), ...(arg !== undefined && { arg }) });
  };
  return { vfs, bus, registry, wm, settings, session, saved, snapshots, launch, storage };
}

/** What should come back: each window's app, argument, bounds, state and app state, back to front. */
const layout = (wm: FakeWM) =>
  wm
    .getAllWindows()
    .sort((a, b) => a.state.zIndex - b.state.zIndex)
    .map((w) => ({
      appId: w.state.appId,
      arg: w.state.arg,
      bounds: { x: w.state.x, y: w.state.y, width: w.state.width, height: w.state.height },
      focused: wm.focusedId === w.state.id,
      minimized: w.state.minimized,
      maximized: w.state.maximized,
      place: (w.appInstance as PlaceInstance | null)?.place ?? null,
    }));

describe('desktop snapshots', () => {
  it('bring back the settings and the windows, in a new box in a new browser', async () => {
    const a = desktop(box(), new MemoryStorage());
    expect(a.saved).toBeNull(); // a first start

    // Settings, an app preference and a remembered window size.
    a.settings.set('appearance', 'light');
    a.settings.set('wallpaper', 'horizon');
    a.settings.set('dockSize', 64);
    a.settings.setOpensAtLogin('terminal', true);
    a.settings.setAppPref('finder', 'view', 'list');
    a.settings.rememberBounds('terminal', { x: 10, y: 40, width: 640, height: 400 });

    // Windows: a Finder that moved on from where it opened, a Terminal, a maximized Code, a
    // minimized Settings, an app without saveState, and the Terminal in front with focus.
    const finder = a.launch('finder', '/home/user/Projects');
    a.wm.setWindowBounds(finder.state.id, { x: 20, y: 50, width: 700, height: 420 });
    (finder.appInstance as PlaceInstance).place = '/home/user/Documents';
    const term = a.launch('terminal', '/home/user/Projects/app');
    a.wm.setWindowBounds(term.state.id, { x: 600, y: 80, width: 640, height: 380 });
    const code = a.launch('code', '/home/user/Projects/app/index.js');
    a.wm.setWindowBounds(code.state.id, { x: 100, y: 120, width: 900, height: 600 });
    a.wm.maximizeWindow(code.state.id);
    const settingsWin = a.launch('settings', 'dock');
    await a.wm.minimizeWindow(settingsWin.state.id);
    a.launch('plain', 'hello');
    a.wm.focusWindow(term.state.id);

    const before = layout(a.wm);
    const prefsBefore = a.settings.snapshot();
    a.vfs.writeFile('/home/user/Documents/notes.md', '# notes\n');
    a.vfs.writeFile('/home/user/Projects/app/node_modules/react/index.js', 'module.exports = {}');
    a.vfs.writeFile('/home/user/.cache/npm/blob', 'x'.repeat(1000));

    const bytes = await a.snapshots.save();
    expect(bytes[0]).toBe(0x1f);
    expect((await readSnapshotMetadata(bytes))?.cwd).toBe('/home/user');

    // Reset: a new box, in a new browser. Defaults, no session; a stray window open.
    const b = desktop(box(), new MemoryStorage());
    expect(b.settings.get('wallpaper')).toBe('lifo-night');
    expect(b.saved).toBeNull();
    b.launch('terminal', '/');

    const r = await b.snapshots.restore(bytes);
    expect(r.savedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(r.waiting).toEqual([]);
    expect(r.opened).toHaveLength(5);

    // The same settings...
    expect(b.settings.snapshot()).toEqual(prefsBefore);
    expect(b.settings.get('appearance')).toBe('light');
    expect(b.settings.theme()).toBe('light');
    expect(b.settings.appPref('finder', 'view', 'icons')).toBe('list');
    expect(b.settings.boundsFor('terminal')).toEqual({ x: 10, y: 40, width: 640, height: 400 });
    expect(b.settings.opensAtLogin('terminal')).toBe(true);

    // ...the same windows, in the same order, with the same focus, state and app state...
    expect(layout(b.wm)).toEqual(before);
    const restoredFinder = b.wm.getWindowsByApp('finder')[0].appInstance as PlaceInstance;
    expect(restoredFinder.restoredWith).toEqual({ place: '/home/user/Documents' });
    expect(b.wm.getWindowsByApp('code')[0].normalBounds()).toEqual({ x: 100, y: 120, width: 900, height: 600 }); // where it un-maximizes to
    expect(b.wm.getWindowsByApp('plain')[0].state.arg).toBe('hello'); // no saveState: its argument

    // ...and the files, without node_modules and .cache.
    expect(b.vfs.readFileString('/home/user/Documents/notes.md')).toBe('# notes\n');
    expect(b.vfs.exists('/home/user/Projects/app/node_modules/react/index.js')).toBe(false);
    expect(b.vfs.exists('/home/user/.cache/npm/blob')).toBe(false);

    // A reload of desktop B (same box, same browser) reopens the same.
    const reload = desktop(b.vfs, b.storage);
    expect(reload.saved).not.toBeNull();
    reload.session.reopen(reload.saved!);
    expect(layout(reload.wm)).toEqual(before);
  });

  it('restore over a changed desktop puts it back', async () => {
    const a = desktop(box(), new MemoryStorage());
    a.settings.set('wallpaper', 'meadow');
    a.launch('finder', '/home/user');
    a.launch('terminal', '/home/user/Projects');
    const before = layout(a.wm);
    const bytes = await a.snapshots.save();

    a.settings.set('wallpaper', 'graphite');
    a.settings.set('reopenWindows', false);
    for (const w of a.wm.getAllWindows()) await a.wm.closeWindow(w.state.id, true);
    a.launch('settings', 'about');

    await a.snapshots.restore(bytes);
    expect(a.settings.get('wallpaper')).toBe('meadow');
    expect(a.settings.get('reopenWindows')).toBe(true);
    expect(layout(a.wm)).toEqual(before);
  });

  it('keeps node_modules and caches with full, and leaves out what exclude names', async () => {
    const a = desktop(box(), new MemoryStorage());
    a.vfs.writeFile('/home/user/Projects/app/node_modules/react/index.js', 'module.exports = {}');
    a.vfs.writeFile('/home/user/.cache/npm/blob', 'x');
    a.vfs.mkdir('/home/user/Projects/app/.git', { recursive: true });
    a.vfs.writeFile('/home/user/Projects/app/.git/HEAD', 'ref');
    expect(SNAPSHOT_EXCLUDE).toEqual(['node_modules', '.cache']);
    const into = async (bytes: Uint8Array) => {
      const b = desktop(box(), new MemoryStorage());
      b.vfs.rmdirRecursive('/home/user/Projects/app');
      b.vfs.rmdirRecursive('/home/user/.cache');
      await b.snapshots.restore(bytes);
      return (p: string) => b.vfs.exists(p);
    };
    const full = await into(await a.snapshots.save({ full: true }));
    expect(full('/home/user/Projects/app/node_modules/react/index.js')).toBe(true);
    expect(full('/home/user/.cache/npm/blob')).toBe(true);
    const noGit = await into(await a.snapshots.save({ exclude: ['.git'] }));
    expect(noGit('/home/user/Projects/app/.git/HEAD')).toBe(false);
    expect(noGit('/home/user/Projects/app/node_modules/react/index.js')).toBe(true);
    await expect(a.snapshots.save({ exclude: ['a/b'] })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('opens the windows of an app that is not there yet when it is registered', async () => {
    const a = desktop(box(), new MemoryStorage(), ['finder', 'clock']);
    a.launch('finder', '/home/user');
    a.launch('clock', 'clock://alarm');
    const bytes = await a.snapshots.save();

    const b = desktop(box(), new MemoryStorage(), ['finder']);
    b.session.start();
    const r = await b.snapshots.restore(bytes);
    expect(r.opened.map((w) => w.state.appId)).toEqual(['finder']);
    expect(r.waiting.map((w) => w.appId)).toEqual(['clock']);
    // Still in the session while it waits (a reload before the app comes back keeps it).
    expect(b.session.capture().windows.map((w) => w.appId)).toEqual(['clock', 'finder']);
    // Not while a restore is under way (it replaces the waiting windows)...
    b.session.pause();
    b.registry.register(placeApp('clock'));
    b.bus.emit('app:register', { appId: 'clock' });
    expect(b.wm.getWindowsByApp('clock')).toHaveLength(0);
    b.session.resume();
    // ...but when the app is registered.
    b.bus.emit('app:register', { appId: 'clock' });
    const clock = b.wm.getWindowsByApp('clock')[0];
    expect(clock.state.arg).toBe('clock://alarm');
    expect((clock.appInstance as PlaceInstance).restoredWith).toEqual({ place: 'clock://alarm' });
    b.session.stop();
  });

  it('refuses to restore when an app keeps a window open, and changes nothing', async () => {
    const a = desktop(box(), new MemoryStorage());
    a.launch('finder', '/home/user');
    const bytes = await a.snapshots.save();
    a.settings.set('wallpaper', 'dune');
    const t = a.launch('terminal', '/home/user');
    (t as { refuseClose?: boolean }).refuseClose = true;
    await expect(a.snapshots.restore(bytes)).rejects.toMatchObject({ code: 'refused' });
    expect(a.settings.get('wallpaper')).toBe('dune');
    expect(a.wm.getAllWindows().map((w) => w.state.appId)).toEqual(['finder', 'terminal']);
    // force closes it anyway.
    await a.snapshots.restore(bytes, { force: true });
    expect(a.settings.get('wallpaper')).toBe('lifo-night');
    expect(a.wm.getAllWindows().map((w) => w.state.appId)).toEqual(['finder']);
  });

  it('rejects what is not a snapshot before closing anything, and survives a broken one', async () => {
    const a = desktop(box(), new MemoryStorage());
    a.launch('finder', '/home/user');
    await expect(a.snapshots.restore(new TextEncoder().encode('not a tarball at all, really'))).rejects.toMatchObject({ code: 'invalid' });
    expect(a.wm.getAllWindows()).toHaveLength(1);
    // gzip's magic number, then garbage: the windows close, the import fails, and they come back.
    const broken = new Uint8Array([0x1f, 0x8b, 8, 0, ...new Array(40).fill(7)]);
    await expect(a.snapshots.restore(broken)).rejects.toMatchObject({ code: 'invalid' });
    expect(a.wm.getAllWindows().map((w) => w.state.appId)).toEqual(['finder']);
  });
});

describe('the session', () => {
  it('saves what apps return from saveState, skips panels, and survives a saveState that throws', () => {
    const d = desktop(box(), new MemoryStorage());
    d.launch('finder', '/home/user');
    d.wm.open('panel', 'Report');
    const bad = d.launch('terminal', '/');
    bad.appInstance!.saveState = () => {
      throw new Error('boom');
    };
    const odd = d.launch('plain');
    odd.appInstance!.saveState = () => ({ fn: () => 1, n: 1n });
    const s = d.session.capture();
    expect(s.windows.map((w) => w.appId)).toEqual(['finder', 'terminal', 'plain']);
    expect(s.windows[0].state).toEqual({ place: '/home/user' });
    expect(s.windows[1].state).toBeUndefined();
    expect(s.windows[2].state).toBeUndefined(); // not JSON: left out
    expect(s.windows[2].focused).toBe(true);
    expect(d.session.save()).toBe(true);
    expect(d.session.save()).toBe(false); // unchanged: not written again
    expect(JSON.parse(d.vfs.readFileString(SESSION_PATH)).windows).toHaveLength(3);
  });

  it('saves after window events, and not while paused', async () => {
    const d = desktop(box(), new MemoryStorage());
    d.session.start();
    d.launch('finder', '/home/user');
    await new Promise((r) => setTimeout(r, 5));
    expect(JSON.parse(d.vfs.readFileString(SESSION_PATH)).windows).toHaveLength(1);
    d.session.pause();
    d.launch('terminal', '/');
    await new Promise((r) => setTimeout(r, 5));
    expect(JSON.parse(d.vfs.readFileString(SESSION_PATH)).windows).toHaveLength(1);
    d.session.resume();
    d.session.stop();
  });
});

describe('preferences in the box', () => {
  it('move what an older desktop kept in localStorage into the file, once', () => {
    const storage = new MemoryStorage();
    storage.setItem(LEGACY_KEYS.settings, JSON.stringify({ appearance: 'light', wallpaper: 'dune', dockSize: 60, bogus: 1 }));
    storage.setItem(LEGACY_KEYS.bounds, JSON.stringify({ terminal: { x: 1, y: 2, width: 300, height: 200 }, bad: { x: 'no' } }));
    storage.setItem(LEGACY_KEYS.finderView, 'list');
    const vfs = box();
    const s = new Settings({ storage });
    expect(s.theme()).toBe('light'); // before the box: from what the older desktop kept
    s.attach(vfs);
    const file = JSON.parse(vfs.readFileString(PREFERENCES_PATH));
    expect(file).toMatchObject({ version: 1, appearance: 'light', wallpaper: 'dune', dockSize: 60, windowBounds: { terminal: { x: 1, y: 2, width: 300, height: 200 } }, apps: { finder: { view: 'list' } } });
    expect(file.bogus).toBeUndefined();
    expect(file.windowBounds.bad).toBeUndefined();
    expect(Object.values(LEGACY_KEYS).map((k) => storage.getItem(k))).toEqual([null, null, null]);
    // The next start reads the file.
    const again = new Settings({ storage });
    again.attach(vfs);
    expect(again.get('wallpaper')).toBe('dune');
  });

  it('use the file over the cache, unless the cache is a later edit of that file', () => {
    const storage = new MemoryStorage();
    const vfs = box();
    const s = new Settings({ storage });
    s.attach(vfs);
    s.set('wallpaper', 'horizon');
    const flushed = vfs.readFileString(PREFERENCES_PATH); // what reached IndexedDB
    s.set('wallpaper', 'lagoon'); // made just before the tab closed: only the cache has it for sure
    vfs.writeFile(PREFERENCES_PATH, flushed);
    const next = new Settings({ storage });
    expect(next.get('wallpaper')).toBe('lagoon'); // the splash screen, from the cache
    next.attach(vfs);
    expect(next.get('wallpaper')).toBe('lagoon');
    expect(JSON.parse(vfs.readFileString(PREFERENCES_PATH)).wallpaper).toBe('lagoon'); // written back

    // A file from elsewhere (a snapshot restored by other means, another browser): it wins.
    vfs.writeFile(PREFERENCES_PATH, JSON.stringify({ version: 1, rev: 'from-elsewhere', wallpaper: 'graphite' }));
    const third = new Settings({ storage });
    third.attach(vfs);
    expect(third.get('wallpaper')).toBe('graphite');
    expect(third.get('dockSize')).toBe(50); // what the file doesn't say: the default

    // A file edited by hand without a revision, or broken JSON.
    vfs.writeFile(PREFERENCES_PATH, JSON.stringify({ wallpaper: 'meadow', dockSize: 'big' }));
    const fourth = new Settings({ storage: new MemoryStorage() });
    fourth.attach(vfs);
    expect([fourth.get('wallpaper'), fourth.get('dockSize')]).toEqual(['meadow', 50]);
  });

  it('work without localStorage (blocked or throwing): the file alone', () => {
    const vfs = box();
    const s = new Settings({ storage: BLOCKED });
    expect(s.get('wallpaper')).toBe('lifo-night');
    s.attach(vfs);
    s.set('wallpaper', 'dune');
    s.setAppPref('finder', 'view', 'list');
    const next = new Settings({ storage: BLOCKED });
    next.attach(vfs);
    expect(next.get('wallpaper')).toBe('dune');
    expect(next.appPref('finder', 'view', 'icons')).toBe('list');
  });

  it('BoxJsonFile writes the file once attached, and the cache always', () => {
    const storage = new MemoryStorage();
    const f = new BoxJsonFile<{ n: number }>('/home/user/Library/x/y.json', 'k', storage);
    f.write({ n: 1 }); // before the box: the cache only
    expect(f.cached()).toEqual({ n: 1 });
    const vfs = box();
    expect(f.attach(vfs)).toEqual({ n: 1 }); // no file yet: the cache, written to it
    expect(JSON.parse(vfs.readFileString('/home/user/Library/x/y.json'))).toMatchObject({ version: 1, n: 1 });
    expect(new BoxJsonFile('/nope.json', 'other', storage).attach(vfs)).toBeNull();
  });
});
