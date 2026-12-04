import type { Command } from './types.js';

/**
 * Resolves a name the registry has no command for (a command-not-found hook): a command to run
 * for it, or undefined to pass. `env` is the environment the command would run with.
 */
export type CommandFallback = (name: string, env: Record<string, string>) => Command | undefined | Promise<Command | undefined>;

export class CommandRegistry {
  private commands = new Map<string, Command>();
  private lazy = new Map<string, () => Promise<{ default: Command }>>();
  private fallbacks: CommandFallback[] = [];

  register(name: string, command: Command): void {
    this.commands.set(name, command);
  }

  registerLazy(name: string, loader: () => Promise<{ default: Command }>): void {
    this.lazy.set(name, loader);
  }

  unregister(name: string): void {
    this.commands.delete(name);
    this.lazy.delete(name);
  }

  /**
   * Ask `fallback` for names that have no command, after the registered ones (in the order they
   * were added). Its answers aren't remembered. Returns the function that removes it.
   */
  addFallback(fallback: CommandFallback): () => void {
    this.fallbacks.push(fallback);
    return () => {
      this.fallbacks = this.fallbacks.filter((f) => f !== fallback);
    };
  }

  async resolve(name: string, env: Record<string, string> = {}): Promise<Command | undefined> {
    const cmd = this.commands.get(name);
    if (cmd) return cmd;

    const loader = this.lazy.get(name);
    if (loader) {
      const mod = await loader();
      this.commands.set(name, mod.default);
      this.lazy.delete(name);
      return mod.default;
    }

    for (const fallback of this.fallbacks) {
      const found = await fallback(name, env);
      if (found) return found;
    }
    return undefined;
  }

  has(name: string): boolean {
    return this.commands.has(name) || this.lazy.has(name);
  }

  list(): string[] {
    const names = new Set([...this.commands.keys(), ...this.lazy.keys()]);
    return [...names].sort();
  }
}

export function createDefaultRegistry(): CommandRegistry {
  const registry = new CommandRegistry();

  // File system
  registry.registerLazy('ls', () => import('./fs/ls.js'));
  registry.registerLazy('cat', () => import('./fs/cat.js'));
  registry.registerLazy('mkdir', () => import('./fs/mkdir.js'));
  registry.registerLazy('rm', () => import('./fs/rm.js'));
  registry.registerLazy('cp', () => import('./fs/cp.js'));
  registry.registerLazy('mv', () => import('./fs/mv.js'));
  registry.registerLazy('touch', () => import('./fs/touch.js'));
  registry.registerLazy('find', () => import('./fs/find.js'));
  registry.registerLazy('tree', () => import('./fs/tree.js'));
  registry.registerLazy('stat', () => import('./fs/stat.js'));
  registry.registerLazy('ln', () => import('./fs/ln.js'));
  registry.registerLazy('du', () => import('./fs/du.js'));
  registry.registerLazy('df', () => import('./fs/df.js'));
  registry.registerLazy('chmod', () => import('./fs/chmod.js'));
  registry.registerLazy('file', () => import('./fs/file.js'));

  // Text processing
  registry.registerLazy('grep', () => import('./text/grep.js'));
  registry.registerLazy('head', () => import('./text/head.js'));
  registry.registerLazy('tail', () => import('./text/tail.js'));
  registry.registerLazy('wc', () => import('./text/wc.js'));
  registry.registerLazy('sort', () => import('./text/sort.js'));
  registry.registerLazy('uniq', () => import('./text/uniq.js'));
  registry.registerLazy('cut', () => import('./text/cut.js'));
  registry.registerLazy('tr', () => import('./text/tr.js'));
  registry.registerLazy('sed', () => import('./text/sed.js'));
  registry.registerLazy('awk', () => import('./text/awk.js'));

  // I/O utilities
  registry.registerLazy('tee', () => import('./io/tee.js'));
  registry.registerLazy('xargs', () => import('./io/xargs.js'));
  registry.registerLazy('yes', () => import('./io/yes.js'));
  registry.registerLazy('printf', () => import('./io/printf.js'));

  // System
  registry.registerLazy('env', () => import('./system/env.js'));
  registry.registerLazy('sh', async () => ({ default: (await import('./system/sh.js')).sh }));
  registry.registerLazy('bash', async () => ({ default: (await import('./system/sh.js')).bash }));
  registry.registerLazy('uname', () => import('./system/uname.js'));
  registry.registerLazy('date', () => import('./system/date.js'));
  registry.registerLazy('sleep', () => import('./system/sleep.js'));
  registry.registerLazy('uptime', () => import('./system/uptime.js'));
  registry.registerLazy('whoami', () => import('./system/whoami.js'));
  registry.registerLazy('hostname', () => import('./system/hostname.js'));
  registry.registerLazy('free', () => import('./system/free.js'));
  registry.registerLazy('which', async () => ({ default: (await import('./system/which.js')).createWhichCommand(registry) }));

  // Network
  registry.registerLazy('curl', () => import('./net/curl.js'));
  registry.registerLazy('wget', () => import('./net/wget.js'));
  registry.registerLazy('ping', () => import('./net/ping.js'));
  registry.registerLazy('dig', () => import('./net/dig.js'));

  // Archive
  registry.registerLazy('tar', () => import('./archive/tar.js'));
  registry.registerLazy('gzip', () => import('./archive/gzip.js'));
  registry.registerLazy('gunzip', () => import('./archive/gunzip.js'));
  registry.registerLazy('zip', () => import('./archive/zip.js'));
  registry.registerLazy('unzip', () => import('./archive/unzip.js'));

  // System (continued)
  registry.registerLazy('node', () => import('./system/node.js'));

  // Filesystem (continued)
  registry.registerLazy('rmdir', () => import('./fs/rmdir.js'));
  registry.registerLazy('realpath', () => import('./fs/realpath.js'));
  registry.registerLazy('basename', () => import('./fs/basename.js'));
  registry.registerLazy('dirname', () => import('./fs/dirname.js'));
  registry.registerLazy('mktemp', () => import('./fs/mktemp.js'));
  registry.registerLazy('chown', () => import('./fs/chown.js'));

  // Text (continued)
  registry.registerLazy('diff', () => import('./text/diff.js'));
  registry.registerLazy('nl', () => import('./text/nl.js'));
  registry.registerLazy('rev', () => import('./text/rev.js'));
  registry.registerLazy('tac', () => import('./text/tac.js'));
  registry.registerLazy('seq', () => import('./text/seq.js'));
  registry.registerLazy('base64', () => import('./text/base64.js'));
  registry.registerLazy('strings', () => import('./text/strings.js'));

  // System (continued)
  registry.registerLazy('sha256sum', () => import('./system/sha256sum.js'));
  // nano/less/vi/vim, cal, bc, man moved to installable lifo-pkg-* packages
  // (keep-core-light). Install with `lifo install <name>`, or register when
  // embedding (see each package's README).
  registry.registerLazy('sl', () => import('./system/sl.js'));
  // fastfetch/neofetch live in the installable `lifo-pkg-fastfetch` package
  // (keep-core-light). Install with `lifo install fastfetch`, or register it
  // when embedding (see the package README).

  return registry;
}
