import { describe, it, expect, beforeEach } from 'vitest';
import { fakeDesktop, type Fake } from './fakes';
import { DesktopError } from '../types';
import { normalizeWindowId, parsePixels, parseSize, parseUrlTarget, reservedAppId } from '../targets';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof DesktopError ? e.code : 'other';
  }
  return 'none';
};

describe('targets', () => {
  it('parses box servers, public URLs and bare domains', () => {
    expect(parseUrlTarget('localhost:3000')).toEqual({ kind: 'box', port: 3000, path: '/', text: 'localhost:3000' });
    expect(parseUrlTarget(':5173/app')).toEqual({ kind: 'box', port: 5173, path: '/app', text: 'localhost:5173/app' });
    expect(parseUrlTarget('http://127.0.0.1:8080/x')).toMatchObject({ kind: 'box', port: 8080, path: '/x' });
    expect(parseUrlTarget('https://example.com/a?b=1')).toEqual({ kind: 'web', url: 'https://example.com/a?b=1' });
    expect(parseUrlTarget('news.ycombinator.com')).toEqual({ kind: 'web', url: 'https://news.ycombinator.com' });
    expect(parseUrlTarget('terminal')).toBeNull();
    expect(parseUrlTarget('hello world')).toBeNull();
    expect(parseUrlTarget(':99999')).toBeNull();
  });

  it('normalizes window ids and parses numbers', () => {
    expect(normalizeWindowId('3')).toBe('w3');
    expect(normalizeWindowId('w3')).toBe('w3');
    expect(normalizeWindowId('terminal')).toBe('terminal');
    expect(parseSize('800x600')).toEqual({ width: 800, height: 600 });
    expect(parseSize('800×600')).toEqual({ width: 800, height: 600 });
    expect(parseSize('800')).toBeNull();
    expect(parsePixels('-40')).toBe(-40);
    expect(parsePixels('12.6')).toBe(13);
    expect(parsePixels('ten')).toBeNull();
    expect(reservedAppId('w12')).toBe(true);
    expect(reservedAppId('focused')).toBe(true);
    expect(reservedAppId('notes')).toBe(false);
  });
});

describe('DesktopAPI windows', () => {
  let f: Fake;
  beforeEach(() => {
    f = fakeDesktop();
    f.wm.open('finder', 'Home');
    f.wm.open('terminal', 'user@lifo: ~');
    f.wm.open('terminal', 'user@lifo: ~/Projects');
  });

  it('lists windows frontmost first, with app names and focus', () => {
    const list = f.api.windows.list();
    expect(list.map((w) => w.id)).toEqual(['w3', 'w2', 'w1']);
    expect(list[0]).toMatchObject({ id: 'w3', appId: 'terminal', appName: 'Terminal', focused: true, minimized: false });
    expect(list[1].focused).toBe(false);
    expect(f.api.windows.list({ appId: 'finder' }).map((w) => w.id)).toEqual(['w1']);
  });

  it('resolves window ids, bare numbers, "focused" and app ids', () => {
    expect(f.api.windows.get('w1')?.title).toBe('Home');
    expect(f.api.windows.get('2')?.id).toBe('w2');
    expect(f.api.windows.get('focused')?.id).toBe('w3');
    f.api.windows.focus('w2');
    expect(f.api.windows.get('terminal')?.id).toBe('w2'); // the app's frontmost window
    expect(f.api.windows.get('Finder')?.id).toBe('w1'); // by name too
    expect(f.api.windows.get('nope')).toBeNull();
    expect(code(() => f.api.windows.focus('nope'))).toBe('not_found');
    expect(code(() => f.api.windows.focus('textedit'))).toBe('not_found'); // no window
    expect(code(() => f.api.windows.focus(''))).toBe('invalid');
  });

  it('moves, resizes and sets bounds, refusing non-numbers', () => {
    expect(f.api.windows.move('w1', 10, 50)).toMatchObject({ x: 10, y: 50, width: 600 });
    expect(f.api.windows.resize('w1', 800, 500)).toMatchObject({ x: 10, width: 800, height: 500 });
    expect(f.api.windows.setBounds('w1', { y: 90 })).toMatchObject({ y: 90, width: 800 });
    expect(code(() => f.api.windows.move('w1', NaN, 2))).toBe('invalid');
    expect(code(() => f.api.windows.setBounds('w1', {}))).toBe('invalid');
  });

  it('minimizes, maximizes, restores and snaps', async () => {
    expect((await f.api.windows.minimize('w3')).minimized).toBe(true);
    expect(f.api.windows.focused()).toBeNull();
    expect(f.api.windows.restore('w3')).toMatchObject({ minimized: false, focused: true });
    expect(f.api.windows.maximize('w3')).toMatchObject({ maximized: true, y: 28, width: 1280 });
    expect(f.api.windows.restore('w3').maximized).toBe(false);
    f.api.windows.snap('w1', 'left');
    expect(f.wm.snaps).toEqual([['w1', 'left']]);
    expect(code(() => f.api.windows.snap('w1', 'diagonal' as never))).toBe('invalid');
  });

  it('closes windows unless the app refuses, then only with force', async () => {
    f.wm.wins[0].refuseClose = true;
    expect(await f.api.windows.close('w1')).toBe(false);
    expect(f.api.windows.get('w1')).not.toBeNull();
    expect(await f.api.windows.close('w1', { force: true })).toBe(true);
    expect(f.api.windows.get('w1')).toBeNull();
  });

  it('sets titles and creates panel windows', () => {
    expect(f.api.windows.setTitle('w2', 'build').title).toBe('build');
    expect(f.api.windows.create({ title: 'Report', html: '<h1>hi</h1>' })).toMatchObject({ appId: 'panel', title: 'Report' });
    expect(code(() => f.api.windows.create({ title: 'x' }))).toBe('invalid');
    expect(code(() => f.api.windows.create({ title: 'x', html: 'a', url: 'b' }))).toBe('invalid');
  });

  it('reports the screen and work area', () => {
    expect(f.api.info()).toMatchObject({ version: 1, screen: { width: 1280, height: 812 }, workArea: { y: 28 }, focused: 'w3', windows: 3, theme: 'dark' });
  });
});

