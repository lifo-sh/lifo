// node -p / --print: run code and print its value as the process exits, as Node does.
import { describe, expect, it } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';

describe('node -p', () => {
	it('prints the value: strings as they are, other values inspected', async () => {
		const box = await Sandbox.create({ persist: false });
		const run = (cmd: string) => box.commands.run(cmd).then((r) => [r.exitCode, r.stdout, r.stderr]);
		expect(await run('node -p "process.env.HOME"')).toEqual([0, '/home/user\n', '']);
		expect(await run(`node -p "({ a: 1, b: 'x' })"`)).toEqual([0, "{ a: 1, b: 'x' }\n", '']);
		expect(await run('node --print "[1, 2].map((n) => n * 2)"')).toEqual([0, '[ 2, 4 ]\n', '']);
		expect(await run('node -pe "undefined"')).toEqual([0, 'undefined\n', '']);
		expect(await run(`node -p "require('path').join('a', 'b')"`)).toEqual([0, 'a/b\n', '']);
		expect(await run('node -p "process.argv.slice(1).join()" x y')).toEqual([0, 'x,y\n', '']);
	});

	it('prints after the work the code started, and not when it throws', async () => {
		const box = await Sandbox.create({ persist: false });
		const later = await box.commands.run(`node -p "setTimeout(() => console.log('timer'), 50); 'value'"`);
		expect(later.stdout).toBe('timer\nvalue\n');
		const thrown = await box.commands.run(`node -p "throw new Error('nope')"`);
		expect(thrown.exitCode).toBe(1);
		expect(thrown.stdout).toBe('');
		expect(thrown.stderr).toContain('nope');
		const missing = await box.commands.run('node -p');
		expect(missing.exitCode).toBe(1);
		expect(missing.stderr).toBe('node: -p requires an argument\n');
	});
});
