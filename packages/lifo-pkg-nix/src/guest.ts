/**
 * The Linux guest that runs Nix programs: unkernel (https://github.com/pithings/unkernel), a Linux
 * kernel compiled to WebAssembly whose built-in CPU emulator runs unmodified aarch64 programs.
 *
 * One guest per JavaScript thread (unkernel's limit), booted on first use with no distro: only
 * its small base system (busybox and its own tools), which boots in well under a second. It
 * mounts the Nix store (store.ts) read-only at /nix for its whole life.
 *
 * Each run mounts the box's files (boxfs.ts) at a fresh mount point, and starts the program in a
 * new mount namespace whose root is that mount, with the guest's /dev, /proc, /sys and /nix
 * bound into it:
 *
 *   unshare -m sh -c 'mount --rbind /dev $R/dev; mount -t proc proc $R/proc; ...;
 *                     exec nsenter -r$R -w$R$CWD <program> <args>'
 *
 * so the program sees the box as its file system, the box's working directory as its own, and
 * the store at /nix/store where its binaries expect it. The namespace, and the binds in it, go
 * away with the program; the mount is then unmounted, so the next run reads the box afresh.
 *
 * In Node the kernel runs in a worker thread (Lifo's own event loop stays free); in a browser it
 * runs on the page's thread, loaded from the jsDelivr CDN rather than bundled.
 *
 * The same guest runs Alpine and Debian (distro.ts): each distro is attached to it on first use,
 * and its programs run in namespaces whose root is the distro, next to Nix programs whose root
 * is the box. withBox() is what both kinds of run share.
 */

import type { KernelHandle } from 'unkernel';
import type { VFS } from '@lifo-sh/core';
import { BoxFs } from './boxfs.js';
import { HELPER_BIN, NixStore } from './store.js';
import { defaultCache } from './cache.js';
import { ensureNodeJspi, isNode, nodeImport } from './platform.js';

export const UNKERNEL_VERSION = '0.2.0-261128-df6d726';
export const UNKERNEL_CDN = `https://cdn.jsdelivr.net/npm/unkernel@${UNKERNEL_VERSION}/dist/web.mjs`;

/** The guest's DNS server on unkernel's user-mode network (its NetStack). */
export const GUEST_DNS = '10.0.2.3';

type Sdk = typeof import('unkernel');

export interface GuestOptions {
  env: Record<string, string>;
  log?: (msg: string) => void;
}

/** A program's streams: what it reads, where its output goes, and how it is stopped. */
export interface GuestIo {
  /** Bytes for stdin (then end of file), or null for none. */
  stdin: Uint8Array | null;
  /** Run on a pseudo-terminal of this size, with `input` feeding it keystrokes. */
  tty?: { cols: number; rows: number; input: () => Promise<string | null> };
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  signal: AbortSignal;
}

export interface RunRequest extends GuestIo {
  vfs: VFS;
  cwd: string;
  env: Record<string, string>;
  /** The program (a name looked up in `path` inside the box, or an absolute path) and its arguments. */
  argv: string[];
  /** PATH inside the box: the selected packages' bin directories. Busybox's applets come last. */
  path: string[];
  /** A CA bundle in the store: SSL_CERT_FILE, and /etc/ssl/certs/ca-certificates.crt if the box has none. */
  caBundle?: string | null;
}

let current: Promise<Guest> | null = null;
let sharedStore: Promise<NixStore> | null = null;

/** The store of this thread, which the guest mounts at /nix. Closures can be fetched before the guest boots. */
export function getStore(env: Record<string, string>): Promise<NixStore> {
  sharedStore ??= (async () =>
    new NixStore({
      cache: await defaultCache(env),
      substituter: env.LIFO_NIX_SUBSTITUTER || undefined,
      trustedKeys: env.LIFO_NIX_TRUSTED_KEYS ? env.LIFO_NIX_TRUSTED_KEYS.split(/\s+/).filter(Boolean) : undefined,
    }))();
  return sharedStore;
}

/** Whether the guest gets a network: in Node (host sockets), or in a browser given a Wisp relay. */
export function wantsNetwork(env: Record<string, string>): boolean {
  return env.LIFO_NIX_NET !== '0' && (isNode() || !!env.LIFO_NIX_WISP);
}

/** The unkernel SDK: the npm package in Node, the CDN's copy in a browser (loaded once). */
export async function loadSdk(env: Record<string, string>): Promise<Sdk> {
  if (isNode()) {
    await ensureNodeJspi();
    return nodeImport<Sdk>('unkernel');
  }
  return import(/* @vite-ignore */ /* webpackIgnore: true */ env.LIFO_NIX_UNKERNEL_URL || UNKERNEL_CDN) as Promise<Sdk>;
}

