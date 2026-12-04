/**
 * lifo-pkg-nix: `nix` for Lifo, with real nixpkgs binaries.
 *
 *   nix run nixpkgs#hello
 *   nix run nixpkgs#cowsay -- hello
 *   nix shell nixpkgs#jq nixpkgs#ripgrep -c rg -n TODO .
 *   nix shell nixpkgs#python3            an interactive shell with python3 on PATH (on a terminal)
 *   nix path-info nixpkgs#hello          the store path a name resolves to
 *
 * Programs come prebuilt from cache.nixos.org (aarch64-linux builds) and run in a Linux guest
 * compiled to WebAssembly (unkernel), with the box's files as the guest's file system: the working
 * directory, absolute paths, HOME and /tmp are all the box's. Where the box runs on Linux with a
 * real Nix installed, that Nix runs instead (native.ts).
 *
 * Downloads are kept between runs (Node: ~/.cache/lifo-nix; browsers: the Cache API).
 */

import type { CommandContext } from '@lifo-sh/core';
import { detectNative, runNative } from './native.js';
import { findProgram, mainProgram, prepare, runInGuest, SHELL, isTty } from './run.js';
import { Resolver, parseInstallable, DEFAULT_INDEX_URL } from './resolve.js';
import { defaultCache } from './cache.js';
import { getStore, Guest, UNKERNEL_VERSION } from './guest.js';

export { Guest, UNKERNEL_VERSION, UNKERNEL_CDN, getStore } from './guest.js';
export { setNativeHost, detectNative } from './native.js';
export type { NativeHost } from './native.js';
export { default as nixShell } from './nix-shell.js';
export { alpine, debian, apk, apt, aptGet, linuxCommands, linuxFallback } from './linux.js';

export const VERSION = '0.1.0';

const USAGE = `Usage: nix <command> [options] <installable>...

Commands:
  run <installable> [--] [args...]      run a package's main program
  shell <installable>... [-c cmd args]  run cmd with the packages on PATH (a shell without -c)
  path-info <installable>...            print the store paths they resolve to

Installables: nixpkgs#<attribute> (nixpkgs#jq, nixpkgs#jq^lib, nixpkgs#jq@1.7.1) or /nix/store paths.

This nix runs prebuilt aarch64-linux packages from cache.nixos.org in a Linux guest on
WebAssembly, with the box's files as its file system. It does not evaluate Nix expressions or
build anything; names resolve through the nixpkgs-multiverse index.
Environment: LIFO_NIX_BACKEND=auto|guest|native, LIFO_NIX_FETCH=all|lazy, LIFO_NIX_TIMING=1,
LIFO_NIX_NET=0, LIFO_NIX_WISP=<wisp url> (network in a browser), LIFO_NIX_CACHE=<dir> (Node).
`;

/** Options nix takes anywhere that change nothing here, with how many values follow each. */
const IGNORED: Record<string, number> = {
  '--extra-experimental-features': 1,
  '--experimental-features': 1,
  '--option': 2,
  '--accept-flake-config': 0,
  '--impure': 0,
  '--no-write-lock-file': 0,
  '--refresh': 0,
  '-L': 0,
  '--print-build-logs': 0,
  '-v': 0,
  '--verbose': 0,
  '--quiet': 0,
  '--offline': 0,
};

/** Drop the ignored options that come before `stop` (the program's own arguments are left alone). */
function stripOptions(args: string[], stop: (a: string, i: number) => boolean): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (stop(args[i], i)) return [...out, ...args.slice(i)];
    const n = IGNORED[args[i]];
    if (n !== undefined) {
      i += n;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}

function fail(ctx: CommandContext, msg: string, code = 1): number {
  ctx.stderr.write(`error: ${msg}\n`);
  return code;
}

