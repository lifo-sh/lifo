import * as fflate from 'fflate';
import { Buffer } from './buffer.js';
import { Transform } from './stream.js';
import { EventEmitter } from './events.js';

type ZlibCallback = (err: Error | null, result?: Buffer) => void;

async function processStream(
  data: Uint8Array,
  format: CompressionFormat,
  type: 'compress' | 'decompress',
): Promise<Buffer> {
  const stream =
    type === 'compress'
      ? new CompressionStream(format)
      : new DecompressionStream(format);

  const writer = stream.writable.getWriter();
  writer.write(data as unknown as ArrayBuffer);
  writer.close();

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }

  let totalLength = 0;
  for (const c of chunks) totalLength += c.length;
  const result = Buffer.alloc(totalLength);
  let offset = 0;
  for (const c of chunks) {
    result.set(c, offset);
    offset += c.length;
  }
  return result;
}

function wrapAsync(format: CompressionFormat, type: 'compress' | 'decompress') {
  return function (data: Uint8Array | string, optionsOrCb: unknown, cb?: ZlibCallback): void {
    const callback = typeof optionsOrCb === 'function' ? (optionsOrCb as ZlibCallback) : cb!;
    const input = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    const raw = input instanceof Buffer ? new Uint8Array(input) : input;
    processStream(raw, format, type)
      .then((result) => callback(null, result))
      .catch((err) => callback(err instanceof Error ? err : new Error(String(err))));
  };
}

export const gzip = wrapAsync('gzip', 'compress');
export const gunzip = wrapAsync('gzip', 'decompress');
export const deflate = wrapAsync('deflate', 'compress');
export const inflate = wrapAsync('deflate', 'decompress');
export const deflateRaw = wrapAsync('deflate-raw', 'compress');
export const inflateRaw = wrapAsync('deflate-raw', 'decompress');
export const unzip = wrapAsync('gzip', 'decompress');

// ─── Synchronous zlib ───
// Node's zlib also works synchronously: gunzipSync() and friends, and the zlib classes'
// _processChunk(), which node-tar's minizlib drives for every chunk it extracts (npm, Next.js's
// first-run download of its wasm SWC, and anything else built on tar). Browsers only compress
// asynchronously (CompressionStream), so these run on fflate, a small pure-JS deflate.

type EngineKind = 'Inflate' | 'InflateRaw' | 'Gunzip' | 'Unzip' | 'Deflate' | 'DeflateRaw' | 'Gzip';
interface ZlibOptions { level?: number; flush?: number; finishFlush?: number; chunkSize?: number; [key: string]: unknown }
interface Engine { push(chunk: Uint8Array, final: boolean): void; flush?(sync?: boolean): void }

const Z_NO_FLUSH = 0, Z_SYNC_FLUSH = 2, Z_FULL_FLUSH = 3, Z_FINISH = 4;

/** Unzip reads a gzip or a zlib stream, whichever the header says. */
function autoInflate(ondata: (d: Uint8Array) => void): Engine {
  let head = new Uint8Array(0);
  let engine: Engine | null = null;
  return {
    push(chunk, final) {
      if (!engine) {
        const merged = new Uint8Array(head.length + chunk.length);
        merged.set(head);
        merged.set(chunk, head.length);
        if (merged.length < 2 && !final) { head = merged; return; }
        engine = merged[0] === 0x1f && merged[1] === 0x8b ? new fflate.Gunzip(ondata) : new fflate.Unzlib(ondata);
        engine.push(merged, final);
        return;
      }
      engine.push(chunk, final);
    },
  };
}

function createEngine(kind: EngineKind, opts: ZlibOptions, ondata: (d: Uint8Array) => void): Engine {
  const level = typeof opts.level === 'number' && opts.level >= 0 ? opts.level : 6;
  const deflateOpts = { level: level as fflate.DeflateOptions['level'] };
  switch (kind) {
    case 'Inflate': return new fflate.Unzlib(ondata);
    case 'InflateRaw': return new fflate.Inflate(ondata);
    case 'Gunzip': return new fflate.Gunzip(ondata);
    case 'Unzip': return autoInflate(ondata);
    case 'Deflate': return new fflate.Zlib(deflateOpts, ondata);
    case 'DeflateRaw': return new fflate.Deflate(deflateOpts, ondata);
    case 'Gzip': return new fflate.Gzip(deflateOpts, ondata);
  }
}

