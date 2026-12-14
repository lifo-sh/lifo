import { EventEmitter } from './events.js';
import { upgradeInBox, upgradeViaHost, type UpgradeRequest } from './ws-client.js';
import { Buffer } from './buffer.js';
import type { VirtualRequestHandler, VirtualResponse } from '../kernel/index.js';
import { makeProxyingFetch } from './proxy-fetch.js';
import type { ActivityTracker } from './activity.js';
import { bindToRun } from './host-rejections.js';
import { dispatchRequest, LIFO_HEADER } from '../kernel/network/dispatch.js';

type HeaderValue = string | number | string[];
/** What Node's writeHead/setHeaders take: an object, a flat [name, value, …] list, [name, value] pairs, a Headers or a Map. */
type HeaderInput = Record<string, HeaderValue> | Array<string | string[]> | Headers | Map<string, HeaderValue>;

/** The headers as [name, value] entries; a name given more than once collects its values. */
function headerEntries(input: HeaderInput): Array<[string, string | string[]]> {
  const out = new Map<string, string | string[]>();
  const add = (name: string, value: unknown) => {
    const v = Array.isArray(value) ? value.map(String) : String(value);
    const key = name.toLowerCase();
    const prev = out.get(key);
    if (prev === undefined) out.set(key, v);
    else out.set(key, ([] as string[]).concat(prev, v));
  };
  if (Array.isArray(input)) {
    if (input.length > 0 && Array.isArray(input[0])) for (const pair of input as string[][]) add(pair[0], pair[1]);
    else for (let i = 0; i + 1 < input.length; i += 2) add(String(input[i]), input[i + 1]);
  } else if (typeof Headers !== 'undefined' && input instanceof Headers) {
    const cookies = typeof input.getSetCookie === 'function' ? input.getSetCookie() : [];
    input.forEach((value, name) => { if (name !== 'set-cookie' || cookies.length === 0) add(name, value); });
    if (cookies.length > 0) out.set('set-cookie', cookies);
  } else if (input instanceof Map) {
    for (const [name, value] of input) add(name, value);
  } else {
    for (const [name, value] of Object.entries(input)) if (value !== undefined) add(name, value);
  }
  return [...out];
}

/**
 * @deprecated `_donePromise` now lives on `VirtualResponse` itself, so this
 * alias adds nothing. Kept as a re-export because it was public API; use
 * `VirtualResponse` (and `dispatchRequest`, which handles the promise for you).
 */
export type VirtualResponseWithDone = VirtualResponse;

interface RequestOptions {
  hostname?: string;
  host?: string;
  port?: number | string;
  path?: string;
  method?: string;
  headers?: Record<string, string>;
  timeout?: number;
}

/**
 * A socket stub that is a real EventEmitter. Middleware like `on-finished` /
 * `ee-first` (used by Express's `send`/`express.static`) attaches 'error' /
 * 'close' / 'end' listeners to `req.socket` / `res.socket`; a plain object
 * without `.on` crashes with "ee.on is not a function".
 */
type SocketStub = EventEmitter & {
  remoteAddress?: string;
  remotePort?: number;
  encrypted?: boolean;
  writable?: boolean;
  readable?: boolean;
  destroy: () => void;
  unref?: () => void;
  ref?: () => void;
};

function createSocketStub(props: Partial<SocketStub>): SocketStub {
  return Object.assign(new EventEmitter(), { destroy: () => {}, ...props }) as SocketStub;
}

class IncomingMessage extends EventEmitter {
  statusCode: number;
  statusMessage: string;
  headers: Record<string, string>;
  /** Node's flat [name, value, name, value, ...] view of the headers.
   *  expo-server's convertRequest iterates it (crashes on undefined). */
  rawHeaders: string[];
  method?: string;
  url?: string;
  httpVersion = '1.1';
  httpVersionMajor = 1;
  httpVersionMinor = 1;
  complete = false;
  aborted = false;
  destroyed = false;
  /** As in Node: true until 'end'. on-finished reads `complete && !readable` as consumed. */
  readable = true;
  // Socket stub (an EventEmitter) that Vite/Connect/Express middleware expects.
  socket: SocketStub;
  connection: SocketStub;

  constructor(statusCode: number, statusMessage: string, headers: Record<string, string>) {
    super();
    this.statusCode = statusCode;
    this.statusMessage = statusMessage;
    this.headers = headers;
    this.rawHeaders = Object.entries(headers).flatMap(([k, v]) => [k, v]);
    const socketStub = createSocketStub({
      remoteAddress: '127.0.0.1',
      remotePort: 0,
      encrypted: false,
      unref: () => {},
      ref: () => {},
    });
    this.socket = socketStub;
    this.connection = socketStub;
  }

  private _encoding: string | null = null;

  /** As in Node: 'data' then carries strings in this encoding instead of Buffers. */
  setEncoding(enc?: string): this {
    this._encoding = enc || 'utf8';
    return this;
  }

