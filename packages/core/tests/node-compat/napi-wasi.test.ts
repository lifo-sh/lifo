import { describe, it, expect, afterEach } from 'vitest';
import { VFS } from '../../src/kernel/vfs/index.js';
import { createFs } from '../../src/node-compat/fs.js';
import { createActivityTracker } from '../../src/node-compat/activity.js';
import { createNapiWasiRuntime, isNapiWasiLoader, isWasmThreadsUnavailable, type NapiWasiRuntime } from '../../src/node-compat/napi-wasi/index.js';

// A package's own wasi-worker.mjs, cut down to what it does with its host: it takes `fs`,
// `wasi`, `worker_threads`, `module` and `path` from Node and `process` for env and cwd, and
// (in older bindings) requires @napi-rs/wasm-runtime from node_modules. Its probe answers the
// first message with what it saw: the box's fs over the blocking channel, a WASI on it, and
// the loader's workerData.
const WORKER_SCRIPT = `
var fs = require('node:fs');
var createRequire = require('node:module').createRequire;
var parse = require('node:path').parse;
var WASI = require('node:wasi').WASI;
var wt = require('node:worker_threads');
var require = createRequire(__importMetaUrl);
var runtime = require('@napi-rs/wasm-runtime');
wt.parentPort.on('message', function (data) { globalThis.onmessage({ data: data }); });
globalThis.postMessage = function (msg) { wt.parentPort.postMessage(msg); };
globalThis.onmessage = function (e) {
  if (!e.data || e.data.type !== 'probe') return;
  var out = {};
  var st = fs.statSync('/data/hello.txt', { bigint: true });
  out.size = typeof st.size + ':' + String(st.size);
  out.isFile = st.isFile();
  out.isDirectory = st.isDirectory();
  out.mtimeIsDate = st.mtime instanceof Date;
  out.dirents = fs.readdirSync('/data', { withFileTypes: true })
    .map(function (d) { return d.name + (d.isDirectory() ? '/' : ''); }).sort();
  try { fs.openSync('/data/missing', 0); out.missing = 'no error'; } catch (err) { out.missing = err.code; }
  var fd = fs.openSync('/data/hello.txt', 0);
  var shared = new Uint8Array(new SharedArrayBuffer(5));
  out.readShared = fs.readSync(fd, shared, 0, 5, 0) + ':' + new TextDecoder().decode(shared.slice());
  var plain = new Uint8Array(5);
  out.readPlain = fs.readSync(fd, plain, 0, 5, 6) + ':' + new TextDecoder().decode(plain);
  fs.closeSync(fd);
  out.bigListing = fs.readdirSync('/data/many').length;
  var w = fs.openSync('/data/out.txt', 0x241);
  fs.writeSync(w, new TextEncoder().encode('from a thread'));
  fs.closeSync(w);
  var wasi = new WASI({ version: 'preview1', env: process.env, preopens: { [parse(process.cwd()).root]: '/' } });
  out.wasiImports = typeof wasi.wasiImport.fd_write + ',' + typeof wasi.wasiImport.path_open;
  out.runtime = runtime.name;
  out.thread = [wt.isMainThread, typeof wt.threadId, wt.workerData && wt.workerData.flag instanceof Int32Array].join();
  postMessage({ probe: 'done', out: out, env: process.env.PROBE_ENV, cwd: process.cwd() });
};
`;

const BOX_FILES: Record<string, string> = {
	'/app/node_modules/x-wasm32-wasi/wasi-worker.mjs': WORKER_SCRIPT,
	'/app/node_modules/@napi-rs/wasm-runtime/runtime.cjs': 'module.exports = { name: "the package runtime" };',
};

