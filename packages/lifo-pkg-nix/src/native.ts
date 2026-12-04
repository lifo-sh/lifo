/**
 * The native path: when the box runs in Node on a Linux host that has a real Nix (the `lifo-sh`
 * CLI or an SDK embedder on a Linux machine or server), `nix` and `nix-shell` run that Nix as a
 * child process with the same arguments, instead of booting the WebAssembly guest. Programs then
 * run at native speed, on the host's architecture, with everything Nix can do (flakes, builds, any
 * substituter). (Lifo Cloud's container runner doesn't need this: its shell and exec are the
 * container's own bash, so a Nix in its image is simply on PATH.)
 *
 * Detection (detectNative):
 *  - LIFO_NIX_BACKEND=guest never uses it; LIFO_NIX_BACKEND=native requires it.
 *  - Otherwise (auto) only in Node on Linux, when `nix` (or `nix-portable`) is found on the
 *    host's PATH, or at LIFO_NIX_BIN.
 *
 * Files: the host's Nix sees the host's file system, not the box's. An embedder whose box files
 * live in a host directory (a NativeFsProvider mount, like `lifo-sh --mount`) says where a box path
 * lives on disk through setNativeHost({ hostPath }). When it can't say, the working directory's
 * tree is copied to a temporary directory, the command runs there, and what it changed is copied
 * back; paths outside the working directory are then the host's, not the box's.
 */

import type { CommandContext, VFS } from '@lifo-sh/core';
import { isNode, isTty, nodeImport } from './platform.js';

export interface NativeHost {
  /** The host path of a box path, or null when that part of the box lives only in memory. */
  hostPath?(vfsPath: string): string | null;
}

export interface NativeNix {
  /** The program to start. */
  bin: string;
  /** Arguments before the user's: `nix` for nix-portable. */
  prefix: string[];
  kind: 'nix' | 'nix-portable';
}

let nativeHost: NativeHost | null = null;

/** The hook for an embedder that knows where box paths live on the host's disk. */
export function setNativeHost(host: NativeHost | null): void {
  nativeHost = host;
}

/** The host path of a box path, as the embedder's hook says (null when it can't). */
export function hostPathOf(vfsPath: string): string | null {
  return nativeHost?.hostPath?.(vfsPath) ?? null;
}

type Proc = { platform: string; env: Record<string, string | undefined> };

async function executable(fs: typeof import('node:fs/promises'), path: string): Promise<boolean> {
  try {
    await fs.access(path, 1 /* X_OK */);
    return true;
  } catch {
    return false;
  }
}

/** The host's Nix, when this box should use it (see the header), else null. */
export async function detectNative(env: Record<string, string>): Promise<NativeNix | null> {
  const mode = env.LIFO_NIX_BACKEND || 'auto';
  if (mode === 'guest' || !isNode()) {
    if (mode === 'native') throw new Error('LIFO_NIX_BACKEND=native needs Node with a host Nix');
    return null;
  }
  const proc = (globalThis as unknown as { process: Proc }).process;
  if (mode !== 'native' && proc.platform !== 'linux') return null;
  const fs = await nodeImport<typeof import('node:fs/promises')>('node:fs/promises');
  const candidates: string[] = [];
  const explicit = env.LIFO_NIX_BIN || proc.env.LIFO_NIX_BIN;
  if (explicit) candidates.push(explicit);
  for (const dir of (proc.env.PATH ?? '').split(':').filter(Boolean)) candidates.push(`${dir}/nix`, `${dir}/nix-portable`);
  candidates.push('/nix/var/nix/profiles/default/bin/nix');
  for (const bin of candidates) {
    if (await executable(fs, bin)) {
      const portable = bin.endsWith('/nix-portable');
      return { bin, prefix: portable ? ['nix'] : [], kind: portable ? 'nix-portable' : 'nix' };
    }
  }
  if (mode === 'native') throw new Error('LIFO_NIX_BACKEND=native, but no nix or nix-portable was found on the host');
  return null;
}

const SKIP = new Set(['node_modules']);
const MAX_COPY_BYTES = 512 * 1024 * 1024;

/** What was at a path of the copy before the command ran: a file (its host mtime and size), a directory or a symlink. */
export type Copied = { kind: 'file'; stamp: string } | { kind: 'dir' } | { kind: 'link'; target: string };