  /** Hands a response body to 'data' listeners: a Buffer, as in Node, or a string after setEncoding(). */
  _deliver(bytes: Uint8Array): void {
    if (!bytes.length) return;
    const buf = Buffer.from(bytes);
    this.emit('data', this._encoding ? buf.toString(this._encoding as BufferEncoding) : buf);
  }

  // Stream-like methods that middleware may call
  resume(): this {
    // Node starts the flow on resume() even with no 'data' listener (the body is
    // then discarded); a late resume() must still hand the held body over (#181).
    this._startFlow();
    return this;
  }

  pause(): this {
    return this;
  }

  destroy(): this {
    this.aborted = true;
    this.destroyed = true;
    return this;
  }

  /** Socket-idle-timeout stub — fetch-nodeshim calls res.setTimeout(0). */
  setTimeout(_ms: number, _cb?: () => void): this {
    return this;
  }

  /** The body chunks emitted so far, so pipe() can deliver a body that went by before it was called. */
  private _received: (Uint8Array | string)[] = [];

  emit(event: string, ...args: unknown[]): boolean {
    if (event === 'data') this._received.push(args[0] as Uint8Array | string);
    if (event === 'end') { this._endEmitted = true; this.readable = false; }
    return super.emit(event, ...args);
  }

  // --- Body delivery: held until a consumer starts the flow (#181) ---
  //
  // The server hands the whole request body over at once. It used to be emitted
  // in a microtask after 'request' whether or not anyone was listening, so every
  // consumer that started after even a single await — `for await`, `on('data')`,
  // `Readable.toWeb(req)`, `new Request(url, { body: req })` — found an empty
  // body, and a late `on('data')` never saw 'end' either. The body is held here
  // instead and delivered when a consumer starts the flow: attaching a 'data'
  // listener, resume(), pipe(), async iteration or read().

  /** Body chunks the source has handed over but the flow has not started yet. */
  private _pending: (Uint8Array | string)[] = [];
  /** The source has handed over the whole body (via _holdBody, server requests). */
  private _sourceEnded = false;
  /** A consumer has started the flow. */
  private _flowStarted = false;
  /** The held body has been delivered (as 'data' events, or buffered for read()). */
  private _bodyDelivered = false;
  /** Paused mode: a 'readable' listener attached (or read() called) before the flow started. */
  private _pausedMode = false;
  /** Chunks buffered for read() in paused mode. */
  private _readBuf: (Uint8Array | string)[] = [];
  /** 'end' has been emitted. */
  private _endEmitted = false;

  /** The server hands over the request body: hold it until a consumer starts the flow. */
  _holdBody(chunk: Uint8Array | string | null): void {
    if (chunk !== null) this._pending.push(chunk);
    this._sourceEnded = true;
    // As in Node, `complete` means the message has arrived, not that anyone has read it.
    this.complete = true;
    // A consumer that already started the flow has a delivery microtask pending
    // (_startFlow always schedules one), so there is nothing else to do here.
  }

  /** The response is done: as Node does, discard a body nobody started reading, so 'end' fires. */
  _dumpUnread(): void {
    if (!this._flowStarted) this.resume();
  }

  private _startFlow(): void {
    if (this._flowStarted) return;
    this._flowStarted = true;
    queueMicrotask(() => this._deliverBody());
  }

  private _deliverBody(): void {
    // Only a held body (server requests) is delivered here. Client responses go
    // straight out through _deliver() and must not get a second 'end' or complete.
    if (this._bodyDelivered || !this._sourceEnded) return;
    this._bodyDelivered = true;
    const encoding = this._encoding as BufferEncoding | null;
    const chunks = encoding
      ? this._pending.map((c) => (typeof c === 'string' ? c : Buffer.from(c).toString(encoding)))
      : this._pending;
    this._pending = [];
    if (this._pausedMode) {
      // Paused mode ('readable' listener / read()): buffer for read(), as in Node.
      // 'end' follows only once read() has drained the buffer.
      this._readBuf.push(...chunks);
      this.emit('readable');
      return;
    }
    for (const chunk of chunks) this.emit('data', chunk);
    this._emitEnd();
  }

  private _emitEnd(): void {
    if (this._endEmitted) return;
    this.emit('end');
  }

  /**
   * Node's Readable#read() in paused mode: the next buffered chunk, or null when
   * none is available yet. Once the source has ended and the buffer is drained,
   * 'end' follows — as in Node, after read() returns null.
   */
  read(): (Uint8Array | string) | null {
    if (!this._flowStarted) {
      // read() implies paused mode: hold the body for reading instead of emitting 'data'.
      this._pausedMode = true;
      this._startFlow();
    }
    const chunk = this._readBuf.shift() ?? null;
    // As in Node, 'end' follows the read that drains the buffer, not only a read returning null.
    if (this._readBuf.length === 0 && this._bodyDelivered) queueMicrotask(() => this._emitEnd());
    return chunk;
  }