function setup() {
	const vfs = new VFS();
	vfs.mkdir('/data', { recursive: true });
	vfs.writeFile('/data/hello.txt', 'hello world');
	vfs.mkdir('/data/sub');
	vfs.mkdir('/data/many');
	// Enough names that the listing's JSON outgrows the thread's 64 KiB answer buffer.
	for (let i = 0; i < 3000; i++) vfs.writeFile(`/data/many/a-file-with-a-long-name-${i}.txt`, '');
	const fs = createFs(vfs, '/');
	const stdout: string[] = [];
	const stderr: string[] = [];
	const activity = createActivityTracker();
	const runtime = createNapiWasiRuntime({
		getFs: () => fs as unknown as Record<string, unknown>,
		env: { PROBE_ENV: 'from the box' },
		cwd: () => '/data/sub',
		stdout: { write: (s) => stdout.push(s) },
		stderr: { write: (s) => stderr.push(s) },
		activity,
		readFile: (p) => {
			if (!(p in BOX_FILES)) throw new Error(`no ${p}`);
			return BOX_FILES[p];
		},
		exists: (p) => p in BOX_FILES,
		resolve: (spec) => {
			if (spec.startsWith('node:')) return `builtin:${spec.slice(5)}`;
			return spec === '@napi-rs/wasm-runtime' ? '/app/node_modules/@napi-rs/wasm-runtime/runtime.cjs' : null;
		},
		compile: (source) => `(function (exports, require, module, __filename, __dirname, console, process, Buffer, setTimeout, setInterval, clearTimeout, clearInterval, global, __importMetaUrl) {\n${source}\n})`,
	});
	return { vfs, fs, stdout, stderr, activity, runtime };
}

describe('napi-wasi', () => {
	let runtime: NapiWasiRuntime | null = null;
	afterEach(() => {
		runtime?.dispose();
		runtime = null;
	});

	it('recognises napi-rs generated WASI loaders', () => {
		const loader = `const { WASI: __nodeWASI } = require('node:wasi')\nconst { Worker } = require('node:worker_threads')\nconst { instantiateNapiModuleSync } = require('@napi-rs/wasm-runtime')`;
		expect(isNapiWasiLoader(loader)).toBe(true);
		expect(isNapiWasiLoader(`const { WASI } = require("wasi"); require('@napi-rs/wasm-runtime')`)).toBe(true);
		expect(isNapiWasiLoader(`require('node:wasi')`)).toBe(false);
		expect(isNapiWasiLoader(`// mentions @napi-rs/wasm-runtime but loads nothing`)).toBe(false);
	});

	it("runs the package's worker script in a thread, on the box's fs, wasi and environment", async () => {
		const env = setup();
		runtime = env.runtime;
		const { worker_threads } = runtime.modulesFor('/app/node_modules/x-wasm32-wasi/x.wasi.cjs');
		const Worker = (worker_threads as { Worker: new (f: string, o: unknown) => { on(e: string, fn: (d: unknown) => void): void; postMessage(m: unknown): void } }).Worker;
		const w = new Worker('/app/node_modules/x-wasm32-wasi/wasi-worker.mjs', { workerData: { flag: new Int32Array(new SharedArrayBuffer(4)) } });
		const result = await new Promise<{ probe: string; out: Record<string, unknown>; env: string; cwd: string }>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`the thread never answered ${env.stderr.join('')}`)), 15000);
			w.on('message', (d) => {
				if ((d as { probe?: string }).probe) {
					clearTimeout(timer);
					resolve(d as never);
				}
			});
			w.on('error', (e) => {
				clearTimeout(timer);
				reject(e);
			});
			w.postMessage({ type: 'probe' });
		});
		expect(env.stderr.join('')).toBe('');
		expect(result.out).toEqual({
			size: 'bigint:11',
			isFile: true,
			isDirectory: false,
			mtimeIsDate: true,
			dirents: ['hello.txt', 'many/', 'sub/'],
			missing: 'ENOENT',
			readShared: '5:hello',
			readPlain: '5:world',
			bigListing: 3000,
			wasiImports: 'function,function',
			runtime: 'the package runtime',
			thread: 'false,number,true',
		});
		expect(result.env).toBe('from the box');
		expect(result.cwd).toBe('/data/sub');
		expect(env.vfs.readFileString('/data/out.txt')).toBe('from a thread');
	});

	it('counts promise-returning addon calls as pending work', async () => {
		const env = setup();
		runtime = env.runtime;
		let finish: () => void = () => {};
		const pending = () => new Promise<void>((r) => { finish = r; });
		class BindingBundler {
			generate() { return pending(); }
			get name() { return 'b'; }
		}
		const exports = { parse: () => pending(), parseSync: () => 1, BindingBundler };
		runtime.trackExports(exports);
		expect(exports.parseSync()).toBe(1);
		expect(env.activity.pending()).toBe(0);
		const p1 = exports.parse();
		expect(env.activity.pending()).toBe(1);
		finish();
		await p1;
		await Promise.resolve();
		expect(env.activity.pending()).toBe(0);
		const bundler = new BindingBundler();
		expect(bundler).toBeInstanceOf(BindingBundler);
		const p2 = bundler.generate();
		expect(env.activity.pending()).toBe(1);
		finish();
		await p2;
		await Promise.resolve();
		expect(env.activity.pending()).toBe(0);
		expect(bundler.name).toBe('b');
	});
});

