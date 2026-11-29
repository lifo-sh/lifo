import { describe, it, expect, beforeEach } from 'vitest';
import { commandContext, fakeDesktop, type Fake } from './fakes';
import { createDesktopCommand, parseArgs, UsageError } from '../command';

async function run(f: Fake, args: string[], signal?: AbortSignal) {
  const c = commandContext(f, args, signal);
  const code = await createDesktopCommand(() => f.api)(c.ctx);
  return { code, out: c.stdout(), err: c.stderr() };
}

describe('parseArgs', () => {
  it('takes flags anywhere, values with a space or =, and negative numbers as positionals', () => {
    const p = parseArgs(['move', 'w1', '-40', '--json', '60']);
    expect(p.pos).toEqual(['move', 'w1', '-40', '60']);
    expect(p.flags.get('json')).toBe(true);
    expect(parseArgs(['notify', '--title', 'Build', 'done']).flags.get('title')).toBe('Build');
    expect(parseArgs(['notify', '--title=Build', 'done']).pos).toEqual(['notify', 'done']);
    expect(parseArgs(['title', 'w1', '--', '--json']).pos).toEqual(['title', 'w1', '--json']);
    expect(parseArgs(['-h']).flags.get('help')).toBe(true);
  });

  it('rejects unknown options and missing values', () => {
    expect(() => parseArgs(['windows', '--frob'])).toThrow(UsageError);
    expect(() => parseArgs(['notify', '--title'])).toThrow('--title needs a value');
    expect(() => parseArgs(['windows', '--json=yes'])).toThrow(UsageError);
  });
});

