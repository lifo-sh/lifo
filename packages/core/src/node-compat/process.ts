import { bindToFrame } from './async-context.js';
import { scheduleTick } from './event-loop.js';
import type { CommandOutputStream, CommandInputStream } from '../commands/types.js';
import { Buffer } from './buffer.js';
import { OPEN_READLINE_INTERFACES } from './readline.js';

/**
 * Build a Node-like `process.stdin` backed by the shell's terminal input.
 *
 * This is what makes interactive CLIs work in the VM (e.g. `expo start`'s
 * keypress menu, which needs setRawMode + resume + on('data')). The shell
 * already delivers raw keypresses to `input` (a TerminalStdin) once raw mode is
 * on, so here we: toggle raw mode through `setRawMode`, and in flowing mode pump
 * `input.read()` and emit each keypress as a 'data' event (Node semantics:
 * adding a 'data' listener or calling resume() starts the flow).
 */
export function createInteractiveStdin(
  input: CommandInputStream | undefined,
  setRawMode: ((enabled: boolean) => void) | undefined,
  interactive: boolean,
) {
  const listeners: Record<string, Array<(...a: unknown[]) => void>> = {};
  let flowing = false;
  let ended = false;
  let encoding: string | null = null;

  const emit = (event: string, ...args: unknown[]) => {
    (listeners[event] ? [...listeners[event]] : []).forEach((fn) => fn(...args));
  };

  // Input that arrived while paused, handed out on the next resume() (Node buffers a paused
  // stream the same way). Without it, a key typed between two prompts reached no one.
  const held: string[] = [];
  let pumping = false;

  const deliver = (chunk: string) => {
    stdin.inputSeq++; // bump so the node runner sees stdin is actively read
    emit('data', encoding ? chunk : Buffer.from(chunk));
  };

  async function pump() {
    // One reader at a time: pause() can't cancel a read in flight, so a quick
    // pause/resume would otherwise start a second loop next to the first.
    if (pumping) return;
    pumping = true;
    try {
      while (flowing && held.length > 0) deliver(held.shift()!);
      while (flowing && !ended && input) {
        const chunk = await input.read();
        if (chunk === null) { ended = true; emit('end'); break; }
        if (chunk === '') continue;
        if (!flowing) { held.push(chunk); break; }
        deliver(chunk);
      }
    } finally {
      pumping = false;
    }
    if (!flowing && readers() > 0) void readablePump();
  }

  // Paused mode with 'readable' listeners (Ink, which Claude Code's TUI is built on): input is
  // buffered, 'readable' says there is some, and read() hands it out (Node semantics). read()
  // used to always return null, so such a program never saw a key.
  const readBuffer: string[] = [];
  const readers = () => listeners['readable']?.length ?? 0;
  async function readablePump() {
    if (pumping) return;
    pumping = true;
    try {
      if (held.length > 0) { readBuffer.push(...held.splice(0)); emit('readable'); }
      while (!flowing && !ended && input && readers() > 0) {
        const chunk = await input.read();
        if (chunk === null) { ended = true; emit('readable'); emit('end'); break; }
        if (chunk === '') continue;
        if (flowing || readers() === 0) { held.push(chunk); break; }
        stdin.inputSeq++;
        readBuffer.push(chunk);
        emit('readable');
      }
    } finally {
      pumping = false;
    }
    if (flowing) void pump();
  }

  const stdin = {
    isTTY: interactive,
    isRaw: false,
    /** Bumped on every input chunk; the node runner uses it to tell a
     *  live prompt (recent input) from a leftover consumer (idle). */
    inputSeq: 0,
    fd: 0,
    readable: true,
    setRawMode(v: boolean) { stdin.isRaw = !!v; setRawMode?.(!!v); return stdin; },
    resume() {
      if (!flowing && !ended) {
        flowing = true;
        // What a 'readable' reader left unread comes first.
        if (readBuffer.length > 0) held.unshift(readBuffer.splice(0).join(''));
        void pump();
      }
      return stdin;
    },
    pause() { flowing = false; return stdin; },
    setEncoding(enc: string) { encoding = enc; return stdin; },
    read() {
      if (readBuffer.length === 0) return null;
      const text = readBuffer.splice(0).join('');
      const out = encoding ? text : Buffer.from(text);
      // In paused mode, what read() returns is also a 'data' event, as in Node.
      if ((listeners['data']?.length ?? 0) > 0) emit('data', out);
      return out;
    },
    ref() { return stdin; },
    unref() { return stdin; },
    on(event: string, fn: (...a: unknown[]) => void) {
      (listeners[event] ||= []).push(fn);
      // A 'readable' listener puts the stream in paused mode; 'data' alone makes it flow.
      if (event === 'readable') { flowing = false; void readablePump(); }
      else if (event === 'data' && readers() === 0) stdin.resume();
      return stdin;
    },
    addListener(event: string, fn: (...a: unknown[]) => void) { return stdin.on(event, fn); },
    once(event: string, fn: (...a: unknown[]) => void) {
      const wrapped = (...a: unknown[]) => { stdin.off(event, wrapped); fn(...a); };
      return stdin.on(event, wrapped);
    },
    off(event: string, fn: (...a: unknown[]) => void) {
      if (listeners[event]) listeners[event] = listeners[event].filter((f) => f !== fn);
      return stdin;
    },
    removeListener(event: string, fn: (...a: unknown[]) => void) { return stdin.off(event, fn); },
    removeAllListeners(event?: string) {
      if (event) delete listeners[event]; else Object.keys(listeners).forEach((k) => delete listeners[k]);
      return stdin;
    },
    emit,
    listeners: (event: string) => (listeners[event] ? [...listeners[event]] : []),
    listenerCount: (event: string) => listeners[event]?.length ?? 0,
    pipe: () => stdin,
    unpipe: () => stdin,
    destroy() { ended = true; flowing = false; return stdin; },
    /**
     * True while something is actively reading stdin (an interactive prompt is
     * waiting). The node command uses this to keep the run alive.
     *
     * Requires an actual consumer, not just `flowing`: prompt libraries (e.g.
     * `prompts`, used by create-expo-app) reset raw mode and remove their
     * keypress/data listeners on close but DON'T call `pause()`, so `flowing`
     * stays true forever. Like Node — which lets a process exit once stdin has
     * no ref'd consumer — we treat stdin as inactive when nothing is listening
     * for input, so the run can quiesce and return instead of hanging.
     */
    isActive: () => {
      if (ended || !(stdin.isRaw || flowing)) return false;
      // A 'data' listener installed by readline.emitKeypressEvents is a
      // byte->keypress translator, not a real reader — it's flagged and must
      // not, on its own, keep the run alive (prompt libs consume 'keypress').
      const dataConsumers = (listeners['data'] ?? []).filter(
        (fn) => !(fn as { __lifoKeypressSource?: boolean }).__lifoKeypressSource,
      ).length;
      return (
        dataConsumers > 0 ||
        (listeners['readable']?.length ?? 0) > 0 ||
        (listeners['keypress']?.length ?? 0) > 0
      );
    },
    /**
     * True while a readline interface is open on this terminal: a prompt is waiting for
     * the user. Prompt libraries (clack, prompts, inquirer) open one per question and
     * close it once answered, so unlike a stray listener this has a clear end.
     */
    /**
     * True while a program reads the terminal in raw mode: a full-screen or keypress-driven app
     * (Ink apps such as Claude Code, editors). It waits on the person as long as they take, like
     * a prompt. Prompt libraries turn raw mode off when they finish, so a listener they leave
     * behind doesn't count.
     */
    isReadingRaw: () => {
      if (!interactive || ended || !stdin.isRaw) return false;
      const dataConsumers = (listeners['data'] ?? []).filter(
        (fn) => !(fn as { __lifoKeypressSource?: boolean }).__lifoKeypressSource,
      ).length;
      return dataConsumers > 0 || readers() > 0;
    },
    isPrompting: () =>
      interactive && !ended && !!input &&
      ((stdin as unknown as Record<symbol, number | undefined>)[OPEN_READLINE_INTERFACES] ?? 0) > 0,
  };
  return stdin;
}