  override on(event: string, listener: (...args: unknown[]) => void): this {
    // A 'readable' listener puts the message in paused mode (as in Node) — but only
    // before the flow starts; a stream already flowing stays flowing. Attaching a
    // 'data' listener starts the flow, so a late subscription still gets the body.
    if (event === 'readable' && !this._flowStarted) {
      this._pausedMode = true;
      this._startFlow();
    }
    const r = super.on(event, listener);
    if (event === 'data') this._startFlow();
    return r;
  }

  override prependListener(event: string, listener: (...args: unknown[]) => void): this {
    if (event === 'readable' && !this._flowStarted) {
      this._pausedMode = true;
      this._startFlow();
    }
    const r = super.prependListener(event, listener);
    if (event === 'data') this._startFlow();
    return r;
  }

  /**
   * Readable#pipe: write the body into `dest` and end it (unless `{ end: false }`). Proxies
   * stream the request into the upstream request with it (http-proxy, in Vite's `server.proxy`:
   * `req.pipe(proxyReq)`). Piping late is safe either way: the body is held until the flow
   * starts (#181), and anything already emitted — another consumer drained it first — is
   * replayed from `_received`.
   */
  pipe<T extends { write(chunk: Uint8Array | string): unknown; end(): unknown; emit?(event: string, ...args: unknown[]): unknown }>(dest: T, opts: { end?: boolean } = {}): T {
    for (const chunk of this._received) dest.write(chunk);
    const end = opts.end !== false;
    if (this._endEmitted) {
      if (end) dest.end();
    } else {
      this.on('data', (chunk: unknown) => dest.write(chunk as Uint8Array | string));
      if (end) this.on('end', () => dest.end());
    }
    dest.emit?.('pipe', this);
    return dest;
  }

  // Node's IncomingMessage is a Readable, so it's async-iterable — servers read
  // the request body with `for await (const chunk of req)` or pass `req` as a
  // fetch/undici Request body. Bridge our EventEmitter 'data'/'end' events to an
  // async iterator: attaching 'data' starts the flow, so iterating at any point —
  // however late after the handler started (#181) — still gets the whole body.
  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array | string> {
    const queue: (Uint8Array | string)[] = [];
    let ended = false;
    let notify: (() => void) | null = null;
    const wake = () => { if (notify) { const n = notify; notify = null; n(); } };
    this.on('data', (c: unknown) => { queue.push(c as Uint8Array | string); wake(); });
    this.on('end', () => { ended = true; wake(); });
    this.on('error', () => { ended = true; wake(); });
    while (true) {
      while (queue.length) yield queue.shift() as Uint8Array | string;
      if (ended || this._endEmitted) return;
      await new Promise<void>((resolve) => { notify = resolve; });
    }
  }
}

class ClientRequest extends EventEmitter {
  private options: RequestOptions;
  private body = '';
  private aborted = false;
  private portRegistry?: Map<number, VirtualRequestHandler>;
  private protocol: 'http:' | 'https:';
  private fetchImpl?: typeof fetch;
  private activity?: ActivityTracker;

  constructor(options: RequestOptions, cb?: (res: IncomingMessage) => void, portRegistry?: Map<number, VirtualRequestHandler>, protocol: 'http:' | 'https:' = 'http:', fetchImpl?: typeof fetch, activity?: ActivityTracker) {
    super();
    this.activity = activity;
    this.options = options;
    this.portRegistry = portRegistry;
    this.protocol = protocol;
    this.fetchImpl = fetchImpl;
    if (cb) this.on('response', cb as (...args: unknown[]) => void);
  }

  write(data: string | Uint8Array): boolean {
    this._chunks.push(data);
    return true;
  }

  private _sent = false;

  /**
   * Send the request, as in Node: the body is everything written by now. Sending earlier (when
   * http.request() returned) dropped bodies that arrive later, like a proxy's
   * `req.pipe(proxyReq)` (Vite's server.proxy): the upstream got an empty POST.
   */
  end(data?: string | Uint8Array): void {
    if (data != null) this._chunks.push(data);
    if (this._sent) return;
    this._sent = true;
    this.emit('finish');
    // In flight until the response has been handed over, so the node run that made the
    // request doesn't end before the program reads it (activity.ts).
    const done = this.activity?.begin();
    queueMicrotask(() => {
      this.execute().finally(() => done?.());
    });
  }

  private _chunks: Array<string | Uint8Array> = [];

