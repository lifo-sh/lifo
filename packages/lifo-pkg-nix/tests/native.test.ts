/**
 * The native path's plumbing, with a stand-in for the host's `nix`: a shell script that reports
 * its arguments and working directory and changes files there. (A real Nix needs a Linux host;
 * see the README.)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import nix, { detectNative, setNativeHost, nixShell } from '../src/index.js';
import { nativeCommand } from '../src/native.js';
import { FakeTty, makeCtx, makeTtyCtx, makeVfs } from './helpers.js';

const OPTIONS = '--extra-experimental-features nix-command flakes --extra-nix-path nixpkgs=flake:nixpkgs';

/** Fails instead of hanging when a command doesn't return. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} did not return within ${ms} ms`)), ms))]);
}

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
  const fakes: string[] = [];
  /** Another stand-in `nix`, in a directory of its own: a shell script with this body. */
  const fakeNix = (body: string): string => {
    const d = mkdtempSync(`${tmpdir()}/lifo-nix-fake-`);
    fakes.push(d);
    writeFileSync(`${d}/nix`, `#!/bin/sh\n${body}\n`);
    chmodSync(`${d}/nix`, 0o755);
    return `${d}/nix`;
  };
  const native = (bin: string) => ({ LIFO_NIX_BACKEND: 'native', LIFO_NIX_BIN: bin });
  afterAll(() => {
    setNativeHost(null);
    rmSync(dir, { recursive: true, force: true });
    for (const d of fakes) rmSync(d, { recursive: true, force: true });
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
    expect(ctx.out).toBe(`args: ${OPTIONS} run nixpkgs#hello\nfiles: gone.txt input.txt \nbox input\n`);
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
    expect(ctx.out).toBe(`nix-shell: ${OPTIONS} -p jq --run jq --version\n`);
  });

  it('nix --version is the host Nix\'s', async () => {
    const ctx = makeCtx(makeVfs(), ['--version'], { env: native(fakeNix('echo "nix (Nix) 9.9.9 $*"')) });
    expect(await nix(ctx)).toBe(0);
    expect(ctx.out).toBe(`nix (Nix) 9.9.9 ${OPTIONS} --version\n`);
  });

  it('passes the arguments nix-portable needs', () => {
    const portable = { bin: '/opt/nix-portable', prefix: ['nix'], kind: 'nix-portable' as const };
    const options = ['--extra-experimental-features', 'nix-command flakes', '--extra-nix-path', 'nixpkgs=flake:nixpkgs'];
    expect(nativeCommand(portable, ['run', 'nixpkgs#hello'])).toEqual({ bin: '/opt/nix-portable', argv: ['nix', ...options, 'run', 'nixpkgs#hello'] });
    expect(nativeCommand(portable, ['-p', 'jq'], 'nix-shell')).toEqual({ bin: '/opt/nix-portable', argv: ['nix-shell', ...options, '-p', 'jq'] });
    expect(nativeCommand({ bin: '/n/bin/nix', prefix: [], kind: 'nix' }, ['-p', 'jq'], 'nix-shell').bin).toBe('/n/bin/nix-shell');
  });

  it('input the program never reads is not an error (an EPIPE used to end the whole process)', async () => {
    const ctx = makeCtx(makeVfs(), ['run', 'nixpkgs#hello'], { env: native(fakeNix('echo done')), stdin: 'x'.repeat(4 << 20) });
    expect(await nix(ctx)).toBe(0);
    expect(ctx.out).toBe('done\n');
  });

  it('on a terminal, a program that reads nothing returns without waiting for Ctrl+D', async () => {
    const tty = new FakeTty();
    const ctx = makeTtyCtx(makeVfs(), ['run', 'nixpkgs#hello'], tty, { env: native(fakeNix('echo "Hello, world!"')) });
    expect(await within(nix(ctx), 10_000, 'nix run on a terminal')).toBe(0);
    expect(ctx.out).toBe('Hello, world!\n');
    tty.close(); // as the shell does when the command ends
  });

  it('on a terminal, typed lines reach the program as they are entered', async () => {
    const tty = new FakeTty();
    const bin = fakeNix('echo ready; read a; echo "got: $a"; read b; echo "then: $b"; cat; echo eof');
    const ctx = makeTtyCtx(makeVfs(), ['shell', 'nixpkgs#jq'], tty, { env: native(bin) });
    const running = nix(ctx);
    await within((async () => { while (!ctx.out.includes('ready')) await new Promise((r) => setTimeout(r, 10)); })(), 10_000, 'the first line');
    tty.feed('one\n');
    await within((async () => { while (!ctx.out.includes('got: one')) await new Promise((r) => setTimeout(r, 10)); })(), 10_000, 'the echo of a typed line');
    tty.feed('two\n');
    tty.close(); // Ctrl+D
    expect(await within(running, 10_000, 'nix shell after Ctrl+D')).toBe(0);
    expect(ctx.out).toBe('ready\ngot: one\nthen: two\neof\n');
  });

  it('copies back symlinks as links (nix build twice) and removed directories and links', async () => {
    const vfs = makeVfs();
    vfs.mkdir('/home/user/p/olddir/deep', { recursive: true });
    vfs.writeFile('/home/user/p/olddir/deep/f', 'x');
    vfs.symlink('/nowhere', '/home/user/p/oldlink');
    const build = (target: string) =>
      fakeNix(`pwd; ln -sfn ${target} result; rm -rf olddir oldlink; mkdir -p newdir/sub; echo x > newdir/sub/f`);
    const tmps: string[] = [];
    for (const bin of [build('/nix/store/aaaa-hello-2.12.3'), build('/nix/store/aaaa-hello-2.12.3'), build('/nix/store/bbbb-hello-2.12.3')]) {
      const ctx = makeCtx(vfs, ['build', 'nixpkgs#hello'], { cwd: '/home/user/p', env: native(bin) });
      expect(await nix(ctx)).toBe(0);
      expect(ctx.err).toBe('');
      tmps.push(ctx.out.trim());
    }
    expect(vfs.lstat('/home/user/p/result').type).toBe('symlink');
    expect(vfs.readlink('/home/user/p/result')).toBe('/nix/store/bbbb-hello-2.12.3');
    expect(vfs.exists('/home/user/p/olddir')).toBe(false);
    expect(() => vfs.lstat('/home/user/p/oldlink')).toThrow();
    expect(vfs.readFileString('/home/user/p/newdir/sub/f')).toBe('x\n');
    // The temporary copies are gone.
    for (const t of tmps) expect(existsSync(t)).toBe(false);
  });
});
