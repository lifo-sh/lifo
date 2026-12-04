/**
 * The script each WASI thread of a napi-rs wasm binding runs (see ./index.ts).
 *
 * A threaded napi-rs binding (`wasm32-wasip1-threads`) asks its loader for a new Worker for
 * every wasm thread, and the loader starts the package's own `wasi-worker.mjs` in it. That
 * script runs here, unmodified, as it would in a Node worker thread. What it gets from Node is
 * the box's version:
 *
 * - `node:fs`: the box's files. Every call is a blocking request to the thread that owns the
 *   VFS (a SharedArrayBuffer and Atomics.wait), answered by ./fs-server.ts.
 * - `node:wasi`: @tybys/wasm-util's WASI on that fs (the same as the box's `wasi`, see
 *   ../wasi.ts), its stdout/stderr going to the box's terminal.
 * - `node:worker_threads`: `parentPort` (the channel to the main thread), `workerData` and
 *   `threadId` from the loader; `node:module`'s createRequire, `node:path`, and a `process`
 *   with the box's environment and working directory.
 * - Its other modules (`@napi-rs/wasm-runtime` for older bindings) come from the box's
 *   node_modules: the main thread sends them, already wrapped as CommonJS functions.
 *
 * It runs as a Node `worker_threads` eval script on a Node host, or as a classic Web Worker
 * from a Blob URL in a browser, and is serialized with Function#toString, so it must not
 * reference anything outside its own body (no imports, no TypeScript-only helpers).
 */
