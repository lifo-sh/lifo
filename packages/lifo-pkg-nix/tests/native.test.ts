/**
 * The native path's plumbing, with a stand-in for the host's `nix`: a shell script that reports
 * its arguments and working directory and changes files there. (A real Nix needs a Linux host;
 * see the README.)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import nix, { detectNative, setNativeHost, nixShell } from '../src/index.js';
import { makeCtx, makeVfs } from './helpers.js';

describe('native path', () => {
  let dir: string;
  let fake: string;
  beforeAll(() => {
    dir = mkdtempSync(`${tmpdir()}/lifo-nix-native-`);
    fake = `${dir}/nix`;
    writeFileSync(
      fake,
      [
        '#!/bin/sh',
        'echo "args: $*"',
        'echo "files: $(ls | tr "\\n" " ")"',
        'cat input.txt',
        'echo made > made-by-nix.txt',
        'rm gone.txt',
        'echo "to stderr" >&2',
        'exit 3',
      ].join('\n'),
    );
    chmodSync(fake, 0o755);
    writeFileSync(`${dir}/nix-shell`, '#!/bin/sh\necho "nix-shell: $*"\n');
    chmodSync(`${dir}/nix-shell`, 0o755);
  });
  afterAll(() => {
    setNativeHost(null);
    rmSync(dir, { recursive: true, force: true });
  });

  it('is off unless asked for outside Linux, and finds LIFO_NIX_BIN when asked', async () => {
    if (process.platform !== 'linux') expect(await detectNative({})).toBeNull();
    expect(await detectNative({ LIFO_NIX_BACKEND: 'guest', LIFO_NIX_BIN: fake })).toBeNull();
    expect(await detectNative({ LIFO_NIX_BACKEND: 'native', LIFO_NIX_BIN: fake })).toMatchObject({ bin: fake, kind: 'nix' });
  });

  it('runs the host nix with the same arguments in a copy of the working directory, and copies changes back', async () => {
    const vfs = makeVfs();
    vfs.mkdir('/home/user/p', { recursive: true });
    vfs.writeFile('/home/user/p/input.txt', 'box input\n');
    vfs.writeFile('/home/user/p/gone.txt', 'x');
    const ctx = makeCtx(vfs, ['run', 'nixpkgs#hello'], { cwd: '/home/user/p', env: { LIFO_NIX_BACKEND: 'native', LIFO_NIX_BIN: fake } });
    expect(await nix(ctx)).toBe(3);
    expect(ctx.out).toBe('args: --extra-experimental-features nix-command flakes run nixpkgs#hello\nfiles: gone.txt input.txt \nbox input\n');
    expect(ctx.err).toBe('to stderr\n');
    expect(vfs.readFileString('/home/user/p/made-by-nix.txt')).toBe('made\n');
    expect(vfs.exists('/home/user/p/gone.txt')).toBe(false);
  });

  it('runs in the host directory an embedder names, without copying', async () => {
    const host = mkdtempSync(`${tmpdir()}/lifo-nix-host-`);
    writeFileSync(`${host}/input.txt`, 'host input\n');
    writeFileSync(`${host}/gone.txt`, 'x');
    setNativeHost({ hostPath: (p) => (p === '/work' ? host : null) });
    const vfs = makeVfs();
    vfs.mkdir('/work', { recursive: true });
    const ctx = makeCtx(vfs, ['run', 'nixpkgs#hello'], { cwd: '/work', env: { LIFO_NIX_BACKEND: 'native', LIFO_NIX_BIN: fake } });
    expect(await nix(ctx)).toBe(3);
    expect(ctx.out).toContain('host input');
    expect(vfs.exists('/work/made-by-nix.txt')).toBe(false);
    setNativeHost(null);
    rmSync(host, { recursive: true, force: true });
  });

  it('nix-shell runs the nix-shell next to nix', async () => {
    const ctx = makeCtx(makeVfs(), ['-p', 'jq', '--run', 'jq --version'], { env: { LIFO_NIX_BACKEND: 'native', LIFO_NIX_BIN: fake } });
    expect(await nixShell(ctx)).toBe(0);
    expect(ctx.out).toBe('nix-shell: -p jq --run jq --version\n');
  });
});