export class Guest {
  /** Busybox's applet names, which run as programs in every box (sh, env, cat, ...). */
  applets = new Set<string>();
  private seq = 0;
  /** What to undo before the guest stops (distros attached to it: their disks and locks). */
  private cleanups: Array<() => Promise<void>> = [];

  private constructor(
    readonly sdk: Sdk,
    readonly kernel: KernelHandle,
    readonly store: NixStore,
    readonly net: boolean,
    readonly bootMs: number,
  ) {}

  /** The guest of this thread, booted on first use. */
  static get(opts: GuestOptions): Promise<Guest> {
    current ??= Guest.boot(opts).catch((e) => {
      current = null;
      throw e;
    });
    return current;
  }

  private static async boot(opts: GuestOptions): Promise<Guest> {
    const { env } = opts;
    const t0 = Date.now();
    const sdk = await loadSdk(env);
    if (!isNode()) {
      const support = await sdk.checkSupport();
      if (!support.ok) throw new Error(`this browser can't run the Linux guest: ${support.problems.join('; ')} (Chrome or Edge 137+, Firefox 153+, Safari 27+)`);
    }
    const store = await getStore(env);
    const node = isNode();
    const wisp = env.LIFO_NIX_WISP;
    const net = !wantsNetwork(env) ? undefined : node ? { kind: 'net' as const, backend: { kind: 'direct' as const } } : sdk.wispBackend(wisp!);
    const log = opts.log ?? ((m: string) => env.LIFO_NIX_DEBUG && console.error(`[unkernel] ${m}`));
    const memoryMiB = Number(env.LIFO_NIX_MEMORY_MIB) || undefined;
    const kernel = await sdk.createKernel({
      // Node: a worker thread, so a busy guest doesn't stall Lifo. Browsers: the page's thread,
      // since the SDK's worker would have to come from the CDN's origin.
      worker: node && env.LIFO_NIX_WORKER !== '0',
      ...(net ? { net } : {}),
      ...(memoryMiB ? { memoryMiB } : {}),
      mounts: { '/nix': { fs: store.fs(), readOnly: true, requestTimeout: 0 } },
      log,
    } as Parameters<Sdk['createKernel']>[0]);
    const guest = new Guest(sdk, kernel, store, !!net, Date.now() - t0);
    const list = await kernel.exec('/bin/busybox', ['--list']);
    for (const name of list.stdout.split('\n')) if (name) guest.applets.add(name);
    return guest;
  }

  /** Stop the guest of this thread (tests; a page that is done with it). */
  static async shutdown(): Promise<void> {
    const g = current;
    current = null;
    if (!g) return;
    const guest = await g.catch(() => null);
    if (!guest) return;
    for (const undo of guest.cleanups.splice(0).reverse()) await undo().catch(() => {});
    await guest.kernel.exec('/bin/poweroff', ['-f']).catch(() => {});
    await Promise.race([guest.kernel.exited, new Promise((r) => setTimeout(r, 2000))]);
    try {
      guest.kernel.stop();
    } catch {
      // Already gone.
    }
  }

  /** Run `undo` before this guest stops (Guest.shutdown). */
  onShutdown(undo: () => Promise<void>): void {
    this.cleanups.push(undo);
  }

  private boxFs(vfs: VFS, caBundle: string | null): BoxFs {
    const links: Record<string, string> = { '/bin/sh': `${HELPER_BIN}/sh`, '/usr/bin/env': `${HELPER_BIN}/env` };
    if (caBundle) {
      links['/etc/ssl/certs/ca-certificates.crt'] = caBundle;
      links['/etc/ssl/certs/ca-bundle.crt'] = caBundle;
    }
    const files: Record<string, string> = {
      '/etc/passwd': 'root:x:0:0:root:/root:/bin/sh\nnobody:x:65534:65534:nobody:/var/empty:/bin/sh\n',
      '/etc/group': 'root:x:0:\nnogroup:x:65534:\n',
    };
    if (this.net) files['/etc/resolv.conf'] = `nameserver ${GUEST_DNS}\n`;
    return new BoxFs(vfs, {
      mountPoints: ['/nix', '/proc', '/dev', '/sys'],
      files,
      links,
    });
  }