/** fflate's errors as Node reports them (code and errno, as zlib's native binding sets them). */
function zlibError(e: unknown): Error {
  const code = (e as { code?: number })?.code;
  const message = e instanceof Error ? e.message : String(e);
  const [msg, zcode, errno] = code === 0
    ? ['unexpected end of file', 'Z_BUF_ERROR', -5]
    : code === 6 ? ['incorrect header check', 'Z_DATA_ERROR', -3] : [message, 'Z_DATA_ERROR', -3];
  return Object.assign(new Error(msg), { code: zcode, errno });
}

function toBytes(data: unknown): Uint8Array {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError('The "buffer" argument must be of type string or an instance of Buffer, TypedArray, DataView, or ArrayBuffer');
}

// One Buffer from the pieces, without Buffer.concat: minizlib swaps that out while it calls
// _processChunk, as Node's own implementation would otherwise concat for it.
function joinChunks(chunks: Uint8Array[]): Buffer {
  let length = 0;
  for (const c of chunks) length += c.length;
  const out = Buffer.alloc(length);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return out;
}

function runSync(kind: EngineKind, data: unknown, opts: ZlibOptions = {}): Buffer {
  const chunks: Uint8Array[] = [];
  try {
    createEngine(kind, opts, (d) => chunks.push(d)).push(toBytes(data), true);
  } catch (e) {
    throw zlibError(e);
  }
  return joinChunks(chunks);
}

export const gzipSync = (data: unknown, opts?: ZlibOptions) => runSync('Gzip', data, opts);
export const gunzipSync = (data: unknown, opts?: ZlibOptions) => runSync('Gunzip', data, opts);
export const deflateSync = (data: unknown, opts?: ZlibOptions) => runSync('Deflate', data, opts);
export const inflateSync = (data: unknown, opts?: ZlibOptions) => runSync('Inflate', data, opts);
export const deflateRawSync = (data: unknown, opts?: ZlibOptions) => runSync('DeflateRaw', data, opts);
export const inflateRawSync = (data: unknown, opts?: ZlibOptions) => runSync('InflateRaw', data, opts);
export const unzipSync = (data: unknown, opts?: ZlibOptions) => runSync('Unzip', data, opts);
const noBrotli = (): never => { throw new Error('zlib: Brotli is not supported in Lifo'); };
export const brotliCompressSync = noBrotli;
export const brotliDecompressSync = noBrotli;

// The zlib classes. `new zlib.Gunzip()` is a Transform stream, as in Node, with Node's internal
// fields and a working _processChunk. They're plain functions so that old code can subclass them
// the pre-class way: pngjs does `util.inherits(Inflate, zlib.Inflate)` and
// `zlib.Inflate.call(this, opts)` at module load (pulled in by @expo/image-utils). pngjs's own
// sync inflate still drives the native handle's writeSync, which this doesn't emulate.
interface ZlibStream extends Transform {
  _engine: Engine | null;
  _pending: Uint8Array[];
  _finished: boolean;
  _kind: EngineKind | null;
  _opts: ZlibOptions;
  _defaultFlushFlag: number;
  _finishFlushFlag: number;
  _handle: { close(): void; writeSync(): never; write(): never } | null;
  bytesWritten: number;
  _processChunk(chunk: Uint8Array, flushFlag: number, cb?: () => void): Buffer;
}

function initZlib(self: ZlibStream, name: string, kind: EngineKind | null, opts: ZlibOptions): void {
  self._kind = kind;
  self._opts = opts;
  self._pending = [];
  self._finished = false;
  self._engine = null;
  self.bytesWritten = 0;
  self._handle = {
    close: () => {},
    writeSync: () => { throw new Error(`zlib.${name}: the native handle's writeSync is not supported in Lifo`); },
    write: () => { throw new Error(`zlib.${name}: the native handle's write is not supported in Lifo`); },
  };
  (self as unknown as Record<string, unknown>)._outBuffer = Buffer.alloc(16384);
  (self as unknown as Record<string, unknown>)._outOffset = 0;
  (self as unknown as Record<string, unknown>)._chunkSize = opts.chunkSize ?? 16384;
  self._defaultFlushFlag = opts.flush ?? Z_NO_FLUSH;
  self._finishFlushFlag = opts.finishFlush ?? Z_FINISH;
  (self as unknown as Record<string, unknown>)._writeState = new Uint32Array(2);
  (self as unknown as Record<string, unknown>)._maxLength = Infinity;
  (self as unknown as Record<string, unknown>)._hadError = false;
}

