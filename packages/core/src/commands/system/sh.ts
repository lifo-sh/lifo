import type { Command, CommandContext } from '../types.js';
import { resolve } from '../../utils/path.js';
import { TerminalStdin } from '../../shell/terminal-stdin.js';

/**
 * sh and bash: run a script with the box's shell. Programs start shells by name
 * (`sh -c "…"` behind child_process.exec, `bash -c -l "…"` behind Claude Code's Bash tool,
 * `curl … | sh`), so the names have to exist even though the terminal is already that shell.
 *
 *   sh -c 'command line' [name [args…]]   options before the string (-l, -i, -e, -x, --login…) are accepted
 *   sh script.sh [args…]                  run a file
 *   … | sh                                run what comes in on stdin
 *
 * The script runs in the caller's shell with the caller's working directory, streams and
 * signal (CommandContext.runInherited). Positional parameters after the script aren't set.
 */
function makeShell(name: 'sh' | 'bash'): Command {
	return async (ctx: CommandContext): Promise<number> => {
		const args = [...ctx.args];
		let script: string | null = null;
		let fromC = false;
		while (args.length > 0) {
			const a = args[0];
			if (a === '-c') { fromC = true; args.shift(); continue; }
			if (a === '--version' || a === '-version') {
				ctx.stdout.write(name === 'bash'
					? 'GNU bash, version 5.2.0(1)-release (lifo)\nThis is the Lifo shell: bash-compatible, running in a Lifo box.\n'
					: 'sh (Lifo shell)\n');
				return 0;
			}
			if (a === '--help') {
				ctx.stdout.write(`Usage: ${name} -c 'command line' | ${name} script.sh [args] | ... | ${name}\n`);
				return 0;
			}
			if (a === '-o' || a === '+o' || a === '-O' || a === '+O') { args.splice(0, 2); continue; }
			if (a === '--') { args.shift(); break; }
			if (/^--[a-z-]+$/.test(a) || /^[-+][a-zA-Z]+$/.test(a)) {
				// -l, -i, -e, -x, -s, --login, --norc, --noprofile, --posix…: a single shell with no
				// login state to set up. A combined flag like -lc carries the -c.
				if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a)) fromC = true;
				args.shift();
				continue;
			}
			break;
		}

		if (fromC) {
			if (args.length === 0) {
				ctx.stderr.write(`${name}: -c: option requires an argument\n`);
				return 2;
			}
			script = args[0];
		} else if (args.length > 0) {
			const path = resolve(ctx.cwd, args[0]);
			try {
				script = ctx.vfs.readFileString(path);
			} catch {
				ctx.stderr.write(`${name}: ${args[0]}: No such file or directory\n`);
				return 127;
			}
			script = script.replace(/^#!.*\n/, '\n');
		} else if (ctx.stdin && !(ctx.stdin instanceof TerminalStdin)) {
			// Piped input (`curl … | sh`): read it all, then run it.
			script = await ctx.stdin.readAll();
		} else {
			// `bash` typed in a terminal: the terminal already is this shell.
			ctx.stderr.write(`${name}: this terminal is already the Lifo shell (bash-compatible); run scripts with ${name} -c '…' or ${name} file.sh\n`);
			return 0;
		}

		if (!ctx.runInherited) {
			ctx.stderr.write(`${name}: no shell to run the script in\n`);
			return 1;
		}
		if (script.trim() === '') return 0;
		return ctx.runInherited(script, { cwd: ctx.cwd });
	};
}

export const sh = makeShell('sh');
export const bash = makeShell('bash');
export default sh;
