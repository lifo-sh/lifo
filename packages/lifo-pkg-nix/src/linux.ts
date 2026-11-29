/**
 * Linux distros in a box: `alpine` and `debian`, and their package managers `apk`, `apt` and
 * `apt-get`, with the real Alpine 3.24 and Debian 13 userlands that unkernel boots.
 *
 *   alpine                             an interactive shell (on a terminal)
 *   alpine -c 'apk add jq && jq . data.json'
 *   alpine ffmpeg -version             a program, with its arguments
 *   apk add ffmpeg                     installs into Alpine (kept between runs)
 *   apt install sqlite3                installs into Debian
 *   alpine --reset                     throw the installed packages away
 *
 * Programs run in the same Linux guest as `nix` (guest.ts), each in its own mount namespace
 * whose root is the distro (distro.ts), with the box's /home, /tmp and other top-level
 * directories bound in, so they read and write the box's files and start in its working
 * directory. Nothing loads until one of these commands runs.
 *
 * With LIFO_LINUX=alpine (or debian) in the environment, linuxFallback() runs a command Lifo
 * doesn't have from that distro, installing its package first when the distro knows which
 * (unkernel's command-not-found helpers). It needs a shell whose command registry takes a
 * fallback (CommandRegistry.addFallback in @lifo-sh/core).
 */

import type { Command, CommandContext } from '@lifo-sh/core';
import { Guest, UNKERNEL_VERSION } from './guest.js';
import { attach, describe, DISTROS, isDistro, resetLayer, runIn, type Attached, type DistroName, type DistroSpec } from './distro.js';
import { detectNativeDistro, runNativeDistro } from './distro-native.js';
import { isTty } from './run.js';

export { DISTROS, isDistro, type DistroName } from './distro.js';

function verbose(ctx: CommandContext): boolean {
  return !!ctx.stderr.isTTY || ctx.env.LIFO_LINUX_VERBOSE === '1';
}

const seen = new WeakSet<Attached>();

/** Boot the guest (if it isn't up) and attach the distro (if it isn't attached). */
async function ready(ctx: CommandContext, spec: DistroSpec): Promise<Attached> {
  const say = verbose(ctx) ? (m: string) => ctx.stderr.write(`${spec.name}: ${m}\n`) : () => {};
  const t0 = Date.now();
  const a = await attach(Guest.get({ env: ctx.env }), spec, ctx.env, say);
  const first = !seen.has(a);
  seen.add(a);
  if (first && a.notice) ctx.stderr.write(`${spec.name}: note: ${a.notice}\n`);
  if (ctx.env.LIFO_LINUX_TIMING === '1') ctx.stderr.write(`${spec.name}: ready in ${Date.now() - t0} ms${first ? ` (${a.marks.join(', ')})` : ''}\n`);
  return a;
}

interface RunOptions {
  /** An interactive shell on the terminal (with a prompt naming the distro). */
  shell?: boolean;
}

/** The interactive shell's arguments and rc file (sourced after /etc/profile, for the prompt). */
function interactive(spec: DistroSpec, tty: boolean): { argv: string[]; rc: string; env: Record<string, string> } {
  const rc = [
    '[ -r /etc/profile ] && . /etc/profile >/dev/null 2>&1',
    `PS1='\\[\\e[${spec.color}m\\]${spec.name}\\[\\e[0m\\]:\\[\\e[1;36m\\]\\w\\[\\e[0m\\]# '`,
  ].join('\n');
  if (!tty) return { argv: [spec.shell, '-s'], rc: '', env: {} };
  if (spec.shell.endsWith('bash')) return { argv: [spec.shell, '--rcfile', '/run/lifo-rc', '-i'], rc, env: {} };
  return { argv: [spec.shell, '-i'], rc, env: { ENV: '/run/lifo-rc' } };
}