  /** Run a program with the box as its file system. Resolves with its exit status. */
  async run(req: RunRequest): Promise<number> {
    return this.withBox(this.boxFs(req.vfs, req.caBundle ?? null), req, (root) => {
      const script = [
        'R=$1; W=$2; shift 2',
        `/bin/mount --rbind /dev "$R/dev" && /bin/mount -t proc proc "$R/proc" && /bin/mount -t sysfs sysfs "$R/sys" && /bin/mount --bind /nix "$R/nix" && /bin/mount --bind /bin "$R${HELPER_BIN}" || exit 125`,
        'exec /bin/nsenter -r"$R" -w"$R$W" "$@"',
      ].join('\n');
      const args = ['-m', '/bin/sh', '-c', script, 'sh', root, req.cwd === '/' ? '' : req.cwd, ...req.argv];
      const env = guestEnv(req.env, [...req.path, HELPER_BIN]);
      if (req.caBundle) {
        env.SSL_CERT_FILE ??= req.caBundle;
        env.NIX_SSL_CERT_FILE ??= req.caBundle;
      }
      return { args, env };
    });
  }

  /**
   * Mount `fs` (the box's files) at a fresh path, start `/bin/unshare` with the arguments and
   * environment `build` makes for that path, and unmount it once the program has ended (after
   * writing back what it left buffered). Resolves with the exit status.
   */
  async withBox(fs: BoxFs, io: GuestIo, build: (root: string) => { args: string[]; env: Record<string, string> }): Promise<number> {
    const root = `/lifo/run${++this.seq}`;
    const mount = await this.kernel.mount(root, fs);
    try {
      const { args, env } = build(root);
      return io.tty ? await this.runPty(args, env, io) : await this.runPipes(args, env, io);
    } finally {
      fs.flushAll();
      await mount.unmount().catch(() => {});
    }
  }

  private async runPipes(args: string[], env: Record<string, string>, req: GuestIo): Promise<number> {
    const sub = await this.kernel.spawn('/bin/unshare', args, { pty: false, env, cwd: '/' });
    const onAbort = () => {
      sub.kill('SIGINT');
      setTimeout(() => sub.kill('SIGKILL'), 1000);
    };
    req.signal.addEventListener('abort', onAbort);
    try {
      const feed = (async () => {
        const w = sub.stdin.getWriter();
        try {
          if (req.stdin?.byteLength) await w.write(req.stdin);
          await w.close();
        } catch {
          // The program ended without reading its input.
        }
      })();
      await Promise.all([pipe(sub.stdout, req.stdout), pipe(sub.stderr, req.stderr), feed]);
      return exitStatus(await sub.ended);
    } finally {
      req.signal.removeEventListener('abort', onAbort);
    }
  }

  private async runPty(args: string[], env: Record<string, string>, req: GuestIo): Promise<number> {
    const tty = req.tty!;
    const pty = await this.kernel.spawn('/bin/unshare', args, { cols: tty.cols, rows: tty.rows, env, cwd: '/' });
    let done = false;
    const onAbort = () => pty.kill('SIGINT');
    req.signal.addEventListener('abort', onAbort);
    // Keystrokes go to the guest's terminal until the program ends.
    const typing = (async () => {
      while (!done) {
        const s = await tty.input();
        if (s === null || done) break;
        await pty.write(s).catch(() => {});
      }
    })();
    try {
      await pipe(pty.output, req.stdout);
      return exitStatus(await pty.ended);
    } finally {
      done = true;
      req.signal.removeEventListener('abort', onAbort);
      void typing;
    }
  }
}

/** The environment a program gets: the box's, with PATH replaced and names the guest refuses dropped. */
function guestEnv(env: Record<string, string>, path: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || v.includes('\0')) continue;
    out[k] = v;
  }
  out.PATH = path.join(':');
  // glibc in nixpkgs has no locale archive; C.UTF-8 is built in. Other locales would fall back to
  // "C" with a warning from some programs.
  if (!out.LANG || !/^(C|POSIX|C\.UTF-8)$/i.test(out.LANG)) out.LANG = 'C.UTF-8';
  delete out.LC_ALL;
  out.HOME ??= '/root';
  return out;
}

async function pipe(stream: ReadableStream<Uint8Array>, write: (s: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const s = decoder.decode(value, { stream: true });
      if (s) write(s);
    }
  } catch {
    // The session was lost; `ended` says how.
  }
  const tail = decoder.decode();
  if (tail) write(tail);
}

function exitStatus(end: { type: string; code?: number; signal?: number }): number {
  if (end.type === 'exit') return end.code ?? 0;
  if (end.type === 'signal') return 128 + (end.signal ?? 0);
  return 1;
}