async function nixRun(ctx: CommandContext, args: string[]): Promise<number> {
  const rest = stripOptions(args, (a) => !a.startsWith('-'));
  const installable = rest[0];
  if (!installable || installable.startsWith('-')) return fail(ctx, 'nix run: missing installable (try nix run nixpkgs#hello)');
  let progArgs = rest.slice(1);
  if (progArgs[0] === '--') progArgs = progArgs.slice(1);
  const p = await prepare(ctx, [installable]);
  return runInGuest(ctx, p, [mainProgram(p.roots[0]), ...progArgs]);
}

async function shellCommand(ctx: CommandContext, args: string[]): Promise<number> {
  const at = args.findIndex((a) => a === '-c' || a === '--command');
  const before = stripOptions(at < 0 ? args : args.slice(0, at), () => false);
  const command = at < 0 ? [] : args.slice(at + 1);
  const unknown = before.find((a) => a.startsWith('-'));
  if (unknown) return fail(ctx, `nix shell: unrecognised flag '${unknown}'`);
  if (!before.length) return fail(ctx, 'nix shell: missing installable (try nix shell nixpkgs#jq -c jq --version)');
  if (at >= 0 && !command.length) return fail(ctx, `nix shell: '${args[at]}' needs a command`);
  const p = await prepare(ctx, before);
  if (!command.length) {
    // An interactive shell on a terminal; otherwise a shell reading its commands from stdin.
    return runInGuest(ctx, p, isTty(ctx) ? [SHELL] : [SHELL, '-s'], { interactiveShell: true });
  }
  if (!findProgram(p, command[0])) {
    return fail(ctx, `unable to execute '${command[0]}': it is not a program of ${before.join(', ')} (only those, and busybox's commands, run in the Nix guest)`, 127);
  }
  return runInGuest(ctx, p, command);
}

async function pathInfo(ctx: CommandContext, args: string[]): Promise<number> {
  const installables = stripOptions(args, () => false).filter((a) => !a.startsWith('-'));
  if (!installables.length) return fail(ctx, 'nix path-info: missing installable');
  const resolver = new Resolver(await defaultCache(ctx.env), ctx.env.LIFO_NIX_INDEX_URL || DEFAULT_INDEX_URL);
  const store = await getStore(ctx.env);
  for (const text of installables) {
    const r = await resolver.resolve(parseInstallable(text));
    ctx.stdout.write(`${(await store.narinfo(r.digest)).storePath}\n`);
  }
  return 0;
}

export default async function nix(ctx: CommandContext): Promise<number> {
  const args = stripOptions([...ctx.args], (a) => !a.startsWith('-') || a === '--version' || a === '--help' || a === '-h');
  const sub = args[0];
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    ctx.stdout.write(USAGE);
    return sub ? 0 : 1;
  }
  try {
    // On a host with its own Nix everything goes to it, --version included (it says which Nix runs).
    const native = await detectNative(ctx.env);
    if (native) return await runNative(ctx, native, [...ctx.args]);
    switch (sub) {
      case '--version':
        ctx.stdout.write(`nix (Lifo) ${VERSION}, lifo-pkg-nix on unkernel ${UNKERNEL_VERSION} (aarch64-linux)\n`);
        return 0;
      case 'run':
        return await nixRun(ctx, args.slice(1));
      case 'shell':
        return await shellCommand(ctx, args.slice(1));
      case 'path-info':
        return await pathInfo(ctx, args.slice(1));
      case 'build':
      case 'develop':
      case 'eval':
      case 'profile':
      case 'flake':
      case 'search':
        return fail(ctx, `'nix ${sub}' is not supported in the Lifo guest (only run, shell and path-info: prebuilt packages, no evaluation or builds)`);
      default:
        return fail(ctx, `'${sub}' is not a recognised command (try nix --help)`);
    }
  } catch (e) {
    return fail(ctx, (e as Error).message);
  }
}

/** Stop the guest this thread booted (tests, and pages that are done with it). */
export const shutdown = (): Promise<void> => Guest.shutdown();