/** Run `argv` in the distro with the context's files, streams and terminal (an interactive shell for null). */
export async function runDistro(ctx: CommandContext, spec: DistroSpec, argv: string[] | null, opts: RunOptions = {}): Promise<number> {
  const tty = isTty(ctx) && ctx.stdout.isTTY !== false;
  const native = await detectNativeDistro(spec, ctx.env);
  if (native) return runNativeDistro(ctx, spec, native, argv);

  let stdin: Uint8Array | null = null;
  if (!tty && ctx.stdin && !isTty(ctx)) stdin = new TextEncoder().encode(await ctx.stdin.readAll());
  let env = ctx.env;
  let rc: string | undefined;
  if (argv === null) {
    const sh = interactive(spec, tty);
    argv = sh.argv;
    rc = sh.rc;
    env = { ...env, ...sh.env };
  }
  const a = await ready(ctx, spec);
  if (opts.shell && tty) {
    ctx.stderr.write(`\x1b[2m${spec.title} (${a.imageId}) in the Linux guest; the box's files are at their usual paths. exit to leave.\x1b[0m\n`);
  }
  const t0 = Date.now();
  if (tty) ctx.setRawMode!(true);
  try {
    return await runIn(a, {
      vfs: ctx.vfs,
      cwd: ctx.cwd,
      env,
      argv,
      rc,
      stdin,
      stdout: (s) => ctx.stdout.write(s),
      stderr: (s) => ctx.stderr.write(s),
      signal: ctx.signal,
      tty: tty
        ? {
            cols: parseInt(ctx.env.COLUMNS || '80', 10) || 80,
            rows: parseInt(ctx.env.LINES || '24', 10) || 24,
            input: () => ctx.stdin!.read(),
          }
        : undefined,
    });
  } finally {
    if (tty) ctx.setRawMode!(false);
    if (ctx.env.LIFO_LINUX_TIMING === '1') ctx.stderr.write(`${spec.name}: run ${Date.now() - t0} ms\n`);
  }
}

function usage(spec: DistroSpec): string {
  const pm = spec.name === 'alpine' ? 'apk' : 'apt';
  return `Usage: ${spec.name} [program [args...]]
       ${spec.name} -c '<command line>' [arg0 [args...]]
       ${spec.name} --info | --reset

Runs programs from ${spec.title} (unkernel's image, with ${pm}) in a Linux guest on WebAssembly,
against the box's files: /home, /tmp and the working directory are the box's. What ${pm}
installs is kept between runs, for every box on this machine (or site).

  ${spec.name}                       an interactive shell (on a terminal), else a script on stdin
  ${spec.name} -c '<command line>'   run it with ${spec.shell}
  ${spec.name} <program> [args]      run a program
  ${spec.name} --info                where the image and the writable layer are
  ${spec.name} --reset               throw away what was installed and changed (back to the image)

Environment: LIFO_LINUX=${spec.name} runs commands Lifo doesn't have from ${spec.title};
LIFO_LINUX_PERSIST=0 keeps changes in memory only; LIFO_LINUX_TIMING=1 prints timings;
LIFO_LINUX_BACKEND=auto|guest|native (native: the host's own ${spec.title}, in a container).
`;
}

/** The `alpine` or `debian` command. */
export function distroCommand(name: DistroName): Command {
  const spec = DISTROS[name];
  return async (ctx: CommandContext): Promise<number> => {
    const args = [...ctx.args];
    let i = 0;
    let line: string | null = null;
    try {
      for (; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
          i++;
          break;
        }
        if (a === '-h' || a === '--help') {
          ctx.stdout.write(usage(spec));
          return 0;
        }
        if (a === '--version') {
          ctx.stdout.write(`${spec.name} (Lifo): ${spec.title} from unkernel ${UNKERNEL_VERSION}, aarch64\n`);
          return 0;
        }
        if (a === '--reset') {
          ctx.stdout.write(`${spec.name}: ${await resetLayer(spec, ctx.env)}; the next run starts from the ${spec.title} image\n`);
          return 0;
        }
        if (a === '--info') {
          const native = await detectNativeDistro(spec, ctx.env);
          ctx.stdout.write(native ? `${spec.name}: the host's own ${native.pretty} (native; LIFO_LINUX_BACKEND=guest for the guest)\n` : await describe(spec, ctx.env));
          return 0;
        }
        if (a === '-c') {
          if (args[i + 1] === undefined) {
            ctx.stderr.write(`${spec.name}: -c needs a command line\n`);
            return 2;
          }
          line = args[i + 1];
          i += 2;
          break;
        }
        if (a.startsWith('-')) {
          ctx.stderr.write(`${spec.name}: unknown option '${a}' (try ${spec.name} --help)\n`);
          return 2;
        }
        break;
      }
      const rest = args.slice(i);
      if (line !== null) return await runDistro(ctx, spec, [spec.shell, '-c', line, ...rest]);
      if (rest.length) return await runDistro(ctx, spec, rest);
      return await runDistro(ctx, spec, null, { shell: true });
    } catch (e) {
      ctx.stderr.write(`${spec.name}: ${(e as Error).message}\n`);
      return 1;
    }
  };
}

/**
 * apk, with the community repository added the first time a package isn't in main (Alpine's
 * image starts with main only, which keeps apk fast; unkernel's shells add community the same
 * way, from /etc/kw-apk-lazy).
 */