  /** Assemble the request body binary-safely (fetch-nodeshim pipes
   *  Uint8Array chunks; string-concatenating them would corrupt binaries). */
  private buildBody(): string | Uint8Array | undefined {
    if (this._chunks.length === 0) return this.body || undefined;
    if (this._chunks.every((c) => typeof c === 'string')) {
      return this.body + (this._chunks as string[]).join('');
    }
    const enc = new TextEncoder();
    const parts: Uint8Array[] = [];
    if (this.body) parts.push(enc.encode(this.body));
    for (const c of this._chunks) parts.push(typeof c === 'string' ? enc.encode(c) : c);
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  // Node request-header API. fetch-nodeshim (minifetch) sets its headers via
  // req.setHeader/hasHeader AFTER https.request() returns — without these it
  // threw "e.setHeader is not a function" and every @expo/cli API call died.
  setHeader(name: string, value: string | string[] | number): this {
    if (!this.options.headers) this.options.headers = {};
    (this.options.headers as Record<string, string>)[name] = Array.isArray(value) ? value.join(', ') : String(value);
    return this;
  }

  getHeader(name: string): string | undefined {
    const h = (this.options.headers ?? {}) as Record<string, string>;
    const k = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
    return k !== undefined ? h[k] : undefined;
  }

  hasHeader(name: string): boolean {
    return this.getHeader(name) !== undefined;
  }

  removeHeader(name: string): void {
    const h = this.options.headers as Record<string, string> | undefined;
    if (!h) return;
    for (const k of Object.keys(h)) {
      if (k.toLowerCase() === name.toLowerCase()) delete h[k];
    }
  }

  flushHeaders(): void {}

  abort(): void {
    this.aborted = true;
  }

  /** Node req.destroy(err) — abort the in-flight request. fetch-nodeshim's
   *  error/abort path calls it unconditionally. */
  destroyed = false;
  destroy(_err?: unknown): this {
    this.aborted = true;
    this.destroyed = true;
    return this;
  }

  private async execute(): Promise<void> {
    if (this.aborted) return;

    const host = this.options.hostname || this.options.host || 'localhost';
    const port = this.options.port ? Number(this.options.port) : undefined;
    const path = this.options.path || '/';

    // A WebSocket client (ws, playwright-core, puppeteer): see ws-client.ts.
    const lower: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.options.headers || {})) {
      if (v != null) lower[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
    }
    if ((lower.upgrade || '').toLowerCase() === 'websocket') {
      const wsProto = this.protocol === 'https:' ? 'wss' : 'ws';
      const up: UpgradeRequest = {
        url: `${wsProto}://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}${port && port !== (wsProto === 'wss' ? 443 : 80) ? `:${port}` : ''}${path}`,
        host,
        port,
        path,
        headers: lower,
        emit: (event, ...args) => this.emit(event, ...args),
        makeResponse: (status, text, headers) => new IncomingMessage(status, text, headers),
        // An open WebSocket keeps the node run that opened it going, like a TCP socket.
        hold: () => this.activity?.begin() ?? (() => {}),
      };
      if (host === 'localhost' || host === '127.0.0.1') {
        // localhost is this box: its own server, or nothing (never the host machine's loopback).
        const handler = this.portRegistry && port ? getUpgradeHandlers(this.portRegistry).get(port) : undefined;
        if (!handler || !upgradeInBox(up, handler)) {
          setTimeout(() => this.emit('error', Object.assign(new Error(`connect ECONNREFUSED ${host}:${port ?? 80}`), { code: 'ECONNREFUSED' })), 0);
        }
        return;
      }
      upgradeViaHost(up);
      return;
    }

    // Check if target is a virtual server
    if (this.portRegistry && port && (host === 'localhost' || host === '127.0.0.1')) {
      if (this.portRegistry.has(port)) {
        // dispatchRequest waits for an async server (Express, tinbase) to finish
        // writing; calling the handler directly answered those with an empty 200.
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(this.options.headers || {})) {
          if (v != null) headers[k] = Array.isArray(v) ? v.join(', ') : String(v);
        }
        const res = await dispatchRequest(this.portRegistry, port, {
          method: this.options.method || 'GET',
          url: path,
          headers,
          body: this.buildBody(),
        });
        if (this.aborted) return;
        if (res.headers[LIFO_HEADER] === 'handler-error') {
          this.emit('error', new Error(res.body));
          return;
        }

        const msg = new IncomingMessage(res.statusCode, 'OK', res.headers);
        this.emit('response', msg);

        // The bytes, not the text view: a binary or gzip body doesn't survive a UTF-8 round trip.
        queueMicrotask(() => {
          msg._deliver(res.bodyBytes);
          msg.emit('end');
        });
        return;
      }
    }

    // Fall through to real fetch
    const proto = this.protocol.replace(':', ''); // 'http:' -> 'http' or 'https:' -> 'https'
    const portStr = this.options.port ? `:${this.options.port}` : '';
    const url = `${proto}://${host}${portStr}${path}`;