describe('a wasm addon the host cannot run', () => {
	const threadsError = () => Object.assign(new Error('[lifo] @rolldown/binding-wasm32-wasi needs WebAssembly threads, and no threads here'), { code: 'ERR_LIFO_WASM_THREADS' });

	it('is found anywhere in the cause chain napi-rs loaders build', () => {
		// napi-rs: new Error('Cannot find native binding. npm has a bug ...', { cause: loadErrors.reduce(...) })
		const native = new Error('Cannot find module ./rolldown-binding.darwin-arm64.node');
		const wasm = threadsError();
		(wasm as Error & { cause?: unknown }).cause = native;
		expect(isWasmThreadsUnavailable(new Error('Cannot find native binding.', { cause: wasm }))).toBe(true);
		expect(isWasmThreadsUnavailable(new Error('x', { cause: [native, wasm] }))).toBe(true);
		expect(isWasmThreadsUnavailable(new AggregateError([native, wasm]))).toBe(true);
		expect(isWasmThreadsUnavailable(new Error('Cannot find native binding.', { cause: native }))).toBe(false);
		// rolldown 1.3: createLoadErrorChain copies messages into fresh Errors, dropping the code.
		// ...after Lifo's module loader prefixed the failing file's path.
		const copied = new Error(`[/app/node_modules/@rolldown/binding-wasm32-wasi/rolldown-binding.wasi.cjs] ${wasm.message}`, { cause: new Error(native.message) });
		expect(isWasmThreadsUnavailable(new Error('Cannot find native binding.', { cause: copied }))).toBe(true);
		const loop = new Error('a') as Error & { cause?: unknown };
		loop.cause = loop;
		expect(isWasmThreadsUnavailable(loop)).toBe(false);
	});

	it('ends the run with its one-line explanation, not the loader\'s error', async () => {
		const { default: node } = await import('../../src/commands/system/node.js');
		const vfs = new VFS();
		vfs.mkdir('/tmp');
		vfs.writeFile('/tmp/load.mjs', [
			`const wasm = new Error('[lifo] @rolldown/binding-wasm32-wasi needs WebAssembly threads, and this box runs on the page main thread');`,
			`throw new Error('Cannot find native binding. npm has a bug related to optional dependencies', { cause: wasm });`,
		].join('\n'));
		const out = { text: '', write(t: string) { this.text += t; } };
		const err = { text: '', write(t: string) { this.text += t; } };
		const code = await node({ args: ['/tmp/load.mjs'], env: {}, cwd: '/tmp', vfs, stdout: out, stderr: err, signal: new AbortController().signal });
		expect(code).toBe(1);
		expect(err.text).toBe('');
	});
});

describe('napi-wasi thread source', () => {
	it('names no free `process`, so an app bundler (Next.js) leaves it working in the thread', async () => {
		const { NAPI_WASI_THREAD_SOURCE } = await import('../../src/node-compat/napi-wasi/thread.js');
		const { tokenizer } = await import('acorn');
		// Turbopack and webpack rewrite a free `process` into an import of their polyfill, which
		// isn't defined inside the thread. Property access (globalThis.process, x.process) and
		// object keys (`process: {`) are left alone.
		const tokens = [...tokenizer(NAPI_WASI_THREAD_SOURCE, { ecmaVersion: 'latest' })];
		const free = tokens.filter((t, i) =>
			t.type.label === 'name' && t.value === 'process' &&
			tokens[i - 1]?.type.label !== '.' && tokens[i + 1]?.type.label !== ':');
		expect(free.map((t) => NAPI_WASI_THREAD_SOURCE.slice(t.start - 30, t.end + 30))).toEqual([]);
	});
});