function makeZlibClass(name: string, kind: EngineKind | null): (opts?: ZlibOptions) => void {
  const ctor = function (this: ZlibStream, opts?: ZlibOptions) {
    const options = opts ?? {};
    if (new.target) {
      // `new zlib.Gunzip()`: a real Transform stream.
      const stream = Reflect.construct(Transform, [options], new.target) as ZlibStream;
      initZlib(stream, name, kind, options);
      return stream;
    }
    // `zlib.Inflate.call(this, opts)` from a pre-class subclass.
    EventEmitter.call(this as unknown as EventEmitter);
    initZlib(this, name, kind, options);
  } as unknown as (opts?: ZlibOptions) => void;
  const proto = Object.create(Transform.prototype) as ZlibStream;
  Object.defineProperty(proto, 'constructor', { value: ctor, writable: true, configurable: true });
  (ctor as unknown as { prototype: ZlibStream }).prototype = proto;
  Object.setPrototypeOf(ctor, Transform);

  proto._processChunk = function (this: ZlibStream, chunk: Uint8Array, flushFlag: number, cb?: () => void): Buffer {
    if (!this._kind) throw new Error(`zlib.${name} is not supported in Lifo`);
    const bytes = toBytes(chunk ?? new Uint8Array(0));
    this.bytesWritten += bytes.length;
    if (this._finished) {
      if (bytes.length > 0) throw zlibError(new Error('write after end'));
    } else {
      this._engine ??= createEngine(this._kind, this._opts, (d) => this._pending.push(d));
      try {
        if (flushFlag === Z_FINISH) {
          this._finished = true;
          this._engine.push(bytes, true);
        } else {
          if (bytes.length > 0) this._engine.push(bytes, false);
          // fflate's own byte-aligning flush, flush(true), writes its empty stored block at the wrong
          // bit offset (it passes the packed partial-byte state, not just the bit position), so a
          // stream flushed more than once can't be inflated ("invalid stored block lengths"; the
          // `compression` middleware flushes after every chunk). flush(false) emits every finished
          // block and holds back at most part of a byte until the next output, like Z_PARTIAL_FLUSH.
          if ((flushFlag === Z_SYNC_FLUSH || flushFlag === Z_FULL_FLUSH) && this._engine.flush) this._engine.flush(false);
        }
      } catch (e) {
        this._pending = [];
        throw zlibError(e);
      }
    }
    const out = joinChunks(this._pending);
    this._pending = [];
    if (cb) {
      if (out.length > 0) this.push(out);
      cb();
    }
    return out;
  };
  proto._transform = function (this: ZlibStream, chunk: unknown, _enc: string, callback: (err?: Error | null) => void) {
    try {
      const out = this._processChunk(chunk as Uint8Array, this._defaultFlushFlag);
      if (out.length > 0) this.push(out);
      callback();
    } catch (e) {
      callback(e as Error);
    }
  };
  proto._flush = function (this: ZlibStream, callback: (err?: Error | null) => void) {
    try {
      const out = this._processChunk(new Uint8Array(0), this._finishFlushFlag);
      if (out.length > 0) this.push(out);
      callback();
    } catch (e) {
      callback(e as Error);
    }
  };
  Object.assign(proto, {
    close(this: ZlibStream, cb?: () => void) {
      this._engine = null;
      if (cb) queueMicrotask(cb);
    },
    reset(this: ZlibStream) {
      this._engine = null;
      this._pending = [];
      this._finished = false;
    },
    params(_level: number, _strategy: number, cb?: () => void) {
      if (cb) queueMicrotask(cb);
    },
    flush(this: ZlibStream, kind?: number | (() => void), cb?: () => void) {
      if (typeof kind === 'function') { cb = kind; kind = undefined; }
      const out = this._processChunk(new Uint8Array(0), kind ?? Z_FULL_FLUSH);
      if (out.length > 0) this.push(out);
      if (cb) queueMicrotask(cb);
    },
  });
  return ctor;
}

export const Inflate = makeZlibClass('Inflate', 'Inflate');
export const Deflate = makeZlibClass('Deflate', 'Deflate');
export const Gzip = makeZlibClass('Gzip', 'Gzip');
export const Gunzip = makeZlibClass('Gunzip', 'Gunzip');
export const Unzip = makeZlibClass('Unzip', 'Unzip');
export const InflateRaw = makeZlibClass('InflateRaw', 'InflateRaw');
export const DeflateRaw = makeZlibClass('DeflateRaw', 'DeflateRaw');
export const BrotliCompress = makeZlibClass('BrotliCompress', null);
export const BrotliDecompress = makeZlibClass('BrotliDecompress', null);
/**
 * A streaming zlib transform (what createGunzip() and friends return), backed by the
 * platform's CompressionStream/DecompressionStream. `fs.createReadStream(f).pipe(createGunzip())`
 * and `pipeline(...)` work; PGlite loads its extension bundles this way.
 */