    try {
      // Use the CORS-proxying fetch when provided (routes api.expo.dev etc.
      // through the relay in the browser); otherwise the plain global fetch.
      const doFetch = this.fetchImpl ?? fetch;
      const method = this.options.method || 'GET';
      const outBody = this.buildBody();
      const resp = await doFetch(url, {
        method,
        headers: this.options.headers,
        body: method !== 'GET' && method !== 'HEAD' && outBody ? (outBody as BodyInit) : undefined,
      });

      const headers: Record<string, string> = {};
      resp.headers.forEach((v, k) => { headers[k] = v; });
      // Browser fetch already decompressed the body but keeps the original
      // content-encoding/length headers — consumers (fetch-nodeshim) would
      // try to gunzip AGAIN through zlib streams. Drop them.
      delete headers['content-encoding'];
      delete headers['content-length'];

      const msg = new IncomingMessage(resp.status, resp.statusText, headers);
      this.emit('response', msg);

      // Deliver bytes (Buffer), not text — binary downloads (tarballs, wasm)
      // are corrupted by a UTF-8 round-trip.
      msg._deliver(new Uint8Array(await resp.arrayBuffer()));
      msg.emit('end');
    } catch (e) {
      // Defer on a MACROTASK (like Node's async error delivery). Emitting
      // synchronously let callers that retry-on-error chain the next attempt
      // in the same microtask turn — a failing endpoint then spun the
      // browser's main thread forever (frozen tab on `expo start`).
      setTimeout(() => this.emit('error', e), 0);
    }
  }

  setTimeout(_ms: number, cb?: () => void): this {
    if (cb) this.on('timeout', cb);
    return this;
  }
}

// --- ServerResponse class ---

class ServerResponse extends EventEmitter {
  statusCode = 200;
  statusMessage = 'OK';
  headersSent = false;
  /** Node's sent head (a string once writeHead has run), null before. */
  _header: string | null = null;
  finished = false;
  destroyed = false;
  writableEnded = false;
  writableFinished = false;
  private _headers: Record<string, string | string[]> = {};
  // Accumulate raw byte chunks so binary responses (wasm, images, fonts) are
  // preserved. A string _body would corrupt them via UTF-8 round-tripping.
  private _chunks: Uint8Array[] = [];
  private _vRes: { statusCode: number; headers: Record<string, string>; body: string; bodyBytes?: Uint8Array };
  // Socket stub (an EventEmitter) that middleware may reference / attach to
  // (e.g. on-finished in express.static).
  socket: SocketStub | null;
  // Promise that resolves when end() is called (for async middleware)
  _donePromise: Promise<void>;
  private _doneResolve!: () => void;

  constructor(vRes: { statusCode: number; headers: Record<string, string>; body: string }) {
    super();
    this._vRes = vRes;
    this._donePromise = new Promise<void>((resolve) => {
      this._doneResolve = resolve;
    });
    // Socket stub that resolves _donePromise on destroy (error abort path)
    const sock = createSocketStub({
      writable: true,
      readable: true,
      remoteAddress: '127.0.0.1',
      destroy: () => {
        sock.writable = false;
        if (!this.finished) {
          this._vRes.statusCode = this.statusCode || 500;
          this._vRes.headers = {};
          this._vRes.body = '';
          this._vRes.bodyBytes = new Uint8Array(0);
          this.finished = true;
          this._doneResolve();
        }
      },
    });
    this.socket = sock;
  }

  writeHead(statusCode: number, reasonOrHeaders?: string | HeaderInput, headers?: HeaderInput): this {
    this.statusCode = statusCode;
    let h: HeaderInput | undefined;
    if (typeof reasonOrHeaders === 'string') {
      this.statusMessage = reasonOrHeaders;
      h = headers;
    } else {
      h = reasonOrHeaders;
    }
    if (h) {
      for (const [k, v] of headerEntries(h)) this._headers[k.toLowerCase()] = v;
    }
    this.headersSent = true;
    // Node's record of the sent head; middleware (compression, finalhandler) checks it.
    this._header = `HTTP/1.1 ${this.statusCode} ${this.statusMessage || ''}\r\n`;
    return this;
  }

  /** Node 18.15+: several headers at once, from a Headers or a Map (srvx sends Start's this way). */
  setHeaders(headers: HeaderInput): this {
    for (const [k, v] of headerEntries(headers)) this._headers[k.toLowerCase()] = v;
    return this;
  }

  setHeader(name: string, value: string | string[]): this {
    this._headers[name.toLowerCase()] = value;
    return this;
  }

  getHeader(name: string): string | string[] | undefined {
    return this._headers[name.toLowerCase()];
  }

  getHeaders(): Record<string, string | string[]> {
    return { ...this._headers };
  }

  getHeaderNames(): string[] {
    return Object.keys(this._headers);
  }

  hasHeader(name: string): boolean {
    return name.toLowerCase() in this._headers;
  }

  removeHeader(name: string): void {
    delete this._headers[name.toLowerCase()];
  }

  appendHeader(name: string, value: string | string[]): this {
    const key = name.toLowerCase();
    const existing = this._headers[key];
    if (existing === undefined) {
      this._headers[key] = value;
    } else if (Array.isArray(existing)) {
      this._headers[key] = existing.concat(value);
    } else {
      this._headers[key] = Array.isArray(value) ? [existing, ...value] : [existing, value];
    }
    return this;
  }

  /**
   * Sends the head now, through writeHead as in Node, so code hooked on writeHead (the
   * `compression` middleware adds Content-Encoding and Vary there) runs while headers can still
   * be set. Next.js flushes before its first chunk and ignores setHeader once headersSent is true.
   */
  flushHeaders(): void {
    if (!this.headersSent) this._implicitHeader();
    this.headersSent = true;
  }

