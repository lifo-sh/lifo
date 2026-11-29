// Synchronous zlib in a box (node-compat/zlib.ts), checked against the host's real zlib.
import { describe, it, expect } from 'vitest';
import * as hostZlib from 'node:zlib';
import { inherits } from 'node:util';
import * as zlib from '../../src/node-compat/zlib.js';

const text = 'Lifo box '.repeat(5000) + Array.from({ length: 2000 }, (_, i) => i.toString(36)).join(',');
const bytes = new TextEncoder().encode(text);
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

describe('zlib sync functions', () => {
	it('read what Node writes and write what Node reads, in each format', () => {
		const pairs: [keyof typeof hostZlib, (d: Uint8Array) => Uint8Array, (d: Uint8Array) => Uint8Array, keyof typeof hostZlib][] = [
			['gzipSync', zlib.gunzipSync, zlib.gzipSync, 'gunzipSync'],
			['deflateSync', zlib.inflateSync, zlib.deflateSync, 'inflateSync'],
			['deflateRawSync', zlib.inflateRawSync, zlib.deflateRawSync, 'inflateRawSync'],
		];
		for (const [hostCompress, ours, oursCompress, hostDecompress] of pairs) {
			const fromHost = (hostZlib[hostCompress] as (d: Uint8Array) => Uint8Array)(bytes);
			expect(decode(ours(fromHost))).toBe(text);
			const fromUs = oursCompress(bytes);
			expect(fromUs.length).toBeLessThan(bytes.length / 4);
			expect(decode((hostZlib[hostDecompress] as (d: Uint8Array) => Uint8Array)(fromUs))).toBe(text);
		}
	});

	it('unzipSync reads gzip and zlib; strings and concatenated gzip members work', () => {
		expect(decode(zlib.unzipSync(hostZlib.gzipSync(bytes)))).toBe(text);
		expect(decode(zlib.unzipSync(hostZlib.deflateSync(bytes)))).toBe(text);
		expect(decode(zlib.gunzipSync(zlib.gzipSync('hello')))).toBe('hello');
		const twoMembers = Buffer.concat([hostZlib.gzipSync('one,'), hostZlib.gzipSync('two')]);
		expect(decode(zlib.gunzipSync(twoMembers))).toBe('one,two');
	});

	it('fails as Node does on bad or cut-off input', () => {
		expect(() => zlib.gunzipSync(new TextEncoder().encode('not gzip at all'))).toThrow(expect.objectContaining({ code: 'Z_DATA_ERROR', message: 'incorrect header check' }));
		const cut = hostZlib.gzipSync(bytes).subarray(0, 200);
		expect(() => zlib.gunzipSync(cut)).toThrow(expect.objectContaining({ code: 'Z_BUF_ERROR', message: 'unexpected end of file' }));
	});
});

describe('zlib classes', () => {
	it('_processChunk works chunk by chunk, as node-tar (minizlib) drives it', () => {
		const gz = hostZlib.gzipSync(bytes);
		const handle = new (zlib.Gunzip as unknown as new () => { _processChunk(c: Uint8Array, f: number): Uint8Array; on: unknown; removeAllListeners: unknown; _handle: { close: unknown } })();
		expect(typeof handle.on).toBe('function');
		expect(typeof handle.removeAllListeners).toBe('function');
		expect(typeof handle._handle.close).toBe('function');
		const out: Uint8Array[] = [];
		for (let i = 0; i < gz.length; i += 1000) out.push(handle._processChunk(gz.subarray(i, i + 1000), zlib.constants.Z_NO_FLUSH));
		out.push(handle._processChunk(new Uint8Array(0), zlib.constants.Z_FINISH));
		expect(decode(Buffer.concat(out))).toBe(text);
	});

	it('a sync flush makes everything written so far readable', () => {
		const deflate = new (zlib.Deflate as unknown as new () => { _processChunk(c: Uint8Array, f: number): Uint8Array })();
		const first = deflate._processChunk(new TextEncoder().encode('first part'), zlib.constants.Z_SYNC_FLUSH);
		const inflated = hostZlib.inflateSync(first, { finishFlush: hostZlib.constants.Z_SYNC_FLUSH });
		expect(decode(inflated)).toBe('first part');
	});

	it('is a Transform stream, as in Node', async () => {
		const gunzip = new (zlib.Gunzip as unknown as new () => NodeJS.ReadWriteStream & { on(e: string, f: (d?: Uint8Array) => void): void })();
		const chunks: Uint8Array[] = [];
		const done = new Promise<void>((resolve) => { gunzip.on('data', (d) => chunks.push(d!)); gunzip.on('end', () => resolve()); });
		gunzip.end(hostZlib.gzipSync(bytes));
		await done;
		expect(decode(Buffer.concat(chunks))).toBe(text);
	});

	it('can be subclassed the pre-class way (pngjs)', () => {
		function PngInflate(this: Record<string, unknown>, opts?: object) { (zlib.Inflate as unknown as (o?: object) => void).call(this, opts); }
		inherits(PngInflate, zlib.Inflate as unknown as new () => object);
		const inst = new (PngInflate as unknown as new () => Record<string, unknown>)();
		expect(inst._outBuffer).toBeInstanceOf(Uint8Array);
		expect(inst._finishFlushFlag).toBe(zlib.constants.Z_FINISH);
		expect(inst).toBeInstanceOf(zlib.Inflate as unknown as new () => object);
	});
});

// The `compression` middleware (bundled in Next.js, used with Express) wraps each response in
// createGzip() and calls its flush() after every chunk the server writes.
describe('zlib streams from the create* functions', () => {
	it('createGzip() is a Gzip whose flush() emits what it has so far, readable by Node', async () => {
		const gz = zlib.createGzip();
		expect(gz).toBeInstanceOf(zlib.Gzip);
		const out: Uint8Array[] = [];
		gz.on('data', (d) => void out.push(d as Uint8Array));
		gz.write('<html><body>first chunk');
		await new Promise<void>((resolve) => (gz as unknown as { flush(cb: () => void): void }).flush(resolve));
		const flushed = Buffer.concat(out);
		// A sync flush ends on a complete block: Node can already inflate the first chunk.
		expect(hostZlib.gunzipSync(flushed, { finishFlush: hostZlib.constants.Z_SYNC_FLUSH }).toString()).toBe('<html><body>first chunk');
		const ended = new Promise((r) => gz.on('end', r));
		gz.end(' and the rest</body></html>');
		await ended;
		expect(hostZlib.gunzipSync(Buffer.concat(out)).toString()).toBe('<html><body>first chunk and the rest</body></html>');
	});

	it('createDeflate() and createDeflateRaw() are the classes too', () => {
		expect(zlib.createDeflate()).toBeInstanceOf(zlib.Deflate);
		expect(zlib.createDeflateRaw()).toBeInstanceOf(zlib.DeflateRaw);
	});

	it('decompressors take flush() and params() too', async () => {
		const gunzip = zlib.createGunzip() as unknown as { flush(cb: () => void): void; params(l: number, s: number, cb: () => void): void };
		await new Promise<void>((r) => gunzip.flush(r));
		await new Promise<void>((r) => gunzip.params(1, 0, r));
	});
});
