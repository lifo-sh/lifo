/**
 * Large WebAssembly loaded the synchronous way on a page's main thread.
 *
 * Chrome refuses `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(module)` on a
 * page's main thread when the module is over 8 MB ("Use WebAssembly.compile, or compile on a
 * worker thread"); there only the async API may do it. Loaders written for Node do it
 * synchronously: wasm-bindgen's nodejs target (Next.js's @next/swc-wasm-nodejs is 29 MB) reads
 * the file, builds the module and the instance and calls `wasm.__wbindgen_start()`, all at the
 * top of the module. A box in a worker could load them; a box on the page's main thread (the
 * desktop, a box in a tab) couldn't.
 *
 * So when the browser refuses, the constructor doesn't throw. The module compiles
 * asynchronously, and the instance is a stand-in whose `exports` forward to the real ones once
 * WebAssembly.instantiate has made them. Until then a call to an init entry point
 * (`__wbindgen_start`, `_initialize`) is queued and runs first thing; any other use of an export
 * throws, saying why. The box's `import()` (node.ts) waits for the instances its module started,
 * so `await import('./wasm.js')` resolves to a module that is ready, as in Node; a plain
 * `require()` gets the stand-in, which works once the instance is done.
 *
 * Only a call the browser refused takes this path: everything else is the browser's own
 * WebAssembly, and in Node or a worker nothing changes.
 */

type WasmNamespace = typeof WebAssembly;

/** What the box's import() uses: a mark before it loads a module, and the wait for what that started. */
export interface DeferredWasm {
	/** The latest stand-in instance so far. */
	seq(): number;
	/** A promise for every stand-in instance started after `mark`, or null when there are none. */
	after(mark: number): Promise<void> | null;
}

/** Where node.ts's import() finds the DeferredWasm (a global, because module code calls it). */
export const DEFERRED_WASM_KEY = Symbol.for('lifo.wasm.deferred');

/** Exports a loader calls right after instantiating, for their side effects only. */
const INIT_EXPORTS = new Set(['__wbindgen_start', '_initialize', '__wasm_call_ctors']);

const pending = new Set<{ seq: number; done: Promise<void> }>();
let lastSeq = 0;

export const deferredWasm: DeferredWasm = {
	seq: () => lastSeq,
	after(mark) {
		const started = [...pending].filter((p) => p.seq > mark);
		return started.length ? Promise.all(started.map((p) => p.done)).then(() => undefined) : null;
	},
};

/** The browser's "only asynchronously on the main thread" refusal (Chrome: a RangeError). */
function refused(e: unknown): boolean {
	return !!e && (e as Error).name === 'RangeError' && /main thread/i.test((e as Error).message);
}

function notReady(name: string): Error {
	return new Error(
		`[lifo] WebAssembly export "${name}" was used before its module finished instantiating. The module is over 8 MB, ` +
			'which a page\'s main thread may only instantiate asynchronously: load it with await import(), or run the box in a worker.',
	);
}

/**
 * An Instance whose exports are the real ones once `compiling` resolves and the instance is made.
 * `instantiate` is WebAssembly.instantiate (module form).
 */
function standInInstance(
	compiling: Promise<WebAssembly.Module>,
	imports: WebAssembly.Imports | undefined,
	instantiate: (m: WebAssembly.Module, i?: WebAssembly.Imports) => Promise<WebAssembly.Instance>,
	proto: object,
): WebAssembly.Instance {
	let real: WebAssembly.Exports | null = null;
	let failure: unknown = null;
	const queued: [string, unknown[]][] = [];

	const exports = new Proxy(Object.create(null) as WebAssembly.Exports, {
		get(_t, key) {
			if (real) return Reflect.get(real, key);
			if (failure) throw failure;
			// Not a thenable (await, Promise.resolve) and no symbol protocols until it's real.
			if (typeof key !== 'string' || key === 'then') return undefined;
			if (INIT_EXPORTS.has(key)) return (...args: unknown[]) => void queued.push([key, args]);
			throw notReady(key);
		},
		has: (_t, key) => (real ? Reflect.has(real, key) : false),
		ownKeys: () => (real ? Reflect.ownKeys(real) : []),
		getOwnPropertyDescriptor(_t, key) {
			const d = real ? Reflect.getOwnPropertyDescriptor(real, key) : undefined;
			// The real exports object is frozen; the proxy's target isn't, so report it configurable.
			return d ? { ...d, configurable: true } : undefined;
		},
		set: () => false,
		defineProperty: () => false,
		deleteProperty: () => false,
	});

	const done = compiling
		.then((m) => instantiate(m, imports))
		.then((instance) => {
			real = instance.exports;
			for (const [name, args] of queued.splice(0)) (real[name] as (...a: unknown[]) => unknown)(...args);
		})
		.catch((e) => {
			if (!real) failure = e;
			throw e;
		});
	const entry = { seq: ++lastSeq, done };
	pending.add(entry);
	// Settled either way: out of the pending set. An importer waiting on it sees a failure through after().
	done.then(
		() => pending.delete(entry),
		() => pending.delete(entry),
	);

	const instance = Object.create(proto) as WebAssembly.Instance;
	Object.defineProperty(instance, 'exports', { value: exports, enumerable: true });
	return instance;
}

