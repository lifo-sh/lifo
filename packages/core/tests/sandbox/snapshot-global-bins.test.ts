import { describe, it, expect } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';

describe('Sandbox.importSnapshot', () => {
	it("makes the snapshot's global npm packages runnable again", async () => {
		const a = await Sandbox.create({ persist: false });
		await a.fs.mkdir('/usr/lib/node_modules/hello-cli', { recursive: true });
		await a.fs.writeFile('/usr/lib/node_modules/hello-cli/package.json', JSON.stringify({ name: 'hello-cli', version: '1.0.0', bin: { 'hello-cli': 'cli.js' } }));
		await a.fs.writeFile('/usr/lib/node_modules/hello-cli/cli.js', "console.log('hello from a global package');\n");
		const snap = await a.exportSnapshot();
		const b = await Sandbox.create({ persist: false });
		expect((await b.commands.run('hello-cli')).exitCode).toBe(127);
		await b.importSnapshot(snap);
		const r = await b.commands.run('hello-cli', { timeout: 20000 });
		expect(r.stdout).toBe('hello from a global package\n');
	});
});
