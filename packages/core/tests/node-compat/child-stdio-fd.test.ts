import { describe, it, expect } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';

describe('node in a box: files and child processes', () => {
	it("writes a child's output to the file behind an fd it was given as stdout/stderr", async () => {
		// Claude Code opens an output file, spawns its shell with stdio: ['pipe', fd, fd], closes
		// its own copy of the fd right away, then reads the file once the shell exits.
		const sb = await Sandbox.create({ persist: false });
		await sb.fs.writeFile('/tmp/p.mjs', `
import { open } from 'fs/promises';
import { readFileSync, constants as C } from 'fs';
import { spawn } from 'child_process';
const fh = await open('/tmp/out.txt', C.O_WRONLY | C.O_CREAT | C.O_APPEND);
const p = spawn('/bin/bash', ['-c', 'echo to-stdout; echo to-stderr >&2'], { stdio: ['pipe', fh.fd, fh.fd], detached: true });
await fh.close();
p.on('exit', (code) => console.log(JSON.stringify({ code, file: readFileSync('/tmp/out.txt', 'utf8') })));
`);
		const r = await sb.commands.run('node /tmp/p.mjs', { timeout: 20000 });
		expect(JSON.parse(r.stdout.trim())).toEqual({ code: 0, file: 'to-stdout\nto-stderr\n' });
	});

	it('shares fds between fs and fs/promises, has callback forms of every function, and disposes handles', async () => {
		const sb = await Sandbox.create({ persist: false });
		await sb.fs.writeFile('/tmp/q.mjs', `
import fs from 'fs';
import { open } from 'fs/promises';
const out = [];
out.push(fs.promises === (await import('fs/promises')).default || fs.promises.open === open);
const fh = await open('/tmp/a.txt', 'w');
fs.writeSync(fh.fd, 'via fs.writeSync');
await fh.close();
out.push(fs.readFileSync('/tmp/a.txt', 'utf8'));
fs.mkdirSync('/tmp/dir');
await new Promise((res, rej) => fs.rmdir('/tmp/dir', (e) => (e ? rej(e) : res())));
out.push(fs.existsSync('/tmp/dir'));
const key = Symbol.asyncDispose ?? Symbol.for('Symbol.asyncDispose');
const h = await open('/tmp/a.txt', 'r');
out.push(typeof h[key]);
await h[key]();
console.log(JSON.stringify(out));
`);
		const r = await sb.commands.run('node /tmp/q.mjs', { timeout: 20000 });
		expect(r.stderr).toBe('');
		expect(JSON.parse(r.stdout.trim())).toEqual([true, 'via fs.writeSync', false, 'function']);
	});
});