describe('DesktopAPI apps and open', () => {
  let f: Fake;
  beforeEach(() => (f = fakeDesktop()));

  it('lists apps (hidden ones on request) with pins and window counts', () => {
    f.wm.open('terminal');
    const apps = f.api.apps.list();
    expect(apps.map((a) => a.id)).not.toContain('about');
    expect(f.api.apps.list({ all: true }).map((a) => a.id)).toContain('about');
    expect(apps.find((a) => a.id === 'terminal')).toMatchObject({ windows: 1, pinned: true, builtin: true });
    expect(apps.find((a) => a.id === 'settings')).toMatchObject({ pinned: false, singleton: true });
  });

  it('launches by id or name and returns the window', () => {
    expect(f.api.apps.launch('TextEdit', '/home/user/notes.md')).toMatchObject({ appId: 'textedit' });
    expect(f.launches.at(-1)).toEqual(['textedit', '/home/user/notes.md']);
    expect(code(() => f.api.apps.launch('photoshop'))).toBe('not_found');
  });

  it('opens apps, paths and URLs', async () => {
    expect((await f.api.open('terminal', '/home/user/Projects')).appId).toBe('terminal');
    expect(f.launches.at(-1)).toEqual(['terminal', '/home/user/Projects']);

    expect((await f.api.open('~/notes.md')).appId).toBe('textedit');
    expect(f.opened).toEqual(['/home/user/notes.md']);
    await expect(f.api.open('/nope.txt')).rejects.toMatchObject({ code: 'not_found' });

    await f.api.open('localhost:3000');
    expect(f.launches.at(-1)).toEqual(['browser', 'localhost:3000']);

    await f.api.open('example.com');
    expect(f.launches.at(-1)).toEqual(['firefox', 'https://example.com']);
    f.setWebApp('browser'); // Firefox can't run here
    await f.api.open('https://example.org/');
    expect(f.launches.at(-1)).toEqual(['browser', 'https://example.org/']);

    await expect(f.api.open('not a thing')).rejects.toMatchObject({ code: 'not_found' });
    await expect(f.api.open('')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('registers apps from a spec, pins them, and removes them again', async () => {
    const seen: string[] = [];
    f.api.on('app:register', (e) => seen.push(`+${e.appId}`));
    f.api.on('app:unregister', (e) => seen.push(`-${e.appId}`));
    const info = f.api.apps.register({ id: 'notes', name: 'Notes', url: 'localhost:3000/{arg}', icon: '📝', pin: true });
    expect(info).toMatchObject({ id: 'notes', name: 'Notes', builtin: false, pinned: true });
    expect(f.registry.get('notes')?.icon).toContain('<svg');
    expect(f.api.dock.pinned().at(-1)).toBe('notes');

    f.api.apps.launch('notes');
    expect(f.api.apps.get('notes')?.windows).toBe(1);
    expect(await f.api.apps.unregister('notes')).toBe(true);
    expect(f.api.apps.get('notes')).toBeNull();
    expect(f.api.windows.list({ appId: 'notes' })).toEqual([]);
    expect(f.api.dock.pinned()).not.toContain('notes');
    expect(seen).toEqual(['+notes', '-notes']);
    expect(await f.api.apps.unregister('notes')).toBe(false);
  });

  it('refuses bad, reserved and built-in app ids, and specs without content', async () => {
    expect(code(() => f.api.apps.register({ id: 'My App', name: 'x', html: '' }))).toBe('invalid');
    expect(code(() => f.api.apps.register({ id: 'w3', name: 'x', html: '' }))).toBe('invalid');
    expect(code(() => f.api.apps.register({ id: 'terminal', name: 'x', html: '' }))).toBe('refused');
    expect(code(() => f.api.apps.register({ id: 'ok', name: 'x' }))).toBe('invalid');
    expect(code(() => f.api.apps.register({ id: 'ok', name: '', html: 'x' }))).toBe('invalid');
    await expect(f.api.apps.unregister('finder')).rejects.toMatchObject({ code: 'refused' });
  });

  it('accepts a full AppDefinition', () => {
    const info = f.api.apps.register({ id: 'clock', name: 'Clock', icon: '<svg/>', createInstance: () => ({}) as never });
    expect(info.id).toBe('clock');
  });

  it('quits apps', async () => {
    f.wm.open('terminal');
    f.wm.open('terminal');
    expect(await f.api.apps.quit('terminal')).toBe(true);
    expect(f.api.windows.list()).toEqual([]);
  });
});

describe('DesktopAPI notify, dock, menu, events', () => {
  let f: Fake;
  beforeEach(() => (f = fakeDesktop()));

  it('notifies with a body or options', () => {
    expect(f.api.notify('Build done').id).toBe('n1');
    f.api.notify({ title: 'Tests', body: '42 passed', timeout: 0 });
    expect(f.notes).toEqual([{ body: 'Build done' }, { title: 'Tests', body: '42 passed', timeout: 0 }]);
    expect(code(() => f.api.notify('  '))).toBe('invalid');
    expect(code(() => f.api.notify({ body: 'x', timeout: -1 }))).toBe('invalid');
  });

  it('pins, moves and unpins Dock apps, keeping Finder', () => {
    let dockChanges = 0;
    f.api.on('dock:change', () => dockChanges++);
    expect(f.api.dock.pin('settings')).toEqual(['finder', 'terminal', 'browser', 'firefox', 'textedit', 'settings']);
    expect(f.api.dock.pin('firefox', 1)).toEqual(['finder', 'firefox', 'terminal', 'browser', 'textedit', 'settings']);
    expect(f.api.dock.unpin('browser')).not.toContain('browser');
    expect(code(() => f.api.dock.unpin('finder'))).toBe('refused');
    expect(code(() => f.api.dock.unpin('browser'))).toBe('not_found');
    expect(code(() => f.api.dock.pin('nope'))).toBe('not_found');
    expect(dockChanges).toBe(3);
  });

  it('adds menus', () => {
    const remove = f.api.menu.add({ label: 'Tools', items: [{ label: 'Run', action: () => {} }] });
    expect(f.menus).toEqual(['Tools']);
    remove();
    expect(f.menus).toEqual([]);
  });

  it('delivers bus events to subscribers and refuses unknown ones', () => {
    const got: unknown[] = [];
    const off = f.api.on('window:open', (e) => got.push(e));
    f.wm.open('terminal');
    off();
    f.wm.open('terminal');
    expect(got).toEqual([{ windowId: 'w1', appId: 'terminal' }]);
    expect(f.api.events).toContain('window:move');
    expect(code(() => f.api.on('window:explode' as never, () => {}))).toBe('invalid');
  });

  it('reports and changes which apps open at startup (login items)', () => {
    expect(f.api.apps.get('finder')!.launchAtStartup).toBe(true);
    expect(f.api.apps.get('terminal')!.launchAtStartup).toBe(false);
    expect(f.api.apps.setLaunchAtStartup('finder', false).launchAtStartup).toBe(false);
    expect(f.api.apps.setLaunchAtStartup('Terminal', true).launchAtStartup).toBe(true);
    expect(f.api.apps.list().filter((a) => a.launchAtStartup).map((a) => a.id)).toEqual(['terminal']);
    expect(() => f.api.apps.setLaunchAtStartup('nope', true)).toThrow(DesktopError);
    expect(() => f.api.apps.setLaunchAtStartup('finder', 'yes' as unknown as boolean)).toThrow('true or false');
  });
  it('saves and restores snapshots through the desktop, taking bytes, an ArrayBuffer or a Blob', async () => {
    const bytes = await f.api.snapshot.save();
    expect(bytes[0]).toBe(0x1f);
    expect(f.snapshotCalls.at(-1)).toEqual(['save', { full: false }]);
    await f.api.snapshot.save({ full: true, exclude: ['.git'] });
    expect(f.snapshotCalls.at(-1)).toEqual(['save', { full: true, exclude: ['.git'] }]);
    await expect(f.api.snapshot.save({ exclude: 'node_modules' as unknown as string[] })).rejects.toMatchObject({ code: 'invalid' });

    f.wm.open('textedit', 'notes.md');
    for (const data of [bytes, bytes.buffer as ArrayBuffer, new Blob([bytes as BlobPart])]) {
      const r = await f.api.snapshot.restore(data);
      expect(r.savedAt).toBe('2026-11-30T10:00:00.000Z');
      expect(r.windows.map((w) => w.appId)).toEqual(['terminal', 'finder']); // frontmost first
      expect(r.waiting).toEqual(['clock']);
      expect(f.api.windows.list().map((w) => w.appId)).toEqual(['terminal', 'finder']);
    }
    expect(f.snapshotCalls.at(-1)).toEqual(['restore', 32, { force: false }]);
    await expect(f.api.snapshot.restore('nope' as unknown as Uint8Array)).rejects.toMatchObject({ code: 'invalid' });
  });
});