  /** Node's write(chunk[, encoding][, callback]): the callback runs once the chunk is taken. */
  write(data: string | Uint8Array, encodingOrCb?: string | ((err?: Error | null) => void), cb?: (err?: Error | null) => void): boolean {
    const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
    const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    if (!this.headersSent) this._implicitHeader();
    this._chunks.push(typeof data === 'string' ? (encoding && encoding !== 'utf8' && encoding !== 'utf-8' ? Buffer.from(data, encoding as BufferEncoding) : this._enc.encode(data)) : data);
    if (done) queueMicrotask(() => done(null));
    return true;
  }

  /** Node-internal: send the head with the current status (middleware such as `compression` calls it). */
  _implicitHeader(): void {
    this.writeHead(this.statusCode);
  }

  private _enc = new TextEncoder();

  end(data?: string | Uint8Array | (() => void), _encoding?: string, cb?: () => void): void {
    if (typeof data === 'function') {
      cb = data;
      data = undefined;
    }
    if (typeof data === 'string') {
      this._chunks.push(this._enc.encode(data));
    } else if (data instanceof Uint8Array) {
      this._chunks.push(data);
    }
    this.finished = true;
    this.writableEnded = true;
    this.writableFinished = true;
    // Flatten header arrays to comma-separated strings for the virtual response
    const flatHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(this._headers)) {
      flatHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
    }
    // Concatenate the byte chunks — binary-safe.
    let total = 0;
    for (const c of this._chunks) total += c.length;
    const bytes = new Uint8Array(total);
    let off = 0;
    for (const c of this._chunks) { bytes.set(c, off); off += c.length; }

    // Flush to virtual response: bodyBytes is canonical (binary-safe);
    // body is a best-effort text view for legacy string consumers.
    this._vRes.statusCode = this.statusCode;
    this._vRes.headers = flatHeaders;
    this._vRes.bodyBytes = bytes;
    this._vRes.body = new TextDecoder().decode(bytes);
    this.headersSent = true;
    this.emit('finish');
    this._doneResolve();
    if (cb) cb();
  }

  // Cork/uncork stubs (used by some frameworks)
  cork(): void {}
  uncork(): void {}
}

// --- Server class ---

// Symbol used to track active server promises on the http module instance
export const ACTIVE_SERVERS = Symbol.for('lifo.http.activeServers');

/**
 * Upgrade handlers, keyed by port, attached to the shared portRegistry map.
 * Consumers (the tunnel) invoke these with (req, socket, head) to deliver a
 * WebSocket upgrade into the virtual server — the Server re-emits 'upgrade',
 * which libraries like ws (bundled in Vite for HMR) listen on and then speak
 * the real WebSocket frame protocol over the provided socket object.
 */
export const UPGRADE_HANDLERS = Symbol.for('lifo.http.upgradeHandlers');

export type UpgradeHandler = (
  req: { method: string; url: string; headers: Record<string, string> },
  socket: unknown,
  head: Uint8Array,
) => boolean;

export function getUpgradeHandlers(portRegistry: Map<number, VirtualRequestHandler>): Map<number, UpgradeHandler> {
  const holder = portRegistry as unknown as Record<symbol, Map<number, UpgradeHandler>>;
  if (!holder[UPGRADE_HANDLERS]) holder[UPGRADE_HANDLERS] = new Map();
  return holder[UPGRADE_HANDLERS];
}

class Server extends EventEmitter {
  private portRegistry: Map<number, VirtualRequestHandler>;
  private _port: number | null = null;
  private _closeResolve: (() => void) | null = null;
  private _promise: Promise<void> | null = null;
  private _activeServers: Server[];

  constructor(
    portRegistry: Map<number, VirtualRequestHandler>,
    activeServers: Server[],
    requestHandler?: (req: unknown, res: unknown) => void,
  ) {
    super();
    this.portRegistry = portRegistry;
    this._activeServers = activeServers;
    if (requestHandler) {
      this.on('request', requestHandler as (...args: unknown[]) => void);
    }
  }