describe('desktop command', () => {
  let f: Fake;
  beforeEach(() => {
    f = fakeDesktop();
    f.wm.open('finder', 'Home');
    f.wm.open('terminal', 'user@lifo: ~');
  });

  it('prints help with no arguments, help or --help', async () => {
    for (const args of [[], ['help'], ['--help'], ['windows', '-h']]) {
      const r = await run(f, args);
      expect(r.code).toBe(0);
      expect(r.out).toContain('Usage: desktop <command>');
    }
  });

  it('lists windows as a table and as JSON', async () => {
    const r = await run(f, ['windows']);
    expect(r.code).toBe(0);
    const lines = r.out.trim().split('\n');
    expect(lines[0]).toMatch(/^ID\s+APP\s+STATE\s+X\s+Y\s+SIZE\s+TITLE$/);
    expect(lines[1]).toMatch(/^w2\s+terminal\s+focused\s+100\s+100\s+600x400\s+user@lifo: ~$/);
    expect(lines[2]).toMatch(/^w1\s+finder\s+-/);
    const j = await run(f, ['ls', '--json']);
    expect(JSON.parse(j.out).map((w: { id: string }) => w.id)).toEqual(['w2', 'w1']);
    expect(JSON.parse((await run(f, ['windows', '--app', 'finder', '--json'])).out)).toHaveLength(1);
  });

  it('lists apps', async () => {
    const r = await run(f, ['apps']);
    expect(r.out).toMatch(/^ID\s+NAME\s+WINDOWS\s+DOCK\s+SOURCE\s+OPENS/);
    expect(r.out).toMatch(/textedit\s+TextEdit\s+0\s+yes\s+builtin\s+\.txt \.md/);
    expect(r.out).not.toContain('about');
    expect((await run(f, ['apps', '--all'])).out).toContain('about');
  });

  it('opens apps with arguments, files relative to the cwd, and URLs', async () => {
    let r = await run(f, ['open', 'firefox', 'example.com']);
    expect(r.code).toBe(0);
    expect(f.launches.at(-1)).toEqual(['firefox', 'example.com']);
    expect(r.out).toMatch(/w3\s+firefox/);

    await run(f, ['open', 'textedit', 'notes.md']);
    expect(f.launches.at(-1)).toEqual(['textedit', '/home/user/notes.md']);

    await run(f, ['open', 'notes.md']);
    expect(f.opened.at(-1)).toBe('/home/user/notes.md');
    await run(f, ['open', './Projects/../notes.md']);
    expect(f.opened.at(-1)).toBe('/home/user/notes.md');

    await run(f, ['open', 'localhost:3000']);
    expect(f.launches.at(-1)).toEqual(['browser', 'localhost:3000']);

    r = await run(f, ['open', 'missing-thing']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('no app, file or URL "missing-thing"');
    expect((await run(f, ['open'])).code).toBe(2);
  });

  it('moves, resizes, sets bounds and snaps', async () => {
    let r = await run(f, ['move', 'w1', '-40', '60', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ id: 'w1', x: -40, y: 60 });
    r = await run(f, ['resize', 'finder', '800x600']);
    expect(r.out).toMatch(/w1\s+finder\s+-\s+-40\s+60\s+800x600/);
    await run(f, ['resize', '1', '900', '650']);
    expect(f.api.windows.get('w1')).toMatchObject({ width: 900, height: 650 });
    await run(f, ['bounds', 'w2', '0', '28', '640', '700']);
    expect(f.api.windows.get('w2')).toMatchObject({ x: 0, y: 28, width: 640, height: 700 });
    await run(f, ['snap', 'focused', 'right']);
    expect(f.wm.snaps).toEqual([['w2', 'right']]);
  });

  it('exits 2 for usage mistakes and 1 when the desktop says no', async () => {
    expect((await run(f, ['move', 'w1', 'left', 'up'])).code).toBe(2);
    expect((await run(f, ['resize', 'w1', 'big'])).code).toBe(2);
    expect((await run(f, ['snap', 'w1', 'diagonal'])).code).toBe(2);
    expect((await run(f, ['frobnicate'])).code).toBe(2);
    expect((await run(f, ['windows', '--frob'])).code).toBe(2);
    const r = await run(f, ['focus', 'w9']);
    expect(r.code).toBe(1);
    expect(r.err).toBe('desktop: no window "w9" (see: desktop windows)\n');
  });

  it('focuses, minimizes, maximizes, restores and titles windows', async () => {
    await run(f, ['focus', 'w1']);
    expect(f.api.windows.focused()?.id).toBe('w1');
    await run(f, ['minimize', 'w1']);
    expect(f.api.windows.get('w1')?.minimized).toBe(true);
    await run(f, ['restore', 'w1']);
    expect(f.api.windows.get('w1')?.minimized).toBe(false);
    await run(f, ['maximize', 'terminal']);
    expect(f.api.windows.get('w2')?.maximized).toBe(true);
    await run(f, ['title', 'w2', 'my', 'build']);
    expect(f.api.windows.get('w2')?.title).toBe('my build');
  });

  it('closes windows, reporting when the app keeps one open', async () => {
    f.wm.wins[0].refuseClose = true;
    let r = await run(f, ['close', 'w1']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('w1 stayed open');
    r = await run(f, ['close', 'w1', '--force']);
    expect(r).toMatchObject({ code: 0, out: 'closed w1\n' });
    expect((await run(f, ['quit', 'terminal'])).code).toBe(0);
    expect(f.api.windows.list()).toEqual([]);
  });

  it('sends notifications from the Terminal', async () => {
    const r = await run(f, ['notify', '--title', 'Build', 'done', 'in', '3s', '--timeout', '0']);
    expect(r).toMatchObject({ code: 0, out: 'n1\n' });
    expect(f.notes[0]).toEqual({ title: 'Build', body: 'done in 3s', appId: 'terminal', timeout: 0 });
    expect((await run(f, ['notify'])).code).toBe(2);
    expect((await run(f, ['notify', 'x', '--timeout', 'soon'])).code).toBe(2);
  });

  it('shows and changes the Dock', async () => {
    expect((await run(f, ['dock'])).out).toBe('finder\nterminal\nbrowser\nfirefox\ntextedit\n');
    expect((await run(f, ['dock', 'pin', 'settings', '0'])).out).toBe('settings finder terminal browser firefox textedit\n');
    expect(JSON.parse((await run(f, ['dock', 'unpin', 'settings', '--json'])).out)).not.toContain('settings');
    expect((await run(f, ['dock', 'shuffle'])).code).toBe(2);
  });

  it('registers and unregisters apps', async () => {
    let r = await run(f, ['register', 'site', '--url', 'localhost:3000', '--name', 'My Site', '--icon', 'icon.svg', '--size', '900x600', '--pin']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('registered site (My Site)');
    expect(f.registry.get('site')).toMatchObject({ name: 'My Site', icon: '<svg id="mine"/>', size: { width: 900, height: 600 } });
    expect(f.api.dock.pinned()).toContain('site');

    r = await run(f, ['register', 'page', '--html-file', 'page.html']);
    expect(r.code).toBe(0);
    expect(f.registry.get('page')?.name).toBe('page');

    expect((await run(f, ['register', 'x'])).code).toBe(2);
    expect((await run(f, ['register', 'x', '--url', 'a', '--html-file', 'page.html'])).code).toBe(2);
    expect((await run(f, ['register', 'terminal', '--url', 'a'])).code).toBe(1);
    expect((await run(f, ['unregister', 'site'])).out).toBe('unregistered site\n');
    expect((await run(f, ['unregister', 'site'])).code).toBe(1);
  });

  it('streams events until interrupted', async () => {
    const stop = new AbortController();
    const c = commandContext(f, ['events', 'window', '--json'], stop.signal);
    const done = createDesktopCommand(() => f.api)(c.ctx);
    f.wm.open('textedit', 'notes.md');
    f.bus.emit('app:launch', { appId: 'ignored' });
    stop.abort();
    expect(await done).toBe(130);
    const lines = c.stdout().trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: 'window:open', windowId: 'w3', appId: 'textedit' });

    const text = commandContext(f, ['events'], AbortSignal.abort());
    expect(await createDesktopCommand(() => f.api)(text.ctx)).toBe(130);
    expect((await run(f, ['events', 'nonsense'])).code).toBe(2);
  });

  it('prints info', async () => {
    const r = await run(f, ['info']);
    expect(r.out).toContain('screen     1280x812');
    expect(r.out).toContain('focused    w2');
    expect(JSON.parse((await run(f, ['info', '--json'])).out).workArea).toEqual({ x: 0, y: 28, width: 1280, height: 700 });
  });

  it('lists examples as a table and as JSON', async () => {
    const r = await run(f, ['examples']);
    expect(r.code).toBe(0);
    const lines = r.out.trim().split('\n');
    expect(lines[0]).toMatch(/^ID\s+NAME\s+PORT\s+STATE\s+DESCRIPTION$/);
    expect(lines.find((l) => l.startsWith('express'))).toMatch(/^express\s+Express\s+3000\s+-\s+A JSON API/);
    expect(lines.find((l) => l.startsWith('pglite'))).toMatch(/^pglite\s+Postgres \(PGlite\)\s+-\s+-/);
    const j = JSON.parse((await run(f, ['examples', '--json'])).out);
    expect(j.map((e: { id: string }) => e.id)).toEqual(['vite-react', 'vite-react-ts', 'express', 'pglite']);
  });

  it('opens an example through the same runner as the Examples app', async () => {
    const r = await run(f, ['examples', 'open', 'express']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Opened Express in ~\/Examples\/express: Terminal w\d+ runs "npm install && npm start"; the Browser opens when port 3000 answers\.$/m);
    expect(f.examples.run('express')!.state).toBe('starting');
    expect(f.written.has('/home/user/Examples/express/server.js')).toBe(true);
  });

  it('waits for the server with --wait and prints JSON with --json', async () => {
    const c = commandContext(f, ['examples', 'open', 'express', '--wait', '--json']);
    const done = createDesktopCommand(() => f.api)(c.ctx);
    await new Promise((r) => setTimeout(r, 20));
    f.ports.push(3000);
    expect(await done).toBe(0);
    expect(JSON.parse(c.stdout())).toMatchObject({ id: 'express', state: 'ready', url: 'localhost:3000' });
    const again = await run(f, ['examples', 'open', 'express']);
    expect(again.out).toMatch(/^Express is running at localhost:3000 \(Terminal w\d+, Browser w\d+, Code w\d+\)\.$/m);
  });

  it('stops waiting on Ctrl+C', async () => {
    const stop = new AbortController();
    const c = commandContext(f, ['examples', 'open', 'express', '--wait'], stop.signal);
    const done = createDesktopCommand(() => f.api)(c.ctx);
    stop.abort();
    expect(await done).toBe(130);
  });

  it('says which example ids exist when one is wrong', async () => {
    const r = await run(f, ['examples', 'open', 'nope']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('no example "nope" (see: desktop examples)');
    expect((await run(f, ['examples', 'open'])).code).toBe(2);
    expect((await run(f, ['examples', 'frob'])).code).toBe(2);
  });

  it('installs and uninstalls an app package', async () => {
    const r = await run(f, ['install', 'lifo-app-clock']);
    expect(r.code).toBe(0);
    expect(r.out).toBe('installed Clock (clock) 1.0.0 from lifo-app-clock; open it with: desktop open clock\n');
    expect((await run(f, ['apps'])).out).toMatch(/clock\s+Clock\s+0\s+lifo-app-clock@1\.0\.0/);
    expect(JSON.parse((await run(f, ['install', 'lifo-app-timer', '--json'])).out)).toMatchObject({ id: 'timer', source: 'installed', package: 'lifo-app-timer', version: '1.0.0' });
    // A path is made absolute, from the shell's folder.
    await run(f, ['install', './apps/lifo-app-notes']);
    expect(f.installs.at(-1)).toBe('/home/user/apps/lifo-app-notes');
    expect((await run(f, ['uninstall', 'clock'])).out).toBe('uninstalled clock\n');
    expect(f.registry.get('clock')).toBeUndefined();
    expect((await run(f, ['uninstall', 'clock'])).code).toBe(1);
    const builtin = await run(f, ['uninstall', 'finder']);
    expect(builtin.code).toBe(1);
    expect(builtin.err).toContain("comes with the desktop and can't be uninstalled");
    expect((await run(f, ['install', 'Not A Package!'])).code).toBe(1);
    expect((await run(f, ['install'])).code).toBe(2);
  });

  it('saves a snapshot to a file in the box, and restores one', async () => {
    const saved = await run(f, ['snapshot', 'save', 'snaps/before.tar.gz']);
    expect(saved.code).toBe(0);
    expect(saved.out).toMatch(/^saved ~\/snaps\/before\.tar\.gz \(32 B, 2 windows\)\n$/);
    expect(f.bytes.get('/home/user/snaps/before.tar.gz')?.[0]).toBe(0x1f);
    expect(f.snapshotCalls.at(-1)).toEqual(['save', { full: false }]);

    // With no file: a timestamped name in the shell's folder; --full keeps node_modules and caches.
    const full = await run(f, ['snapshot', 'save', '--full', '--json']);
    expect(JSON.parse(full.out)).toMatchObject({ path: expect.stringMatching(/^\/home\/user\/lifo-desktop-\d{12}\.tar\.gz$/), bytes: 32, full: true });
    expect(f.snapshotCalls.at(-1)).toEqual(['save', { full: true }]);

    const restored = await run(f, ['snapshot', 'restore', 'snaps/before.tar.gz']);
    expect(restored.code).toBe(0);
    expect(restored.out).toBe('restored ~/snaps/before.tar.gz (saved 2026-11-30 10:00 UTC): 2 windows; waiting for clock\n');
    expect(f.snapshotCalls.at(-1)).toEqual(['restore', 32, { force: false }]);
    await run(f, ['snapshot', 'restore', '/home/user/snaps/before.tar.gz', '--force']);
    expect(f.snapshotCalls.at(-1)).toEqual(['restore', 32, { force: true }]);
  });

  it('says what is wrong with a snapshot command', async () => {
    expect((await run(f, ['snapshot'])).code).toBe(2);
    expect((await run(f, ['snapshot', 'restore'])).code).toBe(2);
    const missing = await run(f, ['snapshot', 'restore', 'nope.tar.gz']);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('no such file: /home/user/nope.tar.gz');
    const notGz = await run(f, ['snapshot', 'restore', '/home/user/page.html']);
    expect(notGz.code).toBe(2);
    expect(notGz.err).toContain('not a snapshot');
  });

  it('opens a URL scheme with the app that declares it', async () => {
    await run(f, ['install', 'lifo-app-clock']);
    const r = await run(f, ['open', 'clock://alarm/7', '--json']);
    expect(JSON.parse(r.out).appId).toBe('clock');
    expect(f.launches.at(-1)).toEqual(['clock', 'clock://alarm/7']);
  });
});
