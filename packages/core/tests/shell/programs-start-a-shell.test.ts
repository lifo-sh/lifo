import { describe, it, expect, beforeAll } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';

// What programs that start a shell rely on (Claude Code's Bash tool runs
// `bash -c "source <snapshot> 2>/dev/null || true && eval '<command>' < /dev/null && pwd -P >| <file>"`).
describe('a shell programs can start', () => {
	let sb: Sandbox;
	beforeAll(async () => { sb = await Sandbox.create({ persist: false }); });
	const run = async (cmd: string) => {
		const r = await sb.commands.run(cmd, { timeout: 20000 });
		return { code: r.exitCode, out: r.stdout, err: r.stderr };
	};

	it('groups && and || left to right with equal precedence, as POSIX sh does', async () => {
		expect((await run('true || false && echo ran')).out).toBe('ran\n');
		expect((await run('false && echo no || echo yes')).out).toBe('yes\n');
		expect((await run('true && echo a || echo b')).out).toBe('a\n');
		expect((await run('false || false || echo third')).out).toBe('third\n');
		const r = await run('false && echo no; echo status=$?');
		expect(r.out).toBe('status=1\n');
	});

	it('has eval, and >| writes like >', async () => {
		expect((await run(`eval 'echo one; echo two'`)).out).toBe('one\ntwo\n');
		expect((await run(`eval echo joined words`)).out).toBe('joined words\n');
		expect((await run('pwd -P >| /tmp/cwd && cat /tmp/cwd')).out).toBe('/home/user\n');
	});

	it('runs sh and bash: -c with options before the string, a script file, piped input', async () => {
		expect((await run(`bash -c -l 'echo login shell ok'`)).out).toBe('login shell ok\n');
		expect((await run(`sh -lc 'echo combined flag'`)).out).toBe('combined flag\n');
		await sb.fs.writeFile('/tmp/s.sh', '#!/bin/sh\necho from a file\n');
		expect((await run('sh /tmp/s.sh')).out).toBe('from a file\n');
		expect((await run(`echo 'echo from stdin' | sh`)).out).toBe('from stdin\n');
		expect((await run('bash --version')).out).toMatch(/^GNU bash/);
		expect((await run('sh /nope.sh')).code).toBe(127);
	});

	it('runs the whole Claude Code command line, snapshot included', async () => {
		await sb.fs.writeFile('/tmp/snap.sh', 'unalias -a 2>/dev/null || true\nshopt -s expand_aliases\nexport PATH=/usr/bin:/bin\n');
		const line = `source /tmp/snap.sh 2>/dev/null || true && eval 'echo marker > /tmp/m; echo hello' < /dev/null && pwd -P >| /tmp/claude-cwd`;
		const r = await run(`bash -c ${"'" + line.replace(/'/g, `'"'"'`) + "'"}`);
		expect(r.out).toBe('hello\n');
		expect((await run('cat /tmp/m /tmp/claude-cwd')).out).toBe('marker\n/home/user\n');
	});

	it('has /bin/sh and /bin/bash as files, which run the shell', async () => {
		expect((await run('test -f /bin/bash && test -f /bin/sh && echo files')).out).toBe('files\n');
		expect((await run(`/bin/bash -c 'echo by path'`)).out).toBe('by path\n');
		const node = await run(`node -e "require('fs').accessSync('/bin/bash', require('fs').constants.X_OK); console.log('accessible')"`);
		expect(node.out).toBe('accessible\n');
	});

	it('keeps source output where source was sent', async () => {
		await sb.fs.writeFile('/tmp/say.sh', 'echo sourced-output\n');
		expect((await run('source /tmp/say.sh > /tmp/said; cat /tmp/said')).out).toBe('sourced-output\n');
	});
});