  listen(port: number, ...rest: unknown[]): this {
    let callback: (() => void) | undefined;
    for (const arg of rest) {
      if (typeof arg === 'function') {
        callback = arg as () => void;
        break;
      }
    }

    this._port = port;

    // Create a promise that resolves when server.close() is called
    this._promise = new Promise<void>((resolve) => {
      this._closeResolve = resolve;
    });

    // Register the handler in portRegistry
    const handler: VirtualRequestHandler = (vReq, vRes) => {
      // Browser requests reach us via fetch/service-worker, which strips the
      // forbidden `Host` header. Servers rely on it (Metro builds its bundle URL
      // from `req.headers.host`, and a missing host yields a malformed URL), so
      // default it to this server's own authority.
      const headers = { ...vReq.headers };
      if (!headers.host && !headers.Host) headers.host = `localhost:${port}`;
      const req = new IncomingMessage(0, '', headers);
      req.method = vReq.method;
      req.url = vReq.url;

      const res = new ServerResponse(vRes);
      // Attach the done promise to vRes so consumers (tunnel, curl) can await async middleware
      (vRes as VirtualResponseWithDone)._donePromise = res._donePromise;
      res.on('finish', () => req._dumpUnread());
      this.emit('request', req, res);

      // Hand the body over, HELD until a consumer starts the flow (#181): emitting
      // it in a microtask here lost it to every reader that started after an await.
      // Emit a Buffer, not a string: body parsers (raw-body → body-parser →
      // express.json) run the chunk through iconv-lite, which requires a
      // Buffer/ArrayBufferView, and size checks compare byte length.
      req._holdBody(
        vReq.body != null && vReq.body !== ''
          ? (typeof vReq.body === 'string' ? Buffer.from(vReq.body) : vReq.body)
          : null,
      );
    };
    // A request runs on behalf of this server's program, whoever sent it (host-rejections.ts).
    this.portRegistry.set(port, bindToRun(handler));

    // WebSocket upgrade delivery (e.g. Vite's HMR server attaches an
    // 'upgrade' listener and runs the ws frame protocol over the socket).
    const upgrade: UpgradeHandler = (req, socket, head) => {
      if (this.listenerCount('upgrade') === 0) return false;
      const msg = new IncomingMessage(0, '', req.headers);
      msg.method = req.method;
      msg.url = req.url;
      // As in Node, the request's socket is the upgraded one (Next.js hands req.socket, not the
      // socket argument, to its WebSocket server for the HMR connection).
      Object.assign(msg, { socket, connection: socket });
      this.emit('upgrade', msg, socket, head);
      return true;
    };
    getUpgradeHandlers(this.portRegistry).set(port, bindToRun(upgrade));

    // Track this server
    this._activeServers.push(this);

    // Emit 'listening' event asynchronously (like Node does) and call callback
    queueMicrotask(() => {
      this.emit('listening');
      if (callback) callback();
    });

    return this;
  }

  close(callback?: () => void): this {
    if (this._port !== null) {
      this.portRegistry.delete(this._port);
      getUpgradeHandlers(this.portRegistry).delete(this._port);
    }

    // Remove from active servers list
    const idx = this._activeServers.indexOf(this);
    if (idx !== -1) this._activeServers.splice(idx, 1);

    if (this._closeResolve) {
      this._closeResolve();
      this._closeResolve = null;
    }

    this.emit('close');

    // Invoke the callback SYNCHRONOUSLY (before returning). Expo's wrapper does
    // `originalClose(callback); <tear down ws endpoints>` — the teardown throws
    // in the VM, so if our callback were deferred (queueMicrotask) the throw
    // would reject Expo's close promise ("Failed to stop server") before the
    // callback resolved it. Resolving first means the later throw is swallowed
    // (promise already settled).
    if (callback) {
      try { callback(); } catch { /* caller's callback threw; not our concern */ }
    }

    return this;
  }

  // Node 18.2+ graceful-shutdown helpers. There are no real sockets in the VM,
  // so these are no-ops (metro calls closeAllConnections when stopping its server).
  closeAllConnections(): void { /* no-op */ }
  closeIdleConnections(): void { /* no-op */ }

  address(): { port: number; address: string; family: string } | null {
    if (this._port === null) return null;
    return { port: this._port, address: '127.0.0.1', family: 'IPv4' };
  }

  getPromise(): Promise<void> | null {
    return this._promise;
  }
}

// --- Factory function ---

// --- Agent class ---
/**
 * Minimal http(s).Agent. Real Node's Agent manages a socket pool; the VM has
 * no real sockets, but many packages SUBCLASS it and call super(options) at
 * module-load time — e.g. agent-base → https-proxy-agent → metro-cache's
 * HttpStore (pulled in by Expo SDK 54's Metro). So it must be a constructable
 * EventEmitter with the usual fields + no-op methods, even though it never
 * actually connects.
 */
class Agent extends EventEmitter {
  options: Record<string, unknown>;
  maxSockets = Infinity;
  maxFreeSockets = 256;
  maxTotalSockets = Infinity;
  sockets: Record<string, unknown[]> = {};
  freeSockets: Record<string, unknown[]> = {};
  requests: Record<string, unknown[]> = {};
  protocol = 'http:';
  constructor(options: Record<string, unknown> = {}) {
    super();
    this.options = options || {};
  }
  addRequest(): void {}
  createConnection(): never {
    throw new Error('http.Agent.createConnection() is not supported in Lifo');
  }
  getName(): string { return 'lifo:agent'; }
  destroy(): void {}
}

