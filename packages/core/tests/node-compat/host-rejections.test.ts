// A box program's unhandled rejections on a Node host (node-compat/host-rejections.ts): they end
// the program that made them, as in Node, and never the host process. The box runs in a child
// Node process here, since vitest's own rejection handling would hide a crash.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CORE = resolve(__dirname, '../../src/index.ts');
const TSX = resolve(__dirname, '../../node_modules/.bin/tsx');

function host(script: string, ...nodeFlags: string[]) {
	const dir = mkdtempSync(join(tmpdir(), 'lifo-rejections-'));
	const file = join(dir, 'host.mts');
	writeFileSync(file, `const { Sandbox } = await import(${JSON.stringify(CORE)});\n${script}`);
	const r = spawnSync(TSX, [file], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_OPTIONS: nodeFlags.join(' ') } });
	return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('unhandled rejections on a Node host', () => {
	it('end the box program that made them, and the host carries on', () => {
		const r = host(`
const sb = await Sandbox.create({ persist: false });
const show = (x) => console.log(JSON.stringify([x.exitCode, x.stdout, x.stderr.split('\\n')[0]]));
show(await sb.commands.run(\`node -e "Promise.reject(new Error('boom'))"\`));
show(await sb.commands.run(\`node -e "setTimeout(() => Promise.reject(), 20)"\`));
// Settles after the program has ended: dropped, as that process is gone.
show(await sb.commands.run(\`node -e "const t = setTimeout(() => Promise.reject(new Error('late')), 300); t.unref(); console.log('done')"\`));
await new Promise((r) => setTimeout(r, 500));
// A server's request handler fails: the server's program ends, not the host that sent it.
const server = sb.commands.run(\`node -e "require('http').createServer(async () => { throw new Error('handler') }).listen(4100)"\`);
await new Promise((r) => setTimeout(r, 300));
sb.kernel.portRegistry.get(4100)({ method: 'GET', url: '/', headers: {}, body: '' }, { writeHead() {}, write() {}, end() {}, setHeader() {} });
show(await server);
console.log('host alive');
`);
		expect(r.err).toBe('');
		expect(r.code).toBe(0);
		expect(r.out.trim().split('\n')).toEqual([
			JSON.stringify([1, '', '[unhandledRejection] Error: boom']),
			JSON.stringify([1, '', '[unhandledRejection] undefined']),
			JSON.stringify([0, 'done\n', '']),
			JSON.stringify([1, '', '[unhandledRejection] Error: handler']),
			'host alive',
		]);
	}, 90_000);

	it("leave the host's own rejections as Node handles them", () => {
		const script = `
await Sandbox.create({ persist: false }).then((sb) => sb.commands.run('node -e "1"'));
Promise.reject(new Error('host bug'));
await new Promise((r) => setTimeout(r, 200));
console.log('still running');
`;
		const crashed = host(script);
		expect(crashed.code).toBe(1);
		expect(crashed.err).toContain('Error: host bug');
		expect(crashed.out).toBe('');
		const warned = host(script, '--unhandled-rejections=warn');
		expect(warned.code).toBe(0);
		expect(warned.out).toBe('still running\n');
	}, 90_000);
});