const stampOf = (st: { mtimeMs: number; size: number }) => `${st.mtimeMs}:${st.size}`;

/** The box's lstat of a path (a symlink is reported, not followed), or null when nothing is there. */
function lstatOf(vfs: VFS, path: string): ReturnType<VFS['lstat']> | null {
  try {
    return vfs.lstat(path);
  } catch {
    return null;
  }
}

/** Remove whatever is at a box path: a file, a symlink (not its target) or a directory tree. */
function removeFromBox(vfs: VFS, path: string): void {
  const st = lstatOf(vfs, path);
  if (!st) return;
  if (st.type === 'directory') vfs.rmdirRecursive(path);
  else vfs.unlink(path);
}

/** Copy a box directory to the host, returning what was copied, to diff against afterwards. */
export async function copyOut(vfs: VFS, from: string, to: string, fs: typeof import('node:fs/promises')): Promise<Map<string, Copied>> {
  const seen = new Map<string, Copied>();
  let total = 0;
  const walk = async (dir: string, rel: string) => {
    await fs.mkdir(`${to}${rel}`, { recursive: true });
    for (const d of vfs.readdir(dir)) {
      if (SKIP.has(d.name)) continue;
      const src = `${dir === '/' ? '' : dir}/${d.name}`;
      const r = `${rel}/${d.name}`;
      if (d.type === 'directory') {
        seen.set(r, { kind: 'dir' });
        await walk(src, r);
      } else if (d.type === 'symlink') {
        const target = vfs.readlink(src);
        await fs.symlink(target, `${to}${r}`).catch(() => {});
        seen.set(r, { kind: 'link', target });
      } else {
        const data = vfs.readFile(src);
        total += data.byteLength;
        if (total > MAX_COPY_BYTES) throw new Error(`the working directory is over ${MAX_COPY_BYTES >> 20} MB; run nix from a smaller directory`);
        await fs.writeFile(`${to}${r}`, data);
        const st = vfs.stat(src);
        if (st.mode & 0o111) await fs.chmod(`${to}${r}`, st.mode & 0o777);
        seen.set(r, { kind: 'file', stamp: stampOf(await fs.stat(`${to}${r}`)) });
      }
    }
  };
  await walk(from, '');
  return seen;
}

/**
 * Copy back what the command created, changed or removed under the temporary directory: files,
 * directories and symlinks. A symlink is compared as a link (`nix build` leaves `result`
 * pointing into the host's /nix/store, which the box doesn't have, so following it finds nothing).
 */
export async function copyBack(vfs: VFS, base: string, tmp: string, before: Map<string, Copied>, fs: typeof import('node:fs/promises')) {
  const boxPath = (r: string) => `${base === '/' ? '' : base}${r}`;
  const now = new Set<string>();
  const walk = async (rel: string) => {
    for (const d of await fs.readdir(`${tmp}${rel}`, { withFileTypes: true })) {
      const r = `${rel}/${d.name}`;
      const dest = boxPath(r);
      const was = before.get(r);
      now.add(r);
      if (d.isDirectory()) {
        if (lstatOf(vfs, dest)?.type !== 'directory') {
          removeFromBox(vfs, dest);
          vfs.mkdir(dest, { recursive: true });
        }
        await walk(r);
      } else if (d.isSymbolicLink()) {
        const target = await fs.readlink(`${tmp}${r}`);
        if (was?.kind === 'link' && was.target === target && lstatOf(vfs, dest)?.type === 'symlink') continue;
        removeFromBox(vfs, dest);
        vfs.symlink(target, dest);
      } else if (d.isFile()) {
        const st = await fs.stat(`${tmp}${r}`);
        if (was?.kind === 'file' && was.stamp === stampOf(st)) continue;
        if (was && was.kind !== 'file') removeFromBox(vfs, dest);
        vfs.writeFile(dest, new Uint8Array(await fs.readFile(`${tmp}${r}`)));
        vfs.chmod(dest, st.mode & 0o777);
      }
    }
  };
  await walk('');
  // What the command removed, deepest first so a directory is empty by the time it goes.
  const gone = [...before.keys()].filter((r) => !now.has(r)).sort((a, b) => b.length - a.length);
  for (const r of gone) {
    try {
      removeFromBox(vfs, boxPath(r));
    } catch {
      // Already gone from the box too.
    }
  }
}

