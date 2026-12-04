import { describe, expect, it } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';

// exec and execFile call back the way Node's do: an error for any non-zero exit, its exit
// code as `code`, so a program can tell a failed step (or a missing tool) from a good one.
describe('child_process.exec callback', () => {
	it('gets an error with the exit code when the command fails', async () => {
		const box = await Sandbox.create();
		await box.fs.writeFile(
			'/home/user/probe.js',
			`const { exec, execFile } = require('child_process');
			const show = (label) => (err, stdout) =>
				console.log(label, err ? 'code=' + err.code + ' ' + err.message.split('\\n')[0] : 'ok ' + JSON.stringify(stdout));
			exec('false', show('false:'));
			setTimeout(() => exec('echo hi', show('echo:')), 50);
			setTimeout(() => exec('test -e /nope', show('test:')), 100);
			setTimeout(() => execFile('false', [], show('execFile:')), 150);
			setTimeout(() => exec('no-such-command-xyz', (err) => console.log('missing:', err && err.code)), 200);`,
		);
		const r = await box.commands.run('node probe.js', { timeout: 20_000 });
		expect(r.stdout).toBe(
			[
				'false: code=1 Command failed: false',
				'echo: ok "hi\\n"',
				'test: code=1 Command failed: test -e /nope',
				'execFile: code=1 Command failed: false',
				'missing: ENOENT',
				'',
			].join('\n'),
		);
	});
});