export class ProcessExitError extends Error {
  exitCode: number;
  constructor(code: number) {
    super(`process.exit(${code})`);
    this.name = 'ProcessExitError';
    this.exitCode = code;
  }
}

/**
 * Build a Node-like writable stream for stdout/stderr with the tty.WriteStream
 * cursor API. When isTTY is true, CLIs (ora spinners, Expo's interface, inquirer)
 * call clearLine/cursorTo/moveCursor; we emit the matching ANSI so they render in
 * xterm instead of throwing "clearLine is not a function".
 */
function makeTtyStream(write: (data: string) => void, fd: number, isTTY: boolean, size: () => { columns: number; rows: number } = () => ({ columns: 80, rows: 24 })) {
  const cb = (maybeCb: unknown) => { if (typeof maybeCb === 'function') (maybeCb as () => void)(); };
  return {
    // Strings, Buffers and Uint8Arrays, as Node's (Next.js forwards its server's output as Buffers).
    write: (data: unknown, ...rest: unknown[]) => {
      write(typeof data === 'string' ? data : data instanceof Uint8Array ? Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8') : String(data));
      cb(rest[rest.length - 1]);
      return true;
    },
    isTTY,
    fd,
    // Open for writing, as Node's are. Claude Code checks this every 30 s and exits as an
    // orphan (code 129) when it's false: it was missing, so it read as false.
    writable: true,
    bytesWritten: 0,
    // The terminal's size, from the COLUMNS and LINES the shell sets for each command. Fixed at
    // 80x24, a TUI (Claude Code, Ink apps) laid itself out for that, whatever the real terminal.
    get columns() { return size().columns; },
    get rows() { return size().rows; },
    // -1 → to line start, 1 → to line end, 0/default → entire line
    clearLine: (dir: number, done?: unknown) => { write(dir < 0 ? '\x1b[1K' : dir > 0 ? '\x1b[0K' : '\x1b[2K'); cb(done); return true; },
    clearScreenDown: (done?: unknown) => { write('\x1b[0J'); cb(done); return true; },
    cursorTo: (x: number, y?: number | (() => void), done?: unknown) => {
      if (typeof y === 'number') write(`\x1b[${(y | 0) + 1};${(x | 0) + 1}H`);
      else { write(`\x1b[${(x | 0) + 1}G`); done = y; }
      cb(done); return true;
    },
    moveCursor: (dx: number, dy: number, done?: unknown) => {
      let s = '';
      if (dx > 0) s += `\x1b[${dx}C`; else if (dx < 0) s += `\x1b[${-dx}D`;
      if (dy > 0) s += `\x1b[${dy}B`; else if (dy < 0) s += `\x1b[${-dy}A`;
      if (s) write(s); cb(done); return true;
    },
    // The box's terminal (xterm.js) shows 24-bit color.
    getColorDepth: () => (isTTY ? 24 : 1),
    hasColors: (count?: number) => isTTY && (count === undefined || count <= 2 ** 24),
    getWindowSize: () => [80, 24],
    // No events ever fire ('resize' included), but listeners must still attach and detach:
    // clack calls output.off('resize', ...) when a prompt is answered.
    on() { return this; },
    once() { return this; },
    off() { return this; },
    addListener() { return this; },
    removeListener() { return this; },
    removeAllListeners() { return this; },
    listenerCount: () => 0,
    emit: () => false,
    end: () => {},
  };
}

export interface ProcessOptions {
  argv: string[];
  env: Record<string, string>;
  /** The working directory, or a getter for one that process.chdir() moves. */
  cwd: string | (() => string);
  /** Changes the run's working directory (absent: chdir throws). */
  chdir?: (dir: string) => void;
  stdout: CommandOutputStream;
  stderr: CommandOutputStream;
  /** Interactive terminal stdin (built via createInteractiveStdin) shared across the run. */
  stdin?: ReturnType<typeof createInteractiveStdin>;
  /** True when attached to an interactive terminal → report isTTY (enables Expo's CLI UI, etc.). */
  interactive?: boolean;
  /**
   * Called by process.exit(). Returns true if the run handled the exit
   * asynchronously (the command will end on its own) — in which case exit()
   * returns WITHOUT throwing. Real process.exit() never returns, but in the VM
   * we can only throw, and a throw from an event handler (e.g. Expo's Ctrl+C
   * calls process.exit() inside a try/catch after the server stopped) gets
   * caught and mislabelled. Returning false → exit() throws ProcessExitError as
   * usual (needed to abort a still-running synchronous script).
   */
  onExit?: (code: number) => boolean;
}

export function createProcess(opts: ProcessOptions) {
  const startTime = Date.now();
  const terminalSize = () => ({
    columns: Number(opts.env?.COLUMNS) > 0 ? Number(opts.env.COLUMNS) : 80,
    rows: Number(opts.env?.LINES) > 0 ? Number(opts.env.LINES) : 24,
  });
  const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
  const onceWrapper = (event: string, fn: (...args: unknown[]) => void) => {
    const wrapped = Object.assign((...args: unknown[]) => {
      proc.removeListener(event, wrapped);
      fn(...args);
    }, { listener: fn });
    return wrapped;
  };

  const proc = {
    argv: ['/usr/bin/node', ...opts.argv],
    argv0: 'node',
    // Share the env object by reference — Node has a single process.env across
    // all modules in a process. (The node command copies the shell env once, so
    // this shares within the run without leaking back to the shell.) Copying
    // here would isolate each module, so `process.env.X = ...` set in an entry
    // script wouldn't be visible to required modules.
    env: opts.env,
    cwd: () => (typeof opts.cwd === 'function' ? opts.cwd() : opts.cwd),
    chdir: (dir: string) => {
      if (!opts.chdir) throw new Error('process.chdir() is not supported here');
      opts.chdir(dir);
    },
    exit: (code = 0) => {
      // If the run can end the process asynchronously (long-running server,
      // main script already settled), let it — returning instead of throwing
      // so a caller like Expo's Ctrl+C handler completes its try block cleanly.
      if (opts.onExit?.(code)) return undefined as never;
      throw new ProcessExitError(code);
    },
    // Report a TTY on interactive runs so CLIs that gate their interactive UI on
    // stdout.isTTY (Expo's isInteractive(), chalk colour detection, …) turn it
    // on — matching how the command behaves in a real terminal. That also means
    // libraries like ora will call tty.WriteStream cursor methods, so we provide
    // them (emitting real ANSI so spinners/menus render in xterm).
    stdout: makeTtyStream((d) => opts.stdout.write(d), 1, !!opts.interactive, terminalSize),
    stderr: makeTtyStream((d) => opts.stderr.write(d), 2, !!opts.interactive, terminalSize),
    stdin: opts.stdin ?? {
      isTTY: false,
      isRaw: false,
      fd: 0,
      readable: true,
      setRawMode: () => {},
      on: () => {},
      once: () => {},
      off: () => {},
      removeListener: () => {},
      removeAllListeners: () => {},
      addListener: () => {},
      emit: () => {},
      resume: () => {},
      pause: () => {},
      setEncoding: () => {},
      read: () => null,
      ref: () => {},
      unref: () => {},
    },
    platform: 'linux' as string,
    arch: 'x64' as string,
    version: 'v22.14.0',
    versions: {
      node: '22.14.0',
      lifo: '0.1.0',
    },
    pid: 1,
    ppid: 0,
    title: 'node',
    execPath: '/usr/bin/node',
    // Node's own flags (none here). napi-rs wasm loaders copy them onto their threads.
    execArgv: [] as string[],
    hrtime: Object.assign(
      (prev?: [number, number]): [number, number] => {
        const now = performance.now();
        const sec = Math.floor(now / 1000);
        const nano = Math.floor((now % 1000) * 1e6);
        if (prev) {
          let ds = sec - prev[0];
          let dn = nano - prev[1];
          if (dn < 0) { ds--; dn += 1e9; }
          return [ds, dn];
        }
        return [sec, nano];
      },
      {
        bigint: (): bigint => BigInt(Math.floor(performance.now() * 1e6)),
      },
    ),
    nextTick: (fn: (...args: unknown[]) => void, ...args: unknown[]) => {
      const run = bindToFrame(fn); // in the async context it was scheduled in
      scheduleTick(() => run(...args));
    },
    // Event-loop introspection (Node 17+). expo's CLI calls this on exit to
    // report lingering handles; there is no real libuv loop here, so report none.
    getActiveResourcesInfo: (): string[] => [],
    // Source-map toggles (Node 16+). @expo/require-utils flips these around
    // SSR module evaluation; we don't consume V8 source maps, so no-op.
    setSourceMapsEnabled: (_enabled: boolean) => {},
    sourceMapsEnabled: false,
    memoryUsage: () => {
      const m = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
      return {
        rss: m?.usedJSHeapSize ?? 0,
        heapTotal: m?.totalJSHeapSize ?? 0,
        heapUsed: m?.usedJSHeapSize ?? 0,
        external: 0,
        arrayBuffers: 0,
      };
    },
    uptime: () => (Date.now() - startTime) / 1000,
    release: { name: 'node' },
    config: {},
    emitWarning: (msg: string) => { opts.stderr.write(`Warning: ${msg}\n`); },
    // POSIX identity stubs (needed by many npm packages)
    getuid: () => 1000,
    getgid: () => 1000,
    geteuid: () => 1000,
    getegid: () => 1000,
    umask: (mask?: number) => mask ?? 0o22,
    // process.binding() stub — low-level Node.js internal, used by execa/errname etc.
    binding: (name: string) => {
      if (name === 'uv') {
        return {
          errname: (code: number) => `UV_UNKNOWN_${code}`,
          UV_EOF: -4095,
        };
      }
      if (name === 'natives') return {};
      if (name === 'constants') return { os: {}, fs: {}, crypto: {} };
      return {};
    },
    // EventEmitter-like methods (many packages check for process.on('exit'))
    on: (event: string, fn: (...args: unknown[]) => void) => {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(fn);
      return proc;
    },
    addListener: (event: string, fn: (...args: unknown[]) => void) => {
      return proc.on(event, fn);
    },
    once: (event: string, fn: (...args: unknown[]) => void) => proc.on(event, onceWrapper(event, fn)),
    off: (event: string, fn: (...args: unknown[]) => void) => {
      if (listeners[event]) {
        // A once() listener goes by the function it wraps too, as in Node.
        listeners[event] = listeners[event].filter((f) => f !== fn && (f as { listener?: unknown }).listener !== fn);
      }
      return proc;
    },
    removeListener: (event: string, fn: (...args: unknown[]) => void) => proc.off(event, fn),
    removeAllListeners: (event?: string) => {
      if (event) delete listeners[event];
      else Object.keys(listeners).forEach((k) => delete listeners[k]);
      return proc;
    },
    listeners: (event: string) => listeners[event] ? [...listeners[event]] : [],
    emit: (event: string, ...args: unknown[]) => {
      const fns = listeners[event];
      if (!fns || fns.length === 0) return false;
      for (const fn of [...fns]) fn(...args);
      return true;
    },
    listenerCount: (event: string) => listeners[event]?.length ?? 0,
    setMaxListeners: () => proc,
    getMaxListeners: () => 10,
    prependListener: (event: string, fn: (...args: unknown[]) => void) => {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].unshift(fn);
      return proc;
    },
    prependOnceListener: (event: string, fn: (...args: unknown[]) => void) => proc.prependListener(event, onceWrapper(event, fn)),
    rawListeners: (event: string) => listeners[event] ? [...listeners[event]] : [],
    eventNames: () => Object.keys(listeners),
    // Feature detection flags
    allowedNodeEnvironmentFlags: new Set<string>(),
    features: { inspector: false, debug: false, uv: false, tls_alpn: false, tls_sni: false, tls_ocsp: false, tls: false },
  };

  return proc;
}
