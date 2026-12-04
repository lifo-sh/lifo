// Node's response-head and response-body behaviour that real middleware depends on.
import { describe, expect, it } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';
import { dispatchRequest } from '../../src/kernel/network/dispatch.js';

async function serve(box: Sandbox, port: number, source: string) {
	await box.fs.writeFile(`/home/user/server-${port}.js`, source);
	void box.commands.run(`node server-${port}.js &`);
	for (let i = 0; i < 100 && !box.kernel.portRegistry.has(port); i++) await new Promise((r) => setTimeout(r, 50));
	expect(box.kernel.portRegistry.has(port)).toBe(true);
}

describe('flushHeaders()', () => {
	// The shape of Next.js behind the `compression` middleware: a hook on writeHead adds headers
	// (as on-headers does), setHeader ignores calls once headersSent is true (as Next's
	// patch-set-header does), and the body is flushed before the first chunk.
	it('runs hooks on writeHead while headers can still be set', async () => {
		const box = await Sandbox.create();
		await serve(box, 4400, `
			require('http').createServer((req, res) => {
				const writeHead = res.writeHead;
				res.writeHead = function (...a) { this.setHeader('content-encoding', 'x-hooked'); return writeHead.apply(this, a); };
				const setHeader = res.setHeader.bind(res);
				res.setHeader = (k, v) => (res.headersSent ? res : setHeader(k, v));
				res.setHeader('content-type', 'text/html');
				res.flushHeaders();
				res.write('a');
				res.end('b');
			}).listen(4400);
		`);
		const res = await dispatchRequest(box.kernel.portRegistry, 4400, { method: 'GET', url: '/', headers: {} });
		expect(res.headers['content-encoding']).toBe('x-hooked');
		expect(res.headers['content-type']).toBe('text/html');
		expect(new TextDecoder().decode(res.bodyBytes)).toBe('ab');
	});

	it('leaves _header set once the head is sent, as Node does', async () => {
		const box = await Sandbox.create();
		await serve(box, 4401, `
			require('http').createServer((req, res) => {
				const before = res._header;
				res.writeHead(201);
				res.end(JSON.stringify({ before, after: typeof res._header }));
			}).listen(4401);
		`);
		const res = await dispatchRequest(box.kernel.portRegistry, 4401, { method: 'GET', url: '/', headers: {} });
		expect(res.statusCode).toBe(201);
		expect(JSON.parse(new TextDecoder().decode(res.bodyBytes))).toEqual({ before: null, after: 'string' });
	});
});

describe("http client responses from the box's own servers", () => {
	const BYTES = [0, 255, 128, 31, 139, 8, 200, 1];

	it('arrive as Buffers with the exact bytes, or as strings after setEncoding()', async () => {
		const box = await Sandbox.create();
		await serve(box, 4402, `
			require('http').createServer((req, res) => res.end(Buffer.from(${JSON.stringify(BYTES)}))).listen(4402);
		`);
		await box.fs.writeFile('/home/user/get.js', `
			const http = require('http');
			http.get({ port: 4402, path: '/' }, (r) => {
				const chunks = [];
				r.on('data', (c) => chunks.push(c));
				r.on('end', () => {
					const all = Buffer.concat(chunks);
					console.log(chunks.every((c) => Buffer.isBuffer(c)), JSON.stringify([...all]));
					http.get({ port: 4402, path: '/' }, (r2) => {
						r2.setEncoding('latin1');
						let s = '';
						r2.on('data', (c) => (s += typeof c + ':' + c.length + ' '));
						r2.on('end', () => console.log(s.trim()));
					});
				});
			});
		`);
		const r = await box.commands.run('node get.js', { timeout: 15_000 });
		expect(r.stderr).toBe('');
		expect(r.stdout).toBe(`true ${JSON.stringify(BYTES)}\nstring:${BYTES.length}\n`);
	});
});

describe('createServer([options][, requestListener])', () => {
	// Next.js 16.5: http.createServer({ maxHeaderSize }, requestListener). The options object
	// used to be registered as the 'request' listener, so every request failed with
	// "fn.apply is not a function".
	it('takes the listener after an options object', async () => {
		const box = await Sandbox.create();
		await serve(box, 4410, `
			require('http').createServer({ maxHeaderSize: undefined, keepAliveTimeout: 5000 }, (req, res) => {
				res.end('with options');
			}).listen(4410);
		`);
		const res = await dispatchRequest(box.kernel.portRegistry, 4410, { method: 'GET', url: '/', headers: {} });
		expect(res.statusCode).toBe(200);
		expect(new TextDecoder().decode(res.bodyBytes)).toBe('with options');
	});

	it('still takes a listener alone, or options alone with a later on("request")', async () => {
		const box = await Sandbox.create();
		await serve(box, 4411, `require('http').createServer((req, res) => res.end('alone')).listen(4411);`);
		await serve(box, 4412, `
			const s = require('http').createServer({});
			s.on('request', (req, res) => res.end('later'));
			s.listen(4412);
		`);
		const alone = await dispatchRequest(box.kernel.portRegistry, 4411, { method: 'GET', url: '/', headers: {} });
		const later = await dispatchRequest(box.kernel.portRegistry, 4412, { method: 'GET', url: '/', headers: {} });
		expect(new TextDecoder().decode(alone.bodyBytes)).toBe('alone');
		expect(new TextDecoder().decode(later.bodyBytes)).toBe('later');
	});
});
