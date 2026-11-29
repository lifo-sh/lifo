/**
 * What `nix run`, `nix shell` and `nix-shell -p` share: resolve the installables, fetch their
 * closures into the store, and run a program in the guest with the box as its file system.
 */

import type { CommandContext } from '@lifo-sh/core';
import { Guest, getStore, wantsNetwork, type RunRequest } from './guest.js';
import { programsOf, type NarNode } from './nar.js';
import type { NarInfo } from './narinfo.js';
import { Resolver, parseInstallable, DEFAULT_INDEX_URL, type Resolved } from './resolve.js';
import { defaultCache } from './cache.js';
import { HELPER_BIN, type NixStore } from './store.js';

export interface Prepared {
  guest: Guest;
  roots: Array<{ resolved: Resolved; info: NarInfo; root: NarNode }>;
  /** nixpkgs' CA bundle in the store, when the guest has a network (fetched when a program opens it). */
  caBundle: string | null;
}

/**
 * nixpkgs' CA certificates (cacert), for HTTPS from the guest: its closure goes into the store
 * without downloading, and the bundle downloads the first time a program opens it.
 */
async function caBundle(resolver: Resolver, store: NixStore): Promise<string | null> {
  try {
    const r = await resolver.resolve(parseInstallable('nixpkgs#cacert'));
    store.add(await store.closure([r.digest]));
    return `${(await store.narinfo(r.digest)).storePath}/etc/ssl/certs/ca-bundle.crt`;
  } catch {
    return null;
  }
}

const MiB = 1024 * 1024;
const fmtMiB = (n: number) => `${(n / MiB).toFixed(1)} MiB`;

/** True when stdin is the terminal itself (not a pipe, a file or captured input). */
export function isTty(ctx: CommandContext): boolean {
  const s = ctx.stdin as unknown as { feed?: unknown; closed?: boolean } | undefined;
  return !!ctx.setRawMode && !!s && typeof s.feed === 'function' && s.closed === false;
}

function verbose(ctx: CommandContext): boolean {
  return !!ctx.stderr.isTTY || ctx.env.LIFO_NIX_VERBOSE === '1';
}

/**
 * Resolve `installables`, boot the guest and fetch the closures (all of it by default; with
 * LIFO_NIX_FETCH=lazy only the selected paths before the program starts, the rest as the guest
 * opens them).
 */
export async function prepare(ctx: CommandContext, installables: string[], bare = false): Promise<Prepared> {
  const env = ctx.env;
  const timing = env.LIFO_NIX_TIMING === '1';
  const t0 = Date.now();
  const marks: string[] = [];
  const mark = (what: string, since: number) => marks.push(`${what} ${Date.now() - since} ms`);

  // The guest boots while the closure resolves and downloads.
  const booting = Guest.get({ env });
  booting.catch(() => {});

  const resolver = new Resolver(await defaultCache(env), env.LIFO_NIX_INDEX_URL || DEFAULT_INDEX_URL);
  const store = await getStore(env);
  const ca = wantsNetwork(env) ? caBundle(resolver, store) : Promise.resolve(null);
  const resolved = await Promise.all(installables.map((text) => resolver.resolve(parseInstallable(text, bare))));
  mark('resolve', t0);

  const t1 = Date.now();
  const closure = await store.closure(resolved.map((r) => r.digest));
  store.add(closure);
  mark(`closure (${closure.length} paths)`, t1);

  const t2 = Date.now();
  const before = { ...store.stats };
  const onEvent = verbose(ctx)
    ? (e: { type: string; info: NarInfo; bytes: number }) => {
        if (e.type === 'download') ctx.stderr.write(`copying path '${e.info.storePath}' from '${store.substituter}' (${fmtMiB(e.bytes)})\n`);
      }
    : undefined;
  store.onEvent = onEvent;
  const rootInfos = await Promise.all(resolved.map((r) => store.narinfo(r.digest)));
  const lazy = env.LIFO_NIX_FETCH === 'lazy';
  // Selected paths first, then the rest, largest first.
  const rest = closure.filter((i) => !rootInfos.some((r) => r.basename === i.basename)).sort((a, b) => b.fileSize - a.fileSize);
  store.prefetch([...rootInfos.map((i) => i.basename), ...rest.map((i) => i.basename)]);
  const roots = await Promise.all(
    resolved.map(async (r, i) => ({ resolved: r, info: rootInfos[i], root: (await store.load(rootInfos[i].basename)).root })),
  );
  if (!lazy) await Promise.all(closure.map((i) => store.load(i.basename)));
  const got = {
    bytes: store.stats.downloadedBytes - before.downloadedBytes,
    downloaded: store.stats.downloadedPaths - before.downloadedPaths,
    cached: store.stats.cachedPaths - before.cachedPaths,
  };
  mark(`fetch (${got.downloaded} downloaded, ${fmtMiB(got.bytes)}; ${got.cached} from cache${lazy ? '; lazy' : ''})`, t2);

  const t3 = Date.now();
  const guest = await booting;
  mark(`guest (boot took ${guest.bootMs} ms)`, t3);
  store.onEvent = undefined;
  if (timing) ctx.stderr.write(`nix: ${marks.join(', ')}\n`);
  return { guest, roots, caBundle: guest.net ? await ca : null };
}

