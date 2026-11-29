/**
 * Where this package runs (Node or a browser) and how it reaches Node's modules without a browser
 * bundler trying to resolve them.
 */

import type { CommandContext } from '@lifo-sh/core';

/** True when stdin is the terminal itself (not a pipe, a file or captured input). */
export function isTty(ctx: CommandContext): boolean {
  const s = ctx.stdin as unknown as { feed?: unknown; closed?: boolean } | undefined;
  return !!ctx.setRawMode && !!s && typeof s.feed === 'function' && s.closed === false;
}

/**
 * Node (or Bun): a process with worker threads, host sockets and a disk. workerd (Lifo Cloud's
 * workerd boxes, Cloudflare Workers) also has a `process` with versions.node, but none of those,
 * so it takes the browser's paths.
 */
export function isNode(): boolean {
  const g = globalThis as { process?: { versions?: { node?: string } }; window?: unknown; navigator?: { userAgent?: string } };
  return typeof g.window === 'undefined' && !!g.process?.versions?.node && g.navigator?.userAgent !== 'Cloudflare-Workers';
}

/**
 * import() a Node built-in or package by a name kept in a variable, with the hints that keep
 * Vite, webpack and Turbopack from bundling it into a browser build.
 */
export function nodeImport<T = any>(name: string): Promise<T> {
  return import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ name) as Promise<T>;
}

/**
 * Node 24 (V8 13.6) ships JSPI (WebAssembly.Suspending and WebAssembly.promising), which unkernel
 * needs, behind --experimental-wasm-jspi. Setting the flag at run time enables it for the whole
 * process, but the WebAssembly object of a context that already exists keeps its old shape, so the
 * two functions are taken from a fresh context made after the flag. Worker threads started later
 * get them on their own. Node versions that ship JSPI by default skip all of this.
 */
export async function ensureNodeJspi(): Promise<void> {
  const W = WebAssembly as unknown as Record<string, unknown>;
  if (typeof W.Suspending === 'function' && typeof W.promising === 'function') return;
  const v8 = await nodeImport<{ setFlagsFromString(flags: string): void }>('node:v8');
  const vm = await nodeImport<{ runInNewContext(code: string): Record<string, unknown> }>('node:vm');
  v8.setFlagsFromString('--experimental-wasm-jspi');
  const fresh = vm.runInNewContext('WebAssembly');
  if (typeof fresh.Suspending !== 'function' || typeof fresh.promising !== 'function') {
    throw new Error(`this Node (${(globalThis as any).process?.version}) has no JSPI, which the Linux guest needs (Node 24 or newer)`);
  }
  W.Suspending = fresh.Suspending;
  W.promising = fresh.promising;
}
