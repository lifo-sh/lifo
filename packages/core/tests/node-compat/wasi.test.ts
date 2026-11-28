// node:wasi in a box (node-compat/wasi.ts): a WebAssembly module's WASI calls reach the box's
// files and the program's stdout.
import { describe, it, expect } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';

// A WASI module, assembled here so the test needs no toolchain:
//   path_open(preopen 3, "out.txt", O_CREAT|O_TRUNC, read+write) → fd_write "written by wasm\n" → fd_close,
//   then fd_write(1, "hello from wasm\n").
function wasiModule(): Uint8Array {
	const enc = new TextEncoder();
	const uleb = (n: number) => { const out: number[] = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; };
	const sleb = (n: number) => { const out: number[] = []; for (;;) { const b = n & 0x7f; n >>= 7; if ((n === 0 && !(b & 0x40)) || (n === -1 && b & 0x40)) { out.push(b); return out; } out.push(b | 0x80); } };
	const str = (s: string) => [...uleb(enc.encode(s).length), ...enc.encode(s)];
	const vec = (items: number[][]) => [...uleb(items.length), ...items.flat()];
	const section = (id: number, body: number[]) => [id, ...uleb(body.length), ...body];
	const I32 = 0x7f, I64 = 0x7e;
	const i32 = (n: number) => [0x41, ...sleb(n)];
	const store = (addr: number, v: number) => [...i32(addr), ...i32(v), 0x36, 2, 0];
	const load = (addr: number) => [...i32(addr), 0x28, 2, 0];
	const call = (f: number, args: number[]) => [...args, 0x10, f, 0x1a];
	const WASI = 'wasi_snapshot_preview1';
	const FD_READ = 1 << 1, FD_WRITE = 1 << 6;
	const code = [
		// iovecs at 200 and 208 (WASI implementations read a pointer of 0 as null).
		...store(200, 32), ...store(204, 16), ...store(208, 64), ...store(212, 16),
		...call(1, [...i32(3), ...i32(0), ...i32(16), ...i32(7), ...i32(9), 0x42, ...sleb(FD_READ | FD_WRITE), 0x42, 0, ...i32(0), ...i32(100)]),
		...call(0, [...load(100), ...i32(200), ...i32(1), ...i32(104)]),
		...call(2, [...load(100)]),
		...call(0, [...i32(1), ...i32(208), ...i32(1), ...i32(104)]),
		0x0b,
	];
	const data = (offset: number, text: string) => [0, ...i32(offset), 0x0b, ...str(text)];
	return new Uint8Array([
		0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
		...section(1, vec([
			[0x60, 4, I32, I32, I32, I32, 1, I32],
			[0x60, 9, I32, I32, I32, I32, I32, I64, I64, I32, I32, 1, I32],
			[0x60, 1, I32, 1, I32],
			[0x60, 0, 0],
		])),
		...section(2, vec([
			[...str(WASI), ...str('fd_write'), 0, 0],
			[...str(WASI), ...str('path_open'), 0, 1],
			[...str(WASI), ...str('fd_close'), 0, 2],
		])),
		...section(3, vec([[3]])),
		...section(5, vec([[0, 1]])),
		...section(7, vec([[...str('memory'), 2, 0], [...str('_start'), 0, 3]])),
		...section(10, vec([[...uleb(code.length + 1), 0, ...code]])),
		...section(11, vec([data(16, 'out.txt'), data(32, 'written by wasm\n'), data(64, 'hello from wasm\n')])),
	]);
}

describe('node:wasi', () => {
	it("runs a WASI module on the box's files and the program's stdout", async () => {
		const box = await Sandbox.create({ persist: false });
		await box.fs.mkdir('/home/user/out', { recursive: true });
		await box.fs.writeFile('/home/user/hello.wasm', wasiModule());
		await box.fs.writeFile('/home/user/run.js', `
const { WASI } = require('node:wasi');
const fs = require('fs');
const wasi = new WASI({ version: 'preview1', preopens: { '/sandbox': '/home/user/out' } });
WebAssembly.instantiate(fs.readFileSync('/home/user/hello.wasm'), wasi.getImportObject()).then(({ instance }) => {
  wasi.start(instance);
  console.log('file:', fs.readFileSync('/home/user/out/out.txt', 'utf8').trim());
});
`);
		const r = await box.commands.run('node run.js');
		expect(r.stderr).toBe('');
		expect(r.stdout).toBe('hello from wasm\nfile: written by wasm\n');
	});

	it('wants a version, as Node 20+ does', async () => {
		const box = await Sandbox.create({ persist: false });
		const r = await box.commands.run(`node -e "try { new (require('wasi').WASI)({}) } catch (e) { console.log(e.code) }"`);
		expect(r.stdout).toBe('ERR_INVALID_ARG_VALUE\n');
	});
});