/** nix's split of a store name into package name and version: the version starts at the first "-<digit>". */
export function pnameOf(name: string): string {
  const m = /-\d/.exec(name);
  return m ? name.slice(0, m.index) : name;
}

/** The program `nix run` runs: bin/<attr>, bin/<pname>, or the only program there is. */
export function mainProgram(p: Prepared['roots'][number]): string {
  const programs = programsOf(p.root);
  const name = p.info.basename.slice(33);
  const candidates = [p.resolved.attr?.split('.').pop(), pnameOf(name)].filter(Boolean) as string[];
  for (const c of candidates) if (programs.includes(c)) return `${p.info.storePath}/bin/${c}`;
  if (programs.length === 1) return `${p.info.storePath}/bin/${programs[0]}`;
  if (!programs.length) throw new Error(`'${p.resolved.text}' (${p.info.storePath}) has no programs in bin/`);
  throw new Error(
    `unable to tell which program of '${p.resolved.text}' to run (it has ${programs.join(', ')}); ` +
      `use: nix shell ${p.resolved.text} -c <program>`,
  );
}

/** The bin directories of the selected packages, for PATH. */
export function binPath(p: Prepared): string[] {
  return p.roots.filter((r) => programsOf(r.root).length).map((r) => `${r.info.storePath}/bin`);
}

/** Whether `cmd` runs in the guest: a program of a selected package, a busybox applet, or a path. */
export function findProgram(p: Prepared, cmd: string): boolean {
  if (cmd.includes('/')) return true;
  return p.roots.some((r) => programsOf(r.root).includes(cmd)) || p.guest.applets.has(cmd);
}

/** Run `argv` in the guest, with the context's files, streams and terminal. */
export async function runInGuest(ctx: CommandContext, p: Prepared, argv: string[], opts: { interactiveShell?: boolean } = {}): Promise<number> {
  const tty = isTty(ctx) && ctx.stdout.isTTY !== false;
  const t0 = Date.now();
  let stdin: Uint8Array | null = null;
  if (!tty && ctx.stdin && !isTty(ctx)) stdin = new TextEncoder().encode(await ctx.stdin.readAll());
  const req: RunRequest = {
    vfs: ctx.vfs,
    cwd: ctx.cwd,
    env: opts.interactiveShell ? { ...ctx.env, PS1: '\\[\\e[1;32m\\][nix-shell:\\w]\\$\\[\\e[0m\\] ' } : ctx.env,
    argv,
    path: binPath(p),
    caBundle: p.caBundle,
    stdin,
    stdout: (s) => ctx.stdout.write(s),
    stderr: (s) => ctx.stderr.write(s),
    signal: ctx.signal,
  };
  if (tty) {
    req.tty = {
      cols: parseInt(ctx.env.COLUMNS || '80', 10) || 80,
      rows: parseInt(ctx.env.LINES || '24', 10) || 24,
      input: () => ctx.stdin!.read(),
    };
  }
  if (tty) ctx.setRawMode!(true);
  try {
    return await p.guest.run(req);
  } finally {
    if (tty) ctx.setRawMode!(false);
    if (ctx.env.LIFO_NIX_TIMING === '1') ctx.stderr.write(`nix: run ${Date.now() - t0} ms\n`);
  }
}

/** The shell `nix shell` and `nix-shell` start without a command: busybox's, on the guest's terminal. */
export const SHELL = `${HELPER_BIN}/sh`;
