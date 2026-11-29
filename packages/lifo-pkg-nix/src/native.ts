/**
 * The native path: when the box runs on a Linux host that has a real Nix (Lifo Cloud's container
 * tier, a developer's Linux machine), `nix` and `nix-shell` run that Nix as a child process with
 * the same arguments, instead of booting the WebAssembly guest. Programs then run at native speed,
 * on the host's architecture, with everything Nix can do (flakes, builds, any substituter).
 *
 * Detection (detectNative):
 *  - LIFO_NIX_BACKEND=guest never uses it; LIFO_NIX_BACKEND=native requires it.
 *  - Otherwise (auto) only in Node on Linux, when `nix` (or `nix-portable`) is found on the
 *    host's PATH, or at LIFO_NIX_BIN.
 *
 * Files: the host's Nix sees the host's file system, not the box's. The host that embeds Lifo
 * says where a box path lives on disk through setNativeHost({ hostPath }), the hook for the
 * container tier, whose boxes keep their files in a host directory (a NativeFsProvider mount).
 * When it can't say, the working directory's tree is copied to a temporary directory, the command
 * runs there, and what it changed is copied back.
 */

import type { CommandContext, VFS } from '@lifo-sh/core';
import { isNode, nodeImport } from './platform.js';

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

/** Copy a box directory to the host, returning what was copied (path -> mtime, size) to diff against. */
export async function copyOut(vfs: VFS, from: string, to: string, fs: typeof import('node:fs/promises')): Promise<Map<string, string>> {
  const seen = new Map<string, string>();
  let total = 0;
  const walk = async (dir: string, rel: string) => {
    await fs.mkdir(`${to}${rel}`, { recursive: true });
    for (const d of vfs.readdir(dir)) {
      if (SKIP.has(d.name)) continue;
      const src = `${dir === '/' ? '' : dir}/${d.name}`;
      const r = `${rel}/${d.name}`;
      if (d.type === 'directory') await walk(src, r);
      else if (d.type === 'symlink') await fs.symlink(vfs.readlink(src), `${to}${r}`).catch(() => {});
      else {
        const data = vfs.readFile(src);
        total += data.byteLength;
        if (total > MAX_COPY_BYTES) throw new Error(`the working directory is over ${MAX_COPY_BYTES >> 20} MB; run nix from a smaller directory`);
        await fs.writeFile(`${to}${r}`, data);
        const st = vfs.stat(src);
        if (st.mode & 0o111) await fs.chmod(`${to}${r}`, st.mode & 0o777);
        const hst = await fs.stat(`${to}${r}`);
        seen.set(r, `${hst.mtimeMs}:${hst.size}`);
      }
    }
  };
  await walk(from, '');
  return seen;
}

/** Copy back what the command created, changed or removed under the temporary directory. */
export async function copyBack(vfs: VFS, base: string, tmp: string, before: Map<string, string>, fs: typeof import('node:fs/promises')) {
  const now = new Set<string>();
  const walk = async (rel: string) => {
    for (const d of await fs.readdir(`${tmp}${rel}`, { withFileTypes: true })) {
      const r = `${rel}/${d.name}`;
      const dest = `${base === '/' ? '' : base}${r}`;
      if (d.isDirectory()) {
        if (!vfs.exists(dest)) vfs.mkdir(dest, { recursive: true });
        await walk(r);
      } else if (d.isSymbolicLink()) {
        now.add(r);
        if (!vfs.exists(dest)) vfs.symlink(await fs.readlink(`${tmp}${r}`), dest);
      } else if (d.isFile()) {
        now.add(r);
        const st = await fs.stat(`${tmp}${r}`);
        if (before.get(r) !== `${st.mtimeMs}:${st.size}`) {
          vfs.writeFile(dest, new Uint8Array(await fs.readFile(`${tmp}${r}`)));
          vfs.chmod(dest, st.mode & 0o777);
        }
      }
    }
  };
  await walk('');
  for (const r of before.keys()) {
    if (!now.has(r)) {
      try {
        vfs.unlink(`${base === '/' ? '' : base}${r}`);
      } catch {
        // Already gone from the box too.
      }
    }
  }
}

/** Run the host's Nix with `args` (as the user typed them, after `nix` or as `nix-shell`). */
export async function runNative(ctx: CommandContext, native: NativeNix, args: string[], program: 'nix' | 'nix-shell' = 'nix'): Promise<number> {
  const cp = await nodeImport<typeof import('node:child_process')>('node:child_process');
  const fs = await nodeImport<typeof import('node:fs/promises')>('node:fs/promises');
  const os = await nodeImport<typeof import('node:os')>('node:os');
  const proc = (globalThis as unknown as { process: Proc }).process;

  let bin = native.bin;
  let argv: string[];
  if (program === 'nix-shell') {
    if (native.kind === 'nix-portable') argv = ['nix-shell', ...args];
    else {
      bin = native.bin.replace(/nix$/, 'nix-shell');
      argv = args;
    }
  } else {
    argv = [...native.prefix, '--extra-experimental-features', 'nix-command flakes', ...args];
  }

  let cwd = nativeHost?.hostPath?.(ctx.cwd) ?? null;
  let tmp: string | null = null;
  let before: Map<string, string> | null = null;
  if (!cwd) {
    tmp = await fs.mkdtemp(`${os.tmpdir()}/lifo-nix-`);
    before = await copyOut(ctx.vfs, ctx.cwd, tmp, fs);
    cwd = tmp;
  }
  const stdin = ctx.stdin ? await ctx.stdin.readAll() : '';
  try {
    return await new Promise<number>((resolve, reject) => {
      const child = cp.spawn(bin, argv, {
        cwd: cwd!,
        // The host's environment (its PATH finds Nix's helpers), with the box's variables on top,
        // except the box's PATH, which names box directories.
        env: { ...proc.env, ...ctx.env, PATH: proc.env.PATH, HOME: proc.env.HOME },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const onAbort = () => child.kill('SIGINT');
      ctx.signal.addEventListener('abort', onAbort);
      child.stdout!.setEncoding('utf8').on('data', (s: string) => ctx.stdout.write(s));
      child.stderr!.setEncoding('utf8').on('data', (s: string) => ctx.stderr.write(s));
      child.stdin!.end(stdin);
      child.on('error', reject);
      child.on('close', (code, signal) => {
        ctx.signal.removeEventListener('abort', onAbort);
        resolve(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1));
      });
    });
  } finally {
    if (tmp) {
      await copyBack(ctx.vfs, ctx.cwd, tmp, before!, fs);
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }
}