function zlibTransform(format: CompressionFormat, type: 'compress' | 'decompress'): Transform {
  const t = new Transform();
  const cs = type === 'compress' ? new CompressionStream(format) : new DecompressionStream(format);
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();
  let error: Error | null = null;
  const pump = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      t.push(Buffer.from(value));
    }
  })().catch((err) => {
    error = err instanceof Error ? err : new Error(String(err));
    t.emit('error', error);
  });
  t._transform = (chunk, _enc, cb) => {
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk as Uint8Array);
    writer.write(bytes).catch(() => {});
    cb();
  };
  t._flush = (cb) => {
    writer.close().catch(() => {});
    pump.then(() => (error ? undefined : cb()));
  };
  // A zlib stream's own methods. The platform stream has no way to flush early, so its output
  // simply follows as it comes; flush() reports done, which is what a caller waits on.
  Object.assign(t, {
    flush(kind?: unknown, cb?: () => void) {
      const done = typeof kind === 'function' ? (kind as () => void) : cb;
      if (done) queueMicrotask(done);
    },
    params(_level: number, _strategy: number, cb?: () => void) {
      if (cb) queueMicrotask(cb);
    },
    close(cb?: () => void) {
      if (cb) t.once('close', cb);
      t.destroy();
    },
  });
  return t;
}

// Compressors are the zlib classes, as in Node (`createGzip() instanceof Gzip`), so flush() emits
// what has been compressed so far: the `compression` middleware (Next.js, Express) calls it after
// every chunk of a response. Decompressors stay on the platform's DecompressionStream, which is
// fast on big archives (PGlite's extension bundles); nothing waits on flushing one.
const construct = (C: unknown, opts?: ZlibOptions) => new (C as new (o?: ZlibOptions) => Transform)(opts);
export const createInflate = (_opts?: unknown) => zlibTransform('deflate', 'decompress');
export const createDeflate = (opts?: ZlibOptions) => construct(Deflate, opts);
export const createGzip = (opts?: ZlibOptions) => construct(Gzip, opts);
export const createGunzip = (_opts?: unknown) => zlibTransform('gzip', 'decompress');
export const createUnzip = (_opts?: unknown) => zlibTransform('gzip', 'decompress');
export const createInflateRaw = (_opts?: unknown) => zlibTransform('deflate-raw', 'decompress');
export const createDeflateRaw = (opts?: ZlibOptions) => construct(DeflateRaw, opts);

export const constants = {
  Z_MIN_CHUNK: 64,
  Z_NO_FLUSH: 0,
  Z_PARTIAL_FLUSH: 1,
  Z_SYNC_FLUSH: 2,
  Z_FULL_FLUSH: 3,
  Z_FINISH: 4,
  Z_OK: 0,
  Z_STREAM_END: 1,
  Z_NEED_DICT: 2,
  Z_ERRNO: -1,
  Z_STREAM_ERROR: -2,
  Z_DATA_ERROR: -3,
  Z_MEM_ERROR: -4,
  Z_BUF_ERROR: -5,
  Z_NO_COMPRESSION: 0,
  Z_BEST_SPEED: 1,
  Z_BEST_COMPRESSION: 9,
  Z_DEFAULT_COMPRESSION: -1,
};

export default {
  gzip, gunzip, deflate, inflate, deflateRaw, inflateRaw, unzip,
  gzipSync, gunzipSync, deflateSync, inflateSync, deflateRawSync, inflateRawSync, unzipSync,
  brotliCompressSync, brotliDecompressSync, constants,
  Inflate, Deflate, Gzip, Gunzip, Unzip, InflateRaw, DeflateRaw,
  BrotliCompress, BrotliDecompress,
  createInflate, createDeflate, createGzip, createGunzip, createUnzip,
  createInflateRaw, createDeflateRaw,
  // Node's legacy top-level constant aliases (pngjs reads zlib.Z_MIN_CHUNK
  // and zlib.Z_FINISH straight off the module).
  ...constants,
};
