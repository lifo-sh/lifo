// Large WebAssembly loaded synchronously on a page's main thread (wasm-main-thread.ts). Node has
// no such limit, so these stand in a WebAssembly whose synchronous constructors refuse the way
// Chrome does, around a tiny real module: it imports env.log, exports add(a, b) and a
// __wbindgen_start that calls log(42).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deferLargeSyncWasm, deferredWasm } from '../../src/node-compat/wasm-main-thread.js';
import { Sandbox } from '../../src/sandbox/Sandbox.js';

function moduleBytes(): Uint8Array<ArrayBuffer> {
	const str = (s: string) => [s.length, ...new TextEncoder().encode(s)];
	const section = (id: number, body: number[]) => [id, body.length, ...body];
	const vec = (items: number[][]) => [items.length, ...items.flat()];
	return new Uint8Array([
		0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
		// types: 0 (i32) -> (), 1 (i32, i32) -> i32, 2 () -> ()
		...section(1, vec([[0x60, 1, 0x7f, 0], [0x60, 2, 0x7f, 0x7f, 1, 0x7f], [0x60, 0, 0]])),
		...section(2, vec([[...str('env'), ...str('log'), 0x00, 0]])),
		...section(3, vec([[1], [2]])),
		...section(7, vec([[...str('add'), 0x00, 1], [...str('__wbindgen_start'), 0x00, 2]])),
		...section(10, vec([
			[7, 0, 0x20, 0, 0x20, 1, 0x6a, 0x0b], // add: local.get 0, local.get 1, i32.add
			[6, 0, 0x41, 42, 0x10, 0, 0x0b], // start: i32.const 42, call log
		])),
	]);
}

const COMPILE_REFUSED = 'WebAssembly.Compile is disallowed on the main thread, if the buffer size is larger than 8MB.';
const INSTANCE_REFUSED = 'WebAssembly.Instance is disallowed on the main thread, if the buffer size is larger than 8MB.';

/** A WebAssembly namespace whose sync constructors refuse like Chrome's on a page's main thread. */
function mainThreadWasm(): typeof WebAssembly {
	const wa = Object.create(WebAssembly) as typeof WebAssembly & Record<string, unknown>;
	function Module() {
		throw new RangeError(COMPILE_REFUSED);
	}
	Module.prototype = WebAssembly.Module.prototype;
	Object.assign(Module, { exports: WebAssembly.Module.exports, imports: WebAssembly.Module.imports, customSections: WebAssembly.Module.customSections });
	function Instance() {
		throw new RangeError(INSTANCE_REFUSED);
	}
	Instance.prototype = WebAssembly.Instance.prototype;
	wa.Module = Module as never;
	wa.Instance = Instance as never;
	wa.compile = WebAssembly.compile.bind(WebAssembly);
	wa.instantiate = WebAssembly.instantiate.bind(WebAssembly) as never;
	return wa;
}