const FEATURES = ['--extra-experimental-features', 'nix-command flakes'];
/**
 * `<nixpkgs>` for a host with no channel (a flakes-only install, `--no-channel-add`): the flake
 * registry's nixpkgs, after the host's own search path (NIX_PATH or nix-path), which still wins.
 * Without it `nix-shell -p jq` fails there with "file 'nixpkgs' was not found in the Nix search path".
 */
const NIXPKGS_FALLBACK = ['--extra-nix-path', 'nixpkgs=flake:nixpkgs'];

/** The program and arguments that run the host's Nix for `args` typed after `nix`, or as `nix-shell`. */
export function nativeCommand(native: NativeNix, args: string[], program: 'nix' | 'nix-shell' = 'nix'): { bin: string; argv: string[] } {
  const options = [...FEATURES, ...NIXPKGS_FALLBACK];
  if (program === 'nix-shell') {
    if (native.kind === 'nix-portable') return { bin: native.bin, argv: ['nix-shell', ...options, ...args] };
    return { bin: native.bin.replace(/nix$/, 'nix-shell'), argv: [...options, ...args] };
  }
  return { bin: native.bin, argv: [...native.prefix, ...options, ...args] };
}

/** Run the host's Nix with `args` (as the user typed them, after `nix` or as `nix-shell`). */
export async function runNative(ctx: CommandContext, native: NativeNix, args: string[], program: 'nix' | 'nix-shell' = 'nix'): Promise<number> {
  const cp = await nodeImport<typeof import('node:child_process')>('node:child_process');
  const fs = await nodeImport<typeof import('node:fs/promises')>('node:fs/promises');
  const os = await nodeImport<typeof import('node:os')>('node:os');
  const proc = (globalThis as unknown as { process: Proc }).process;
  const { bin, argv } = nativeCommand(native, args, program);

  let cwd = nativeHost?.hostPath?.(ctx.cwd) ?? null;
  let tmp: string | null = null;
  let before: Map<string, Copied> | null = null;
  if (!cwd) {
    tmp = await fs.mkdtemp(`${os.tmpdir()}/lifo-nix-`);
    try {
      before = await copyOut(ctx.vfs, ctx.cwd, tmp, fs);
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true });
      throw e;
    }
    cwd = tmp;
  }
  // On a terminal, input goes to the program as it is typed (below): waiting for the end of it
  // first would hold every command, even one that reads nothing, until Ctrl+D.
  const tty = isTty(ctx);
  const input = !tty && ctx.stdin ? await ctx.stdin.readAll() : '';
  try {
    return await new Promise<number>((resolve, reject) => {
      const child = cp.spawn(bin, argv, {
        cwd: cwd!,
        // The host's environment (its PATH finds Nix's helpers), with the box's variables on top,
        // except the box's PATH, which names box directories.
        env: { ...proc.env, ...ctx.env, PATH: proc.env.PATH, HOME: proc.env.HOME },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let ended = false;
      const onAbort = () => child.kill('SIGINT');
      ctx.signal.addEventListener('abort', onAbort);
      child.stdout!.setEncoding('utf8').on('data', (s: string) => ctx.stdout.write(s));
      child.stderr!.setEncoding('utf8').on('data', (s: string) => ctx.stderr.write(s));
      // A program that exits without reading all its input (or closes it) makes the write fail
      // with EPIPE; unhandled, that error would end the whole Node process the box runs in.
      child.stdin!.on('error', () => {});
      if (tty) {
        // Lines as the shell edits them; Ctrl+D ends the input. When the command ends the shell
        // closes its stdin, which ends this loop.
        void (async () => {
          for (;;) {
            const s = await ctx.stdin!.read();
            if (ended) return;
            if (s === null) return void child.stdin!.end();
            child.stdin!.write(s);
          }
        })();
      } else child.stdin!.end(input);
      child.on('error', reject);
      child.on('close', (code, signal) => {
        ended = true;
        ctx.signal.removeEventListener('abort', onAbort);
        resolve(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1));
      });
    });
  } finally {
    if (tmp) {
      try {
        await copyBack(ctx.vfs, ctx.cwd, tmp, before!, fs);
      } finally {
        await fs.rm(tmp, { recursive: true, force: true });
      }
    }
  }
}