export function createHttp(
  portRegistry?: Map<number, VirtualRequestHandler>,
  protocol: 'http:' | 'https:' = 'http:',
  env?: Record<string, string>,
  activity?: ActivityTracker,
) {
  // Track active servers created by this http module instance
  const activeServers: Server[] = [];

  // Outbound requests to known non-CORS hosts (api.expo.dev etc.) must route
  // through the CORS proxy in the browser — @expo/cli reaches the network via
  // require('https').request (fetch-nodeshim), not the injected global fetch,
  // so this module needs the same proxying the node command's fetch gets.
  // Without it `expo start` froze the tab: the native-modules request to
  // api.expo.dev died on CORS and the CLI's retry path spun the main thread.
  const realFetch = (globalThis as { fetch?: typeof fetch }).fetch;
  const proxiedFetch = env && typeof realFetch === 'function'
    ? makeProxyingFetch(realFetch.bind(globalThis), env)
    : undefined;

  function httpRequest(
    urlOrOptions: string | RequestOptions,
    optionsOrCb?: RequestOptions | ((res: IncomingMessage) => void),
    cb?: (res: IncomingMessage) => void,
  ): ClientRequest {
    let options: RequestOptions;
    let callback: ((res: IncomingMessage) => void) | undefined;

    if (typeof urlOrOptions === 'string') {
      const u = new URL(urlOrOptions);
      options = {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: 'GET',
      };
      if (typeof optionsOrCb === 'function') {
        callback = optionsOrCb;
      } else {
        options = { ...options, ...optionsOrCb };
        callback = cb;
      }
    } else {
      options = urlOrOptions;
      callback = optionsOrCb as ((res: IncomingMessage) => void) | undefined;
    }

    return new ClientRequest(options, callback, portRegistry, protocol, proxiedFetch, activity);
  }

  function httpGet(
    urlOrOptions: string | RequestOptions,
    optionsOrCb?: RequestOptions | ((res: IncomingMessage) => void),
    cb?: (res: IncomingMessage) => void,
  ): ClientRequest {
    const req = httpRequest(urlOrOptions, optionsOrCb, cb);
    req.end();
    return req;
  }

  // Node's createServer([options][, requestListener]): the options come first when given
  // (Next.js 16.5 passes { maxHeaderSize }). They are server tuning a box has no use for, so
  // only the listener is kept; registering the options object as one broke every request
  // ("fn.apply is not a function").
  type RequestListener = (req: unknown, res: unknown) => void;
  function httpCreateServer(optionsOrListener?: object | RequestListener, maybeListener?: RequestListener): Server {
    if (!portRegistry) {
      throw new Error('http.createServer() is not supported in Lifo');
    }
    const requestHandler = typeof optionsOrListener === 'function'
      ? (optionsOrListener as RequestListener)
      : typeof maybeListener === 'function' ? maybeListener : undefined;
    return new Server(portRegistry, activeServers, requestHandler);
  }

  const agent = new Agent();
  agent.protocol = protocol;

  const mod = {
    request: httpRequest,
    get: httpGet,
    createServer: httpCreateServer,
    IncomingMessage,
    ClientRequest,
    Server,
    ServerResponse,
    Agent,
    globalAgent: agent,
    STATUS_CODES,
    METHODS,
    [ACTIVE_SERVERS]: activeServers,
  };

  return mod;
}

/** Standard reason phrases — required by ws's handshake abort path, among others. */
export const STATUS_CODES: Record<number, string> = {
  100: 'Continue', 101: 'Switching Protocols', 102: 'Processing', 103: 'Early Hints',
  200: 'OK', 201: 'Created', 202: 'Accepted', 203: 'Non-Authoritative Information',
  204: 'No Content', 205: 'Reset Content', 206: 'Partial Content',
  300: 'Multiple Choices', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other',
  304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect',
  400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden',
  404: 'Not Found', 405: 'Method Not Allowed', 406: 'Not Acceptable',
  407: 'Proxy Authentication Required', 408: 'Request Timeout', 409: 'Conflict',
  410: 'Gone', 411: 'Length Required', 412: 'Precondition Failed', 413: 'Payload Too Large',
  414: 'URI Too Long', 415: 'Unsupported Media Type', 416: 'Range Not Satisfiable',
  417: 'Expectation Failed', 426: 'Upgrade Required', 428: 'Precondition Required',
  429: 'Too Many Requests', 431: 'Request Header Fields Too Large',
  500: 'Internal Server Error', 501: 'Not Implemented', 502: 'Bad Gateway',
  503: 'Service Unavailable', 504: 'Gateway Timeout', 505: 'HTTP Version Not Supported',
};

export const METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'];

// --- Legacy static exports (for backward compatibility) ---

export function request(urlOrOptions: string | RequestOptions, optionsOrCb?: RequestOptions | ((res: IncomingMessage) => void), cb?: (res: IncomingMessage) => void): ClientRequest {
  return createHttp().request(urlOrOptions, optionsOrCb, cb);
}

export function get(urlOrOptions: string | RequestOptions, optionsOrCb?: RequestOptions | ((res: IncomingMessage) => void), cb?: (res: IncomingMessage) => void): ClientRequest {
  return createHttp().get(urlOrOptions, optionsOrCb, cb);
}

export function createServer(): never {
  throw new Error('http.createServer() is not supported in Lifo');
}

export default { request, get, createServer, IncomingMessage, ClientRequest, Agent };
