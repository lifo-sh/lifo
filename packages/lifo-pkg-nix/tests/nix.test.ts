/**
 * End to end in Node: real nixpkgs binaries from cache.nixos.org, run in the unkernel guest against
 * a box's files. Needs the network the first time (then ~/.cache/lifo-nix, or $LIFO_NIX_CACHE).
 */
import { describe, it, expect, afterAll } from 'vitest';
import nix, { shutdown, nixShell } from '../src/index.js';
import { FakeTty, makeCtx, makeTtyCtx, makeVfs } from './helpers.js';

afterAll(() => shutdown());

describe('nix (unkernel guest)', () => {
  const vfs = makeVfs();
  vfs.mkdir('/home/user/proj/src', { recursive: true });
  vfs.writeFile('/home/user/proj/data.json', '{"name":"lifo","tags":["nix","wasm"],"n":41}\n');
  vfs.writeFile('/home/user/proj/src/main.ts', 'export const a = 1;\n// TODO: nix\n');
  vfs.writeFile('/home/user/proj/src/util.ts', 'export function f() {}\n// TODO: tests\n');
  vfs.writeFile('/home/user/proj/notes.md', 'nothing here\n');
  const proj = { cwd: '/home/user/proj' };

  it('nix run nixpkgs#hello', async () => {
    const ctx = makeCtx(vfs, ['run', 'nixpkgs#hello']);
    expect(await nix(ctx)).toBe(0);
    expect(ctx.out).toBe('Hello, world!\n');
  });

  it('passes arguments after --', async () => {
    const ctx = makeCtx(vfs, ['run', 'nixpkgs#hello', '--', '--greeting=hi from lifo']);
    expect(await nix(ctx)).toBe(0);
    expect(ctx.out).toBe('hi from lifo\n');
  });

  it('jq reads a box file from the working directory and from stdin', async () => {
    const ctx = makeCtx(vfs, ['shell', 'nixpkgs#jq', '-c', 'jq', '-c', '{n: (.n + 1), t: .tags}', 'data.json'], proj);
    expect(await nix(ctx)).toBe(0);
    expect(ctx.out).toBe('{"n":42,"t":["nix","wasm"]}\n');

    const piped = makeCtx(vfs, ['shell', 'nixpkgs#jq', '-c', 'jq', '-r', '.[1]'], { ...proj, stdin: '["a","b","c"]' });
    expect(await nix(piped)).toBe(0);
    expect(piped.out).toBe('b\n');
  });

  it('ripgrep searches the box (nix run picks rg, its only program)', async () => {
    const ctx = makeCtx(vfs, ['run', 'nixpkgs#ripgrep', '--', '--sort', 'path', '-n', 'TODO', '.'], proj);
    expect(await nix(ctx)).toBe(0);
    expect(ctx.out).toBe('./src/main.ts:2:// TODO: nix\n./src/util.ts:2:// TODO: tests\n');
  });

  it('absolute paths are the box paths', async () => {
    vfs.writeFile('/tmp/abs.json', '[1,2,3]');
    const ctx = makeCtx(vfs, ['shell', 'nixpkgs#jq', '-c', 'jq', 'add', '/tmp/abs.json']);
    expect(await nix(ctx)).toBe(0);
    expect(ctx.out).toBe('6\n');
  });

  it('writes land in the box: a shell redirect and a binary file', async () => {
    const ctx = makeCtx(vfs, ['shell', 'nixpkgs#jq', '-c', 'sh', '-c', 'mkdir -p out && jq -r .name data.json > out/name.txt'], proj);
    expect(await nix(ctx)).toBe(0);
    expect(ctx.err).toBe('');
    expect(vfs.readFileString('/home/user/proj/out/name.txt')).toBe('lifo\n');

    const gz = makeCtx(vfs, ['shell', 'nixpkgs#gzip', '-c', 'gzip', '-k', 'notes.md'], proj);
    expect(await nix(gz)).toBe(0);
    const bytes = vfs.readFile('/home/user/proj/notes.md.gz');
    expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
    expect(vfs.readFileString('/home/user/proj/notes.md')).toBe('nothing here\n');
  });

  it('sees box edits made between runs', async () => {
    vfs.writeFile('/home/user/proj/data.json', '{"n":1}');
    const a = makeCtx(vfs, ['shell', 'nixpkgs#jq', '-c', 'jq', '.n', 'data.json'], proj);
    expect(await nix(a)).toBe(0);
    vfs.writeFile('/home/user/proj/data.json', '{"n":2222}');
    const b = makeCtx(vfs, ['shell', 'nixpkgs#jq', '-c', 'jq', '.n', 'data.json'], proj);
    expect(await nix(b)).toBe(0);
    expect(a.out + b.out).toBe('1\n2222\n');
  });

  it('exit codes and stderr come back', async () => {
    const ctx = makeCtx(vfs, ['shell', 'nixpkgs#jq', '-c', 'jq', '.', 'missing.json'], proj);
    expect(await nix(ctx)).toBe(2);
    expect(ctx.out).toBe('');
    expect(ctx.err).toMatch(/missing\.json/);

    const sh = makeCtx(vfs, ['shell', 'nixpkgs#jq', '-c', 'sh', '-c', 'echo out; echo err >&2; exit 7']);
    expect(await nix(sh)).toBe(7);
    expect([sh.out, sh.err]).toEqual(['out\n', 'err\n']);
  });

  it('nix-shell -p with --run', async () => {
    const ctx = makeCtx(vfs, ['-p', 'jq', 'hello', '--run', 'hello -g "$(jq -r .n data.json)"'], proj);
    expect(await nixShell(ctx)).toBe(0);
    expect(ctx.out).toBe('2222\n');
  });

  it('on a terminal: nix shell without -c is an interactive shell on a pty', async () => {
    const tty = new FakeTty();
    const ctx = makeTtyCtx(vfs, ['shell', 'nixpkgs#hello'], tty, proj);
    const done = nix(ctx);
    tty.feed('hello -g "pty $(tty)"\r');
    tty.feed('exit 4\r');
    expect(await done).toBe(4);
    tty.close();
    expect(ctx.out).toMatch(/pty \/dev\/pts\/\d+\r\n/);
    expect(ctx.out).toContain('[nix-shell:~/proj]#');
  });

  it('path-info and errors', async () => {
    const info = makeCtx(vfs, ['path-info', 'nixpkgs#hello']);
    expect(await nix(info)).toBe(0);
    expect(info.out).toMatch(/^\/nix\/store\/[0-9a-z]{32}-hello-[\d.]+\n$/);

    const bad = makeCtx(vfs, ['run', 'nixpkgs#no-such-package-xyz']);
    expect(await nix(bad)).toBe(1);
    expect(bad.err).toMatch(/does not provide attribute 'no-such-package-xyz'/);

    const notThere = makeCtx(vfs, ['shell', 'nixpkgs#hello', '-c', 'jq', '--version']);
    expect(await nix(notThere)).toBe(127);
  });
});
