import { describe, it, expect, beforeEach } from 'vitest';
import { fakeDesktop, type Fake } from '../../api/__tests__/fakes';
import { exampleLayout } from '../runner';
import { DesktopError } from '../../api/types';

const until = async (cond: () => boolean, ms = 1000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('example runner (through window.lifo.desktop.examples)', () => {
  let f: Fake;
  beforeEach(() => {
    f = fakeDesktop();
  });

  it('lists only examples whose template exists', () => {
    expect(f.api.examples.list().map((e) => e.id)).toEqual(['vite-react', 'vite-react-ts', 'express', 'pglite']);
    const e = f.api.examples.get('express')!;
    expect(e).toMatchObject({ folder: '/home/user/Examples/express', port: 3000, main: 'server.js', command: 'npm install && npm start', run: null });
  });

  it('writes the files, runs the commands in a Terminal there and opens Code on the main file', async () => {
    const run = await f.api.examples.open('vite-react');
    expect(f.written.get('/home/user/Examples/vite-react/src/App.jsx')).toBe('export default 1');
    expect(run).toMatchObject({ id: 'vite-react', state: 'starting', port: null, browser: null });
    const term = f.wm.getWindow(run.terminal!)!;
    expect(term.state.appId).toBe('terminal');
    expect(f.launches).toContainEqual(['terminal', '/home/user/Examples/vite-react']);
    expect(f.launches).toContainEqual(['code', '/home/user/Examples/vite-react/src/App.jsx']);
    expect(f.typed).toEqual([[run.terminal, 'npm install && npm run dev', undefined]]);
    // Code above the Terminal on the left half
    const at = exampleLayout(f.wm.area());
    expect(f.placed).toContainEqual([run.code, at.code]);
    expect(f.placed).toContainEqual([run.terminal, at.below]);
  });

  it('opens the Browser on the right when the port listens, and wait resolves then', async () => {
    const waiting = f.api.examples.open('express', { wait: true });
    await until(() => f.typed.length === 1);
    expect(f.wm.getWindowsByApp('browser')).toHaveLength(0);
    f.ports.push(3000);
    const run = await waiting;
    expect(run).toMatchObject({ state: 'ready', port: 3000, url: 'localhost:3000' });
    expect(f.launches).toContainEqual(['browser', 'localhost:3000']);
    expect(f.placed).toContainEqual([run.browser, exampleLayout(f.wm.area()).right]);
    expect(f.api.examples.get('express')!.run!.state).toBe('ready');
  });

  it('follows the server to a new port when the usual one was taken (Vite moves to 5174)', async () => {
    f.ports.push(5173);
    const waiting = f.api.examples.open('vite-react', { wait: true });
    await until(() => f.typed.length === 1);
    f.ports.push(5174);
    expect((await waiting).url).toBe('localhost:5174');
  });

  it('brings a running example forward instead of starting it twice, and keeps edited files', async () => {
    const first = await f.api.examples.open('express');
    f.written.set('/home/user/Examples/express/server.js', 'my edit');
    const again = await f.api.examples.open('express');
    expect(again.terminal).toBe(first.terminal);
    expect(f.typed).toHaveLength(1);
    expect(f.written.get('/home/user/Examples/express/server.js')).toBe('my edit');
  });

  it('stops when its Terminal closes; opening again keeps edits, --fresh rewrites them', async () => {
    const first = await f.api.examples.open('express');
    f.written.set('/home/user/Examples/express/server.js', 'my edit');
    await f.wm.closeWindow(first.terminal!);
    expect(f.api.examples.get('express')!.run!.state).toBe('stopped');
    await f.api.examples.open('express');
    expect(f.typed).toHaveLength(2);
    expect(f.written.get('/home/user/Examples/express/server.js')).toBe('my edit');
    const fresh = await f.api.examples.open('express', { fresh: true });
    expect(f.written.get('/home/user/Examples/express/server.js')).toBe('listen(3000)');
    expect(f.wm.getWindowsByApp('terminal').map((w) => w.state.id)).toEqual([fresh.terminal]);
  });

  it('a wait resolves as stopped when the Terminal closes first', async () => {
    const waiting = f.api.examples.open('express', { wait: true });
    await until(() => f.typed.length === 1);
    await f.wm.closeWindow(f.wm.getWindowsByApp('terminal')[0].state.id);
    expect((await waiting).state).toBe('stopped');
  });

  it('an example without a server is ready at once, Terminal left and Code right', async () => {
    const run = await f.api.examples.open('pglite', { wait: true });
    const at = exampleLayout(f.wm.area());
    expect(run.state).toBe('ready');
    expect(f.placed).toEqual([
      [run.terminal, at.left],
      [run.code, at.right],
    ]);
  });

  it('emits example:change as a run moves along', async () => {
    const seen: string[] = [];
    f.api.on('example:change', (e) => seen.push(`${e.id}:${e.state}`));
    // The fake doesn't bridge runner changes to the bus (main.ts does), so subscribe to the runner.
    f.examples.onChange((r) => f.bus.emit('example:change', { id: r.id, state: r.state, port: r.port }));
    const waiting = f.api.examples.open('express', { wait: true });
    await until(() => f.typed.length === 1);
    f.ports.push(3000);
    await waiting;
    expect(seen[0]).toBe('express:starting');
    expect(seen.at(-1)).toBe('express:ready');
  });

  it('warms esbuild before typing a Vite example\'s commands, and not for Express', async () => {
    let release!: () => void;
    const warmed = new Promise<void>((r) => (release = r));
    (f.examples as unknown as { d: { warmEsbuild: () => Promise<void> } }).d.warmEsbuild = () => warmed;
    await f.api.examples.open('express');
    expect(f.typed.map((t) => t[1])).toEqual(['npm install && npm start']);
    const run = await f.api.examples.open('vite-react');
    expect(run.terminal).not.toBeNull();
    expect(f.typed).toHaveLength(1);
    release();
    await until(() => f.typed.length === 2);
    expect(f.typed[1]).toEqual([run.terminal, 'npm install && npm run dev', undefined]);
  });

  it('rejects unknown and missing ids', async () => {
    await expect(f.api.examples.open('nope')).rejects.toMatchObject({ code: 'not_found' });
    await expect(f.api.examples.open('next-app')).rejects.toBeInstanceOf(DesktopError);
    await expect(f.api.examples.open('')).rejects.toMatchObject({ code: 'invalid' });
    expect(f.api.examples.get('nope')).toBeNull();
  });
});

describe('exampleLayout', () => {
  it('splits the work area into halves, Code over the Terminal on the left', () => {
    const at = exampleLayout({ x: 0, y: 28, width: 1280, height: 700 });
    expect(at.left).toEqual({ x: 0, y: 28, width: 640, height: 700 });
    expect(at.right).toEqual({ x: 640, y: 28, width: 640, height: 700 });
    expect(at.code.height + at.below.height).toBe(700);
    expect(at.below.y).toBe(28 + at.code.height);
    expect(at.roomy).toBe(true);
    expect(exampleLayout({ x: 0, y: 28, width: 1000, height: 600 }).roomy).toBe(false);
  });
});
