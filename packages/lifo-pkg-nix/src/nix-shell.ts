/**
 * `nix-shell -p`: the older command for the same thing as `nix shell`, with bare attribute names.
 *
 *   nix-shell -p jq ripgrep --run 'rg -c foo . | jq -R .'
 *   nix-shell -p cowsay                     an interactive shell (on a terminal)
 *
 * --run and --command run the line with busybox's sh (nixpkgs' nix-shell uses bash; add
 * `-p bashInteractive` and call bash for bash syntax). Shell files (shell.nix) need Nix
 * evaluation and aren't supported in the guest.
 */

import type { CommandContext } from '@lifo-sh/core';
import { detectNative, runNative } from './native.js';
import { prepare, runInGuest, SHELL, isTty } from './run.js';

const USAGE = `Usage: nix-shell -p <attribute>... [--run <command> | --command <command>]
`;

export default async function nixShell(ctx: CommandContext): Promise<number> {
  const args = [...ctx.args];
  if (args[0] === '--help' || args[0] === '-h') {
    ctx.stdout.write(USAGE);
    return 0;
  }
  try {
    const native = await detectNative(ctx.env);
    if (native) return await runNative(ctx, native, args, 'nix-shell');

    const packages: string[] = [];
    let run: string | null = null;
    let inPackages = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-p' || a === '--packages') inPackages = true;
      else if (a === '--run' || a === '--command') {
        run = args[++i] ?? '';
        inPackages = false;
      } else if (a === '--pure' || a === '--quiet' || a === '-Q') {
        // PATH is only the packages already; nothing to do.
      } else if (a === '-I' || a === '--arg' || a === '--argstr' || a === '--option') {
        i += a === '-I' ? 1 : 2;
      } else if (a.startsWith('-')) {
        ctx.stderr.write(`error: nix-shell: unsupported option '${a}'\n`);
        return 1;
      } else if (inPackages) packages.push(a);
      else {
        ctx.stderr.write(`error: nix-shell: '${a}': shell files need Nix evaluation, which the Lifo guest doesn't do; use -p <packages>\n`);
        return 1;
      }
    }
    if (!packages.length) {
      ctx.stderr.write(USAGE);
      return 1;
    }
    const p = await prepare(ctx, packages, true);
    if (run !== null) return await runInGuest(ctx, p, [SHELL, '-c', run]);
    return await runInGuest(ctx, p, isTty(ctx) ? [SHELL] : [SHELL, '-s'], { interactiveShell: true });
  } catch (e) {
    ctx.stderr.write(`error: ${(e as Error).message}\n`);
    return 1;
  }
}