const APK = `case " $* " in *" add "*) ;; *) exec apk "$@" ;; esac
grep -qs '/community$' /etc/apk/repositories && exec apk "$@"
[ -x /etc/kw-apk-enable ] || exec apk "$@"
e=/run/lifo-apk.$$
set -o pipefail
{ apk "$@" 2>&1 1>&3 3>&- | tee "$e" >&2; } 3>&1
s=$?
if [ $s != 0 ] && grep -q 'no such package' "$e"; then
	echo "apk: adding the community repository (not only main) and trying again" >&2
	/etc/kw-apk-enable && apk "$@"
	s=$?
fi
rm -f "$e"
exit $s`;

/**
 * apt or apt-get (in $1). The image ships package lists from when it was built; when an install
 * can't find or fetch a package, the lists are refreshed (apt-get update) and it is tried again,
 * as unkernel's own installer does.
 */
const APT = `p=$1; shift
case " $* " in *" install "*|*" reinstall "*|*" upgrade "*|*" full-upgrade "*|*" dist-upgrade "*|*" build-dep "*|*" source "*) ;; *) exec "$p" "$@" ;; esac
e=/run/lifo-apt.$$
[ -w /run ] || e=\${TMPDIR:-/tmp}/lifo-apt.$$
set -o pipefail
{ "$p" "$@" 2>&1 1>&3 3>&- | tee "$e" >&2; } 3>&1
s=$?
if [ $s != 0 ] && grep -qE 'Unable to locate package|Failed to fetch|404 +Not Found|has no installation candidate' "$e"; then
	echo "$p: refreshing the package lists (apt-get update) and trying again" >&2
	apt-get update -q >&2 && "$p" "$@"
	s=$?
fi
rm -f "$e"
exit $s`;

export const alpine: Command = distroCommand('alpine');
export const debian: Command = distroCommand('debian');

function packageCommand(spec: DistroSpec, argv: (ctx: CommandContext) => string[]): Command {
  return async (ctx) => {
    try {
      return await runDistro(ctx, spec, argv(ctx));
    } catch (e) {
      ctx.stderr.write(`${spec.name}: ${(e as Error).message}\n`);
      return 1;
    }
  };
}

/** Without a terminal nobody can answer apt's questions: assume yes, as scripts do with -y. */
function aptArgs(ctx: CommandContext, program: 'apt' | 'apt-get'): string[] {
  const tty = isTty(ctx) && ctx.stdout.isTTY !== false;
  return ['/bin/bash', '-c', APT, 'apt', program, ...(tty ? [] : ['-y']), ...ctx.args];
}

export const apk: Command = packageCommand(DISTROS.alpine, (ctx) => ['/bin/sh', '-c', APK, 'apk', ...ctx.args]);
export const apt: Command = packageCommand(DISTROS.debian, (ctx) => aptArgs(ctx, 'apt'));
export const aptGet: Command = packageCommand(DISTROS.debian, (ctx) => aptArgs(ctx, 'apt-get'));

/** Every command this module gives a box, by name. */
export const linuxCommands: Record<string, Command> = { alpine, debian, apk, apt, 'apt-get': aptGet };

/** Runs a command Lifo doesn't have from the distro, installing its package first if the distro knows it. */
function missingCommand(spec: DistroSpec, name: string, env: Record<string, string>): Command {
  const auto = env.LIFO_LINUX_AUTO_INSTALL !== '0';
  const script = [
    'if ! command -v "$0" >/dev/null 2>&1; then',
    auto ? `\tif [ -x ${spec.installer} ]; then ${spec.installer} "$0" || exit 127; else echo "$0: command not found" >&2; exit 127; fi` : '\techo "$0: command not found" >&2; exit 127',
    'fi',
    'exec "$0" "$@"',
  ].join('\n');
  return packageCommand(spec, (ctx) => [spec.shell, '-c', script, name, ...ctx.args]);
}

/**
 * A command registry fallback (core's CommandRegistry.addFallback, Sandbox's
 * box.commands.fallback): with LIFO_LINUX=alpine or debian, a name Lifo has no command for runs
 * from that distro. Returns undefined otherwise, so the shell says "command not found" as before.
 */
export function linuxFallback(name: string, env: Record<string, string> = {}): Command | undefined {
  const distro = env.LIFO_LINUX;
  if (!isDistro(distro) || !/^[A-Za-z0-9_][A-Za-z0-9._+-]*$/.test(name)) return undefined;
  return missingCommand(DISTROS[distro], name, env);
}