const patched = new WeakSet<object>();

/**
 * Let synchronous Module/Instance construction of a large module go ahead on a page's main
 * thread, deferred (see the top of this file). Patches `wa` in place, once; also publishes
 * DeferredWasm on globalThis for node.ts's import().
 */
export function deferLargeSyncWasm(wa: WasmNamespace | undefined = (globalThis as { WebAssembly?: WasmNamespace }).WebAssembly): void {
	if (!wa || patched.has(wa)) return;
	patched.add(wa);
	(globalThis as Record<symbol, unknown>)[DEFERRED_WASM_KEY] = deferredWasm;

	const NativeModule = wa.Module;
	const NativeInstance = wa.Instance;
	const nativeInstantiate = wa.instantiate;
	/** Stand-in modules (refused synchronous compiles) → their async compile. */
	const compiling = new WeakMap<object, Promise<WebAssembly.Module>>();
	const instantiateModule = (m: WebAssembly.Module, imports?: WebAssembly.Imports) =>
		nativeInstantiate.call(wa, m, imports) as Promise<WebAssembly.Instance>;

	function Module(this: unknown, bytes: BufferSource): WebAssembly.Module {
		if (!new.target) throw new TypeError("WebAssembly.Module must be invoked with 'new'");
		try {
			return new NativeModule(bytes);
		} catch (e) {
			if (!refused(e)) throw e;
			// compile() copies the bytes before it returns, so the caller may reuse its buffer.
			const job = wa!.compile(bytes);
			job.catch(() => {}); // reported through the instance (or instantiate) that uses it
			const stand = Object.create(NativeModule.prototype) as WebAssembly.Module;
			compiling.set(stand, job);
			return stand;
		}
	}
	Module.prototype = NativeModule.prototype;
	for (const name of ['exports', 'imports', 'customSections'] as const) {
		const native = NativeModule[name] as (...a: unknown[]) => unknown;
		(Module as unknown as Record<string, unknown>)[name] = (m: object, ...rest: unknown[]) => {
			if (compiling.has(m)) {
				throw new Error(`[lifo] WebAssembly.Module.${name}() was called on a module over 8 MB that is still compiling (a page's main thread compiles it asynchronously).`);
			}
			return native.call(NativeModule, m, ...rest);
		};
	}

	function Instance(this: unknown, module: WebAssembly.Module, imports?: WebAssembly.Imports): WebAssembly.Instance {
		if (!new.target) throw new TypeError("WebAssembly.Instance must be invoked with 'new'");
		const job = compiling.get(module);
		if (!job) {
			try {
				return new NativeInstance(module, imports);
			} catch (e) {
				if (!refused(e)) throw e;
			}
		}
		return standInInstance(job ?? Promise.resolve(module), imports, instantiateModule, NativeInstance.prototype);
	}
	Instance.prototype = NativeInstance.prototype;

	try {
		wa.Module = Module as unknown as typeof WebAssembly.Module;
		wa.Instance = Instance as unknown as typeof WebAssembly.Instance;
		// A stand-in module passed to the async API: wait for its compile, then instantiate the real one.
		wa.instantiate = function (this: unknown, source: unknown, imports?: WebAssembly.Imports) {
			const job = compiling.get(source as object);
			if (job) return job.then((m) => instantiateModule(m, imports));
			return (nativeInstantiate as (...a: unknown[]) => unknown).call(wa, source, imports);
		} as typeof WebAssembly.instantiate;
	} catch {
		// A frozen WebAssembly namespace: leave it alone.
	}
}
