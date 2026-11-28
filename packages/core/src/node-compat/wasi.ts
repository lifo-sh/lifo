/**
 * `node:wasi`: WebAssembly System Interface on the box's filesystem.
 *
 * Node's WASI runs a WebAssembly module's file, clock and environment calls against the
 * process. A box gives the module the box's files instead: this is @tybys/wasm-util's WASI
 * (the implementation napi-rs and emnapi use in browsers) on the box's `fs`, behind Node's
 * constructor and methods (`getImportObject`, `start`, `initialize`, `wasiImport`). Output the
 * module writes to stdout and stderr goes to the program's.
 *
 * napi-rs wasm32-wasi loaders (Rolldown, Oxc, ...) require it on the main thread, and their
 * own worker script requires it on every thread (node-compat/napi-wasi), so the library is
 * kept as its source text, which this realm and those threads both evaluate.
 */

import WASM_UTIL_SOURCE from '../../node_modules/@tybys/wasm-util/dist/wasm-util.min.js?raw';

export { WASM_UTIL_SOURCE };

interface WasmUtilWASI {
	wasiImport: Record<string, unknown>;
	getImportObject(): Record<string, unknown>;
	start(instance: unknown): number | undefined;
	initialize(instance: unknown): void;
}

interface WasmUtil {
	WASI: new (options: Record<string, unknown>) => WasmUtilWASI;
}

let wasmUtil: WasmUtil | null = null;

/** @tybys/wasm-util's exports, evaluated once per realm from its UMD build. */
function loadWasmUtil(): WasmUtil {
	if (wasmUtil) return wasmUtil;
	const module = { exports: {} as WasmUtil };
	new Function('exports', 'module', WASM_UTIL_SOURCE)(module.exports, module);
	wasmUtil = module.exports;
	return wasmUtil;
}

interface Output {
	write(s: string): void;
}

export interface WasiHost {
	/** The box's `fs` module for this program. */
	getFs(): Record<string, unknown>;
	stdout: Output;
	stderr: Output;
}

/** Node's WASI options; `version` is required, as in Node 20+. */
export interface WasiOptions {
	version?: 'preview1' | 'unstable';
	args?: string[];
	env?: Record<string, string | undefined>;
	preopens?: Record<string, string>;
	returnOnExit?: boolean;
}

function stringEnv(env: Record<string, unknown> | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(env ?? {})) if (typeof v === 'string') out[k] = v;
	return out;
}

/** The `wasi` module for a program in a box. */
export function createWasiModule(host: WasiHost): { WASI: new (options?: WasiOptions) => WasmUtilWASI } {
	const print = (out: Output) => (...a: unknown[]) => out.write(a.map(String).join(' ') + '\n');

	class WASI {
		readonly wasiImport: Record<string, unknown>;
		private readonly inner: WasmUtilWASI;
		private readonly version: string;

		constructor(options: WasiOptions = {}) {
			if (options.version !== 'preview1' && options.version !== 'unstable') {
				throw Object.assign(new TypeError('The "options.version" property must be one of: \'unstable\', \'preview1\'.'), { code: 'ERR_INVALID_ARG_VALUE' });
			}
			this.version = options.version;
			this.inner = new (loadWasmUtil().WASI)({
				version: options.version,
				args: options.args ?? [],
				env: stringEnv(options.env),
				preopens: options.preopens ?? {},
				returnOnExit: options.returnOnExit ?? true,
				fs: host.getFs(),
				print: print(host.stdout),
				printErr: print(host.stderr),
			});
			this.wasiImport = this.inner.wasiImport;
		}

		getImportObject(): Record<string, unknown> {
			return { [this.version === 'unstable' ? 'wasi_unstable' : 'wasi_snapshot_preview1']: this.wasiImport };
		}

		start(instance: unknown): number | undefined {
			return this.inner.start(instance);
		}

		initialize(instance: unknown): void {
			this.inner.initialize(instance);
		}
	}

	return { WASI: WASI as unknown as new (options?: WasiOptions) => WasmUtilWASI };
}