describe('large WebAssembly on a main thread', () => {
	it('a refused sync load becomes ready asynchronously; the init call runs first, in order', async () => {
		const wa = mainThreadWasm();
		deferLargeSyncWasm(wa);
		const logged: number[] = [];
		const mark = deferredWasm.seq();
		const mod = new wa.Module(moduleBytes());
		expect(mod).toBeInstanceOf(WebAssembly.Module);
		const inst = new wa.Instance(mod, { env: { log: (n: number) => logged.push(n) } });
		expect(inst).toBeInstanceOf(WebAssembly.Instance);
		const wasm = inst.exports as { add: (a: number, b: number) => number; __wbindgen_start: () => void };
		wasm.__wbindgen_start(); // queued
		expect(() => wasm.add(1, 2)).toThrow(/before its module finished instantiating/);
		expect(logged).toEqual([]);

		await deferredWasm.after(mark);
		expect(logged).toEqual([42]);
		expect(wasm.add(2, 3)).toBe(5);
		expect(Object.keys(wasm).sort()).toEqual(['__wbindgen_start', 'add']);
		expect(deferredWasm.after(deferredWasm.seq())).toBeNull();
	});

	it('an instance the browser refuses for a module it already has is deferred too', async () => {
		const wa = mainThreadWasm();
		deferLargeSyncWasm(wa);
		const mark = deferredWasm.seq();
		const mod = await WebAssembly.compile(moduleBytes());
		const inst = new wa.Instance(mod, { env: { log: () => {} } });
		await deferredWasm.after(mark);
		expect((inst.exports as { add: (a: number, b: number) => number }).add(20, 22)).toBe(42);
	});

	it('a link error reaches whoever waits, and every later use of the exports', async () => {
		const wa = mainThreadWasm();
		deferLargeSyncWasm(wa);
		const mark = deferredWasm.seq();
		const inst = new wa.Instance(new wa.Module(moduleBytes()), {}); // env.log missing
		await expect(deferredWasm.after(mark)).rejects.toThrow();
		expect(() => (inst.exports as { add: unknown }).add).toThrow();
	});

	it('a stand-in module works with the async API', async () => {
		const wa = mainThreadWasm();
		deferLargeSyncWasm(wa);
		const mod = new wa.Module(moduleBytes());
		const inst = (await wa.instantiate(mod, { env: { log: () => {} } })) as unknown as WebAssembly.Instance;
		expect((inst.exports as { add: (a: number, b: number) => number }).add(1, 1)).toBe(2);
	});

	it('leaves calls the browser allows, and other errors, alone', () => {
		const wa = Object.create(WebAssembly) as typeof WebAssembly;
		wa.Module = WebAssembly.Module;
		wa.Instance = WebAssembly.Instance;
		deferLargeSyncWasm(wa);
		const mod = new wa.Module(moduleBytes());
		const inst = new wa.Instance(mod, { env: { log: () => {} } });
		expect((inst.exports as { add: (a: number, b: number) => number }).add(3, 4)).toBe(7);
		expect(() => new wa.Module(new Uint8Array([1, 2, 3]))).toThrow(WebAssembly.CompileError);
		expect(() => new wa.Instance(mod, {})).toThrow(TypeError); // env missing
	});
});

describe("a box's import() of a module that loads large WebAssembly synchronously", () => {
	// The wasm-bindgen nodejs-target shape, as in @next/swc-wasm-nodejs's wasm.js.
	const WASM_JS = `
		let wasm;
		const imports = { env: { log: (n) => { module.exports.logged.push(n); } } };
		module.exports.logged = [];
		module.exports.add = (a, b) => wasm.add(a, b);
		const bytes = require('fs').readFileSync(require('path').join(__dirname, 'mod.wasm'));
		const wasmModule = new WebAssembly.Module(bytes);
		const wasmInstance = new WebAssembly.Instance(wasmModule, imports);
		wasm = wasmInstance.exports;
		wasm.__wbindgen_start();
	`;
	const saved = { Module: WebAssembly.Module, Instance: WebAssembly.Instance };

	beforeAll(() => {
		const wa = mainThreadWasm();
		WebAssembly.Module = wa.Module;
		WebAssembly.Instance = wa.Instance;
	});
	afterAll(() => {
		WebAssembly.Module = saved.Module;
		WebAssembly.Instance = saved.Instance;
	});

	it('resolves once the instance is ready, as in Node', async () => {
		const box = await Sandbox.create();
		await box.fs.mkdir('/home/user/lib', { recursive: true });
		await box.fs.writeFile('/home/user/lib/mod.wasm', moduleBytes());
		await box.fs.writeFile('/home/user/lib/wasm.js', WASM_JS);
		await box.fs.writeFile('/home/user/main.js', `
			(async () => {
				const b = await import('./lib/wasm.js');
				console.log(JSON.stringify(b.logged), b.add(40, 2));
			})();
		`);
		const r = await box.commands.run('node main.js', { timeout: 20_000 });
		expect(r.stderr).toBe('');
		expect(r.stdout).toBe('[42] 42\n');
	});
});