/* eslint-disable */
// @ts-nocheck -- plain ES5-ish JavaScript that runs in a fresh worker realm, not in this module.
export function napiWasiThread(): void {
	'use strict';
	var g = globalThis;
	// This function runs from its source text (NAPI_WASI_THREAD_SOURCE), so it gets whatever the
	// app's bundler made of it: Next.js (Turbopack, webpack) rewrites a free `process` into an
	// import of its polyfill, which doesn't exist in the thread ("…process.js… is not defined").
	// Property access on globalThis is left alone, and Node is checked before `require` is touched.
	var hostProcess = (g as unknown as { process?: { versions?: { node?: string } } }).process;
	var isNode = !!(hostProcess && hostProcess.versions && hostProcess.versions.node) && typeof require === 'function';
	var wt = isNode ? require('node:worker_threads') : null;
	var port = wt ? wt.parentPort : null;
	// The thread's own way to message the main thread, kept before the worker script replaces
	// globalThis.postMessage with its own.
	var nativePost = port
		? function (msg, transfer) { port.postMessage(msg, transfer); }
		: g.postMessage.bind(g);
	var post = function (msg) { nativePost(msg); };

	// ── The box's fs, one blocking request at a time ──
	// Response layout (Int32 words): [0] status 0 pending, 1 ok, 2 threw, 3 too big;
	// [1] byte length; [2] token to fetch a too-big answer; bytes from offset 16 (JSON).
	function createFs(bufferSize) {
		var decoder = new TextDecoder();
		var sab = new SharedArrayBuffer(bufferSize);
		var words = new Int32Array(sab);

		function revive(_key, v) {
			if (!v || typeof v !== 'object' || typeof v.__lifo !== 'string') return v;
			switch (v.__lifo) {
				case 'bigint': return BigInt(v.v);
				case 'bytes': return new Uint8Array(v.v);
				case 'stat': return makeStat(v);
				case 'dirent': return makeDirent(v);
				case 'error': {
					var e = new Error(v.message);
					if (v.code !== undefined) e.code = v.code;
					if (v.errno !== undefined) e.errno = v.errno;
					if (v.syscall !== undefined) e.syscall = v.syscall;
					if (v.path !== undefined) e.path = v.path;
					return e;
				}
			}
			return v;
		}
		function kindFns(target, kind) {
			target.isFile = function () { return kind === 'file'; };
			target.isDirectory = function () { return kind === 'directory'; };
			target.isSymbolicLink = function () { return kind === 'symlink'; };
			target.isBlockDevice = function () { return false; };
			target.isCharacterDevice = function () { return false; };
			target.isFIFO = function () { return false; };
			target.isSocket = function () { return false; };
			return target;
		}
		function makeStat(v) {
			var s = {};
			for (var k in v) if (k !== '__lifo' && k !== 'kind') s[k] = v[k];
			['atime', 'mtime', 'ctime', 'birthtime'].forEach(function (t) {
				var ms = s[t + 'Ms'];
				if (ms !== undefined) s[t] = new Date(Number(ms));
			});
			return kindFns(s, v.kind);
		}
		function makeDirent(v) {
			return kindFns({ name: v.name, path: v.path, parentPath: v.path }, v.kind);
		}
		function readAnswer(buf, w) {
			var status = Atomics.load(w, 0);
			var len = Atomics.load(w, 1);
			// TextDecoder refuses views on shared memory, so copy out first.
			var text = len ? decoder.decode(new Uint8Array(buf, 16, len).slice()) : '';
			var value = text ? JSON.parse(text, revive) : undefined;
			if (status === 2) throw value;
			return value;
		}
		function request(method, args) {
			Atomics.store(words, 0, 0);
			post({ __lifo_fs__: { sab: sab, method: method, args: args } });
			Atomics.wait(words, 0, 0);
			if (Atomics.load(words, 0) !== 3) return readAnswer(sab, words);
			// The answer didn't fit: fetch it into a buffer of the size the main thread asked for.
			// (rounded up to whole Int32 words, which the header view needs)
			var big = new SharedArrayBuffer(16 + ((Atomics.load(words, 1) + 3) & ~3));
			var bigWords = new Int32Array(big);
			post({ __lifo_fs__: { sab: big, fetch: Atomics.load(words, 2) } });
			Atomics.wait(bigWords, 0, 0);
			return readAnswer(big, bigWords);
		}

		var fs = {};
		[
			'accessSync', 'chmodSync', 'closeSync', 'copyFileSync', 'existsSync', 'fchmodSync', 'fdatasyncSync',
			'fstatSync', 'fsyncSync', 'ftruncateSync', 'futimesSync', 'linkSync', 'lstatSync', 'lutimesSync',
			'mkdirSync', 'openSync', 'readdirSync', 'readFileSync', 'readlinkSync', 'realpathSync', 'renameSync',
			'rmdirSync', 'rmSync', 'statSync', 'symlinkSync', 'truncateSync', 'unlinkSync', 'utimesSync',
			'writeFileSync', 'writeSync',
		].forEach(function (name) {
			fs[name] = function () { return request(name, Array.prototype.slice.call(arguments)); };
		});
		// readSync fills the caller's buffer. A view on the shared wasm memory travels by
		// reference, so the main thread writes straight into it; anything else is read into a
		// shared scratch buffer and copied.
		fs.readSync = function (fd, buffer, offset, length, position) {
			if (offset && typeof offset === 'object') {
				position = offset.position;
				length = offset.length;
				offset = offset.offset;
			}
			offset = offset || 0;
			if (length === undefined) length = buffer.byteLength - offset;
			if (position === undefined) position = null;
			if (buffer.buffer instanceof SharedArrayBuffer) return request('readSync', [fd, buffer, offset, length, position]);
			var scratch = new Uint8Array(new SharedArrayBuffer(Math.max(length, 1)));
			var n = request('readSync', [fd, scratch, 0, length, position]);
			new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength).set(scratch.subarray(0, n), offset);
			return n;
		};
		return fs;
	}

	// ── Node's path, POSIX, for a browser thread ──
	function createPath() {
		function normalizeParts(parts, absolute) {
			var out = [];
			for (var i = 0; i < parts.length; i++) {
				var p = parts[i];
				if (!p || p === '.') continue;
				if (p === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!absolute) out.push('..'); }
				else out.push(p);
			}
			return out;
		}
		function normalize(p) {
			var absolute = p.charAt(0) === '/';
			var joined = normalizeParts(p.split('/'), absolute).join('/');
			return (absolute ? '/' : '') + joined || (absolute ? '/' : '.');
		}
		function join() {
			var parts = Array.prototype.filter.call(arguments, function (a) { return a; });
			return parts.length ? normalize(parts.join('/')) : '.';
		}
		function resolve() {
			var out = '';
			for (var i = arguments.length - 1; i >= 0 && out.charAt(0) !== '/'; i--) {
				if (arguments[i]) out = arguments[i] + (out ? '/' + out : '');
			}
			return normalize(out.charAt(0) === '/' ? out : '/' + out);
		}
		function dirname(p) {
			var i = p.lastIndexOf('/');
			return i < 0 ? '.' : i === 0 ? '/' : p.slice(0, i);
		}
		function basename(p, ext) {
			var b = p.slice(p.lastIndexOf('/') + 1);
			return ext && b.slice(-ext.length) === ext ? b.slice(0, -ext.length) : b;
		}
		function extname(p) {
			var b = basename(p);
			var i = b.lastIndexOf('.');
			return i <= 0 ? '' : b.slice(i);
		}
		function parse(p) {
			var root = p.charAt(0) === '/' ? '/' : '';
			var base = basename(p);
			var ext = extname(p);
			return { root: root, dir: dirname(p), base: base, ext: ext, name: ext ? base.slice(0, -ext.length) : base };
		}
		var path = {
			sep: '/', delimiter: ':', normalize: normalize, join: join, resolve: resolve, dirname: dirname,
			basename: basename, extname: extname, parse: parse,
			isAbsolute: function (p) { return p.charAt(0) === '/'; },
			relative: function (from, to) {
				var a = resolve(from).split('/').filter(Boolean), b = resolve(to).split('/').filter(Boolean);
				var i = 0;
				while (i < a.length && i < b.length && a[i] === b[i]) i++;
				return a.slice(i).map(function () { return '..'; }).concat(b.slice(i)).join('/');
			},
		};
		path.posix = path;
		return path;
	}

	// ── CommonJS over the modules the main thread sent ──
	function createLoader(modules, builtins) {
		var cache = {};
		// Node threads have setImmediate; a browser Worker doesn't.
		var setImmediateFn = typeof setImmediate === 'function' ? setImmediate : function (fn) {
			var args = Array.prototype.slice.call(arguments, 1);
			return setTimeout(function () { fn.apply(null, args); }, 0);
		};
		var clearImmediateFn = typeof clearImmediate === 'function' ? clearImmediate : clearTimeout;
		function dirOf(p) {
			var i = p.lastIndexOf('/');
			return i <= 0 ? '/' : p.slice(0, i);
		}
		// A Node eval worker puts its require on globalThis. Reading it from there keeps this
		// lookup by name out of sight of bundlers that parse this function inside the library
		// (Next's Turbopack fails the build on a require() of a computed name).
		var nodeRequire = isNode ? g.require : null;
		function builtin(name) {
			var bare = name.indexOf('node:') === 0 ? name.slice(5) : name;
			if (Object.prototype.hasOwnProperty.call(builtins, bare)) return builtins[bare];
			if (nodeRequire) return nodeRequire('node:' + bare);
			throw new Error("Cannot find module '" + name + "' (not available in a WASI thread)");
		}
		/** require() as seen from `path`, by the main thread's resolution of its literal requires. */
		function requireFrom(path) {
			var deps = (modules[path] && modules[path].deps) || {};
			return function (spec) {
				var target = Object.prototype.hasOwnProperty.call(deps, spec) ? deps[spec] : undefined;
				if (typeof target === 'string') return target.indexOf('builtin:') === 0 ? builtin(target.slice(8)) : load(target);
				// null: the main thread looked and found nothing; undefined: not a literal require.
				if (target === null) throw new Error("Cannot find module '" + spec + "' from '" + path + "'");
				return builtin(spec);
			};
		}
		builtins.module = {
			createRequire: function (from) {
				var p = String(from && from.href ? from.href : from);
				if (p.indexOf('file://') === 0) p = decodeURIComponent(p.slice(7));
				return requireFrom(p);
			},
		};
		function load(path) {
			if (cache[path]) return cache[path].exports;
			var m = modules[path];
			if (!m) throw new Error("Cannot find module '" + path + "'");
			var module = { exports: {} };
			cache[path] = module;
			if (m.json !== undefined) {
				module.exports = m.json;
				return module.exports;
			}
			var fn = (0, eval)(m.code + '\n//# sourceURL=lifo-wasi-thread://' + path);
			var url = 'file://' + path;
			// Same parameters, in the same order, as the box's module wrapper (node.ts).
			fn.call(
				module.exports,
				module.exports, requireFrom(path), module, path, dirOf(path),
				console, builtins.process, g.Buffer,
				setTimeout, setInterval, clearTimeout, clearInterval, g,
				url, { url: url, filename: path, dirname: dirOf(path) },
				function () { throw new Error('import.meta.resolve is not supported in a WASI thread'); },
				undefined, undefined, g.self, g.navigator, g.fetch,
				setImmediateFn, clearImmediateFn,
			);
			return module.exports;
		}
		return load;
	}

	function evaluateUmd(source) {
		var module = { exports: {} };
		new Function('exports', 'module', source)(module.exports, module);
		return module.exports;
	}

	function start(init) {
		var fs = createFs(init.fsBufferSize || 65536);
		var wasmUtil = evaluateUmd(init.wasi);
		var printer = function (fd) {
			return function () {
				post({ __lifo_stdio__: { fd: fd, text: Array.prototype.map.call(arguments, String).join(' ') + '\n' } });
			};
		};

		// The worker script listens on parentPort and calls globalThis.onmessage itself. A
		// browser Worker has no parentPort: give it one, and keep the script's onmessage out of
		// the browser's hands (an own property shadows the event handler), so each message
		// reaches it once.
		var parentPort = port;
		if (!parentPort) {
			var listeners = [];
			parentPort = {
				on: function (event, fn) { if (event === 'message') listeners.push(fn); return parentPort; },
				off: function (event, fn) { listeners = listeners.filter(function (f) { return f !== fn; }); return parentPort; },
				postMessage: function (msg, transfer) { nativePost(msg, transfer); },
				start: function () {},
				ref: function () {},
				unref: function () {},
			};
			parentPort.addListener = parentPort.on;
			parentPort.removeListener = parentPort.off;
			g.onmessage = null;
			Object.defineProperty(g, 'onmessage', { value: null, writable: true, configurable: true, enumerable: true });
			g.addEventListener('message', function (e) {
				for (var i = 0; i < listeners.length; i++) listeners[i](e.data);
			});
		}

		var env = init.env || {};
		var builtins = {
			fs: fs,
			path: isNode ? require('node:path').posix : createPath(),
			wasi: {
				WASI: function WASI(options) {
					var o = options || {};
					return new wasmUtil.WASI({
						version: o.version || 'preview1',
						args: o.args || [],
						env: o.env || {},
						preopens: o.preopens || {},
						returnOnExit: o.returnOnExit === undefined ? true : o.returnOnExit,
						fs: fs,
						print: printer(1),
						printErr: printer(2),
					});
				},
			},
			worker_threads: {
				isMainThread: false,
				parentPort: parentPort,
				workerData: init.workerData === undefined ? null : init.workerData,
				threadId: init.threadId,
				Worker: function Worker() { throw new Error('[lifo] a WASI thread cannot start threads of its own'); },
			},
			process: {
				env: env,
				argv: ['node'],
				execArgv: [],
				platform: 'linux',
				arch: 'wasm32',
				pid: 1,
				versions: isNode ? hostProcess!.versions : { node: init.nodeVersion },
				version: 'v' + (isNode ? hostProcess!.versions!.node : init.nodeVersion),
				cwd: function () { return init.cwd || '/'; },
				nextTick: function (fn) {
					var args = Array.prototype.slice.call(arguments, 1);
					queueMicrotask(function () { fn.apply(null, args); });
				},
				emitWarning: function () {},
				on: function () { return builtins.process; },
				once: function () { return builtins.process; },
				off: function () { return builtins.process; },
				exit: function (code) { throw new Error('process.exit(' + code + ') in a WASI thread'); },
			},
		};
		builtins.worker_threads.default = builtins.worker_threads;

		// Worker scripts written for Node set `self` (emnapi's thread code expects it). A
		// browser Worker has one already, as a getter that throws on assignment: make it a
		// plain property, as it is in a Node thread once the script has run.
		try {
			Object.defineProperty(g, 'self', { value: g, writable: true, configurable: true, enumerable: true });
		} catch (e) {
			if (g.self !== g) g.self = g;
		}

		createLoader(init.modules, builtins)(init.script);
	}

	function fail(err) {
		post({ __lifo_thread_error__: { message: String(err && err.stack || err) } });
		throw err;
	}

	if (port) {
		try {
			start(wt.workerData);
		} catch (err) {
			fail(err);
		}
	} else {
		// Browser: the first message carries what workerData does on Node.
		g.onmessage = function (e) {
			var init = e && e.data && e.data.__lifo_init__;
			if (!init) return;
			g.onmessage = null;
			try {
				start(init);
			} catch (err) {
				fail(err);
			}
		};
	}
}

/** The thread script as source text, ready for `new Worker(…, { eval: true })` or a Blob URL. */
export const NAPI_WASI_THREAD_SOURCE = `(${napiWasiThread.toString()})();\n`;
