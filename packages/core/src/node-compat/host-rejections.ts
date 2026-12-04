/**
 * Unhandled promise rejections from box programs, on a Node host (lifo-sh, a server running
 * Sandboxes).
 *
 * A box program runs in the host's own JavaScript realm, so a promise it leaves rejected
 * reaches the host process's unhandled-rejection handling. With nothing listening, Node raises
 * it as an uncaught exception and the host dies: `node -e "Promise.reject(new Error())"` in a
 * box ended lifo-sh. In a browser the node runner listens for `unhandledrejection` on the
 * realm (node.ts); this is the Node host's version of that.
 *
 * Each run executes inside an AsyncLocalStorage context of the host's, and Node calls
 * 'unhandledRejection' listeners in the context the promise was created in, so a rejection is
 * given to the run it came from:
 *
 * - a run that's still going ends the way Node would end that program (node.ts prints it);
 * - a run that already ended (a promise settled after the program finished) is dropped, as
 *   that process is gone;
 * - anything else came from the host's own code, and is handled as Node does when nothing
 *   listens: raised as an uncaught exception, unless the host listens for 'unhandledRejection'
 *   itself or runs with --unhandled-rejections=warn or none.
 */

export interface RunRejections {
	/** False once the run has ended: late rejections from its code are dropped. */
	live: boolean;
	onRejection(reason: unknown): void;
}

interface HostProcess {
	pid?: number;
	versions?: { node?: string };
	execArgv?: string[];
	env?: Record<string, string | undefined>;
	getBuiltinModule?: (id: string) => unknown;
	on(event: string, fn: (...a: unknown[]) => void): unknown;
	listenerCount(event: string): number;
	emitWarning(warning: string | Error, type?: string, code?: string): void;
}

interface HostAsyncLocalStorage<T> {
	run<R>(store: T, fn: () => R): R;
	getStore(): T | undefined;
}

interface HostAsyncHooks {
	AsyncLocalStorage: (new <T>() => HostAsyncLocalStorage<T>) & { bind<F>(fn: F): F };
}

// The host's own process, read when Lifo loads: on a Node host it's the real one (box code
// never replaces it there); in a browser there is none.
const HOST = (globalThis as { process?: HostProcess }).process;
const IS_NODE_HOST = !!HOST && typeof HOST.pid === 'number' && !!HOST.versions?.node && typeof HOST.on === 'function';

let hooks: HostAsyncHooks | null | undefined;
let storage: HostAsyncLocalStorage<RunRejections> | null = null;

function hostHooks(): HostAsyncHooks | null {
	if (hooks !== undefined) return hooks;
	hooks = null;
	if (IS_NODE_HOST && typeof HOST!.getBuiltinModule === 'function') {
		try {
			const mod = HOST!.getBuiltinModule('node:async_hooks') as HostAsyncHooks | undefined;
			if (mod?.AsyncLocalStorage) hooks = mod;
		} catch { /* not available */ }
	}
	return hooks;
}

/** --unhandled-rejections, from the host's flags or NODE_OPTIONS (default throw). */
function rejectionMode(): string {
	const flags = [...(HOST?.execArgv ?? []), ...(HOST?.env?.NODE_OPTIONS ?? '').split(/\s+/)];
	for (const f of flags) {
		const m = /^--unhandled-rejections=(\S+)$/.exec(f);
		if (m) return m[1];
	}
	return 'throw';
}

function describe(reason: unknown): string {
	try {
		return typeof reason === 'string' ? reason : JSON.stringify(reason) ?? String(reason);
	} catch {
		return String(reason);
	}
}

/** What Node does with a rejection nobody handles, for the host's own rejections. */
function hostDefault(reason: unknown): void {
	// The host listens itself: it has decided what to do (it was called with this one too).
	if (HOST!.listenerCount('unhandledRejection') > 1) return;
	const mode = rejectionMode();
	if (mode === 'none') return;
	if (mode === 'warn' || mode === 'warn-with-error-code') {
		HOST!.emitWarning(reason instanceof Error ? reason : `Unhandled promise rejection: ${describe(reason)}`, 'UnhandledPromiseRejectionWarning');
		return;
	}
	if (reason instanceof Error) throw reason;
	const err = new Error(
		'This error originated either by throwing inside of an async function without a catch block, ' +
			`or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason "${describe(reason)}".`,
	) as Error & { code: string };
	err.code = 'ERR_UNHANDLED_REJECTION';
	throw err;
}

function ensureStorage(): HostAsyncLocalStorage<RunRejections> | null {
	if (storage) return storage;
	const h = hostHooks();
	if (!h) return null;
	storage = new h.AsyncLocalStorage<RunRejections>();
	const store = storage;
	HOST!.on('unhandledRejection', (reason: unknown) => {
		const run = store.getStore();
		if (!run) {
			hostDefault(reason);
			return;
		}
		if (run.live) run.onRejection(reason);
	});
	return storage;
}

/** Whether runs get their rejections here (a Node host), instead of from the realm's event. */
export function hostTracksRejections(): boolean {
	return hostHooks() !== null;
}

/** Run `fn` (and everything it starts) as `run`'s code, for rejections. Just calls it in a browser. */
export function runWithRejections<R>(run: RunRejections, fn: () => R): R {
	const store = ensureStorage();
	return store ? store.run(run, fn) : fn();
}

/**
 * `fn` tied to the run active now, wherever it's called from later: a box server's request
 * handler runs on behalf of its own program, not of whoever sent the request.
 */
export function bindToRun<F>(fn: F): F {
	const h = hostHooks();
	return h && storage && storage.getStore() ? h.AsyncLocalStorage.bind(fn) : fn;
}
