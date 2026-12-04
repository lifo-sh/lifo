// lifo-pkg-nix's commands for a playground box: nix and nix-shell (nixpkgs), alpine and apk
// (Alpine), debian, apt and apt-get (Debian). They share one Linux guest compiled to WebAssembly,
// loaded the first time one of them runs; the kernel (about 12 MB) and the packages download only
// then. The guest reaches the internet through the page's relay when there is one. With
// LIFO_LINUX=alpine (or debian) set, commands Lifo doesn't have run from that distro.
import type { Command, CommandContext } from '@lifo-sh/core';
import { relayUrl } from './site';

type Fallback = (name: string, env: Record<string, string>) => Command | undefined | Promise<Command | undefined>;

const withRelay = async (ctx: CommandContext) => {
  if (!ctx.env.LIFO_NIX_WISP) {
    const url = await relayUrl();
    if (url) ctx.env = { ...ctx.env, LIFO_NIX_WISP: url };
  }
  return ctx;
};

export const LINUX_COMMANDS = ['nix', 'nix-shell', 'alpine', 'debian', 'apk', 'apt', 'apt-get'] as const;

/** Register the Linux commands (and the LIFO_LINUX fallback) through a box's register functions. */
export function registerLinuxCommands(register: (name: string, command: Command) => void, addFallback?: (fallback: Fallback) => unknown): void {
  register('nix', async (ctx) => (await import('lifo-pkg-nix')).default(await withRelay(ctx)));
  register('nix-shell', async (ctx) => (await import('lifo-pkg-nix')).nixShell(await withRelay(ctx)));
  const linux = () => import('lifo-pkg-nix/linux');
  for (const name of ['alpine', 'debian', 'apk', 'apt', 'apt-get'] as const) {
    register(name, async (ctx) => (await linux()).linuxCommands[name](await withRelay(ctx)));
  }
  addFallback?.(async (name, env) => {
    if (env.LIFO_LINUX !== 'alpine' && env.LIFO_LINUX !== 'debian') return undefined;
    const command = (await linux()).linuxFallback(name, env);
    return command && (async (ctx: CommandContext) => command(await withRelay(ctx)));
  });
}
