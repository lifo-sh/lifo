import type { VFS } from '../kernel/vfs/index.js';
import { VFSError } from '../kernel/vfs/index.js';
import type { Stat as VfsStat } from '../kernel/vfs/types.js';
import { resolve, basename } from '../utils/path.js';
import { encode, decode } from '../utils/encoding.js';
import { Readable, Writable } from './stream.js';

function concatChunks(parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

/**
 * Normalize fs write data. Node's writeFile/appendFile accept a string, a
 * TypedArray, OR an (async) iterable / stream, draining the latter. create-expo-app
 * writes tar entries as `writeFile(path, streamToAsyncIterable(entry.stream()))`,
 * so without draining we'd write `undefined` (files with no content).
 */
async function drainWriteData(data: unknown): Promise<string | Uint8Array> {
  if (typeof data === 'string' || data instanceof Uint8Array) return data;
  const toBytes = (c: unknown): Uint8Array =>
    typeof c === 'string' ? new TextEncoder().encode(c)
      : c instanceof Uint8Array ? c
      : new Uint8Array(c as ArrayBuffer);
  const asAsync = data as AsyncIterable<unknown> | null;
  if (asAsync && typeof asAsync[Symbol.asyncIterator] === 'function') {
    const parts: Uint8Array[] = [];
    for await (const chunk of asAsync) parts.push(toBytes(chunk));
    return concatChunks(parts);
  }
  const asSync = data as Iterable<unknown> | null;
  if (asSync && typeof asSync[Symbol.iterator] === 'function') {
    const parts: Uint8Array[] = [];
    for (const chunk of asSync) parts.push(toBytes(chunk));
    return concatChunks(parts);
  }
  return data as Uint8Array;
}
import { EventEmitter } from './events.js';
import { Buffer } from './buffer.js';

// ─── fs.ReadStream / fs.WriteStream ───
// Node exposes these constructors on the fs module. Libraries do brand checks
// against them — e.g. `destroy` (used by Express's `send`/`express.static`) does
// `stream instanceof fs.ReadStream`, which throws if the constructor is missing.
// createReadStream/createWriteStream return instances of these so the checks work.
export class ReadStream extends Readable {}
export class WriteStream extends Writable {}

// ─── Dirent ───

interface Dirent {
  name: string;
  path: string;
  isFile: () => boolean;
  isDirectory: () => boolean;
  isSymbolicLink: () => boolean;
  isBlockDevice: () => boolean;
  isCharacterDevice: () => boolean;
  isFIFO: () => boolean;
  isSocket: () => boolean;
}

// ─── Stat conversion ───

interface NodeStat {
  dev: number;
  ino: number;
  mode: number;
  nlink: number;
  uid: number;
  gid: number;
  rdev: number;
  size: number;
  blksize: number;
  blocks: number;
  atimeMs: number;
  mtimeMs: number;
  ctimeMs: number;
  birthtimeMs: number;
  atime: Date;
  mtime: Date;
  ctime: Date;
  birthtime: Date;
  isFile: () => boolean;
  isDirectory: () => boolean;
  isSymbolicLink: () => boolean;
  isBlockDevice: () => boolean;
  isCharacterDevice: () => boolean;
  isFIFO: () => boolean;
  isSocket: () => boolean;
}

const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;

function toNodeStat(stat: VfsStat): NodeStat {
  const isFile = stat.type === 'file';
  const isDir = stat.type === 'directory';
  const isLink = stat.type === 'symlink';
  return {
    dev: 0,
    ino: 0,
    // Node's mode carries the file type (S_IFDIR/S_IFREG) above the permission bits; the VFS
    // keeps only permissions. Emscripten's NODEFS (PGlite, other wasm ports) checks the type
    // bits and fails with EINVAL (errno 28) without them.
    mode: (isDir ? S_IFDIR : isLink ? S_IFLNK : S_IFREG) | (stat.mode & 0o7777),
    nlink: isDir ? 2 : 1,
    uid: 1000,
    gid: 1000,
    rdev: 0,
    size: stat.size,
    blksize: 4096,
    blocks: Math.ceil(stat.size / 512),
    atimeMs: stat.mtime,
    mtimeMs: stat.mtime,
    ctimeMs: stat.ctime,
    birthtimeMs: stat.ctime,
    atime: new Date(stat.mtime),
    mtime: new Date(stat.mtime),
    ctime: new Date(stat.ctime),
    birthtime: new Date(stat.ctime),
    isFile: () => isFile,
    isDirectory: () => isDir,
    isSymbolicLink: () => isLink,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
  };
}

type BigIntNodeStat = {
  [K in keyof NodeStat]: NodeStat[K] extends number ? bigint : NodeStat[K];
} & { atimeNs: bigint; mtimeNs: bigint; ctimeNs: bigint; birthtimeNs: bigint };

const STAT_NUMBER_FIELDS = [
  'dev', 'ino', 'mode', 'nlink', 'uid', 'gid', 'rdev', 'size', 'blksize', 'blocks',
  'atimeMs', 'mtimeMs', 'ctimeMs', 'birthtimeMs',
] as const;

/**
 * Node's `stat(path, { bigint: true })` shape: every number field is a BigInt and the
 * nanosecond times are added. WASI (@tybys/wasm-util, what napi-rs wasm bindings run on)
 * asks for it and writes the fields with setBigUint64, which throws on a plain number.
 */
function toBigIntStat(stat: NodeStat): BigIntNodeStat {
  const out = { ...stat } as unknown as Record<string, unknown>;
  for (const k of STAT_NUMBER_FIELDS) out[k] = BigInt(Math.trunc(stat[k]));
  for (const t of ['atime', 'mtime', 'ctime', 'birthtime'] as const) {
    out[`${t}Ns`] = BigInt(Math.trunc(stat[`${t}Ms`])) * 1000000n;
  }
  return out as BigIntNodeStat;
}

function withStatOptions(stat: NodeStat, options?: { bigint?: boolean }): NodeStat | BigIntNodeStat {
  return options?.bigint ? toBigIntStat(stat) : stat;
}

// ─── Error helpers ───

interface NodeError extends Error {
  code: string;
  errno: number;
  syscall: string;
  path: string;
}

// Linux errno values, negated as Node reports them.
const ERRNO: Record<string, number> = { ENOENT: -2, EEXIST: -17, ENOTDIR: -20, EISDIR: -21, EINVAL: -22, ENOTEMPTY: -39, ELOOP: -40 };

function toNodeError(e: VFSError, syscall: string, path: string): NodeError {
  const err = new Error(e.message) as NodeError;
  err.code = e.code;
  err.errno = ERRNO[e.code] ?? -2;
  err.syscall = syscall;
  err.path = path;
  err.name = 'Error';
  return err;
}

function makeEnoent(syscall: string, path: string): NodeError {
  const err = new Error(`ENOENT: no such file or directory, ${syscall} '${path}'`) as NodeError;
  err.code = 'ENOENT';
  err.errno = -2;
  err.syscall = syscall;
  err.path = path;
  return err;
}

function makeEbadf(syscall: string): NodeError {
  const err = new Error(`EBADF: bad file descriptor, ${syscall}`) as NodeError;
  err.code = 'EBADF';
  err.errno = -9;
  err.syscall = syscall;
  err.path = '';
  return err;
}

type Callback<T> = (err: NodeError | null, result?: T) => void;

function resolvePath(cwd: string, p: string | URL): string {
  const str = typeof p === 'string' ? p : p.pathname;
  return resolve(cwd, str);
}

// ─── File descriptor entry ───

interface FdEntry {
  path: string;
  position: number;
  flags: string;
  closed: boolean;
}

// ─── Open flags ───

const O_RDONLY = 0;
const O_WRONLY = 1;
const O_RDWR = 2;
const O_CREAT = 64;
const O_EXCL = 128;
const O_TRUNC = 512;
const O_APPEND = 1024;

function parseFlags(flags: string | number): number {
  if (typeof flags === 'number') return flags;
  switch (flags) {
    case 'r': return O_RDONLY;
    case 'r+': return O_RDWR;
    case 'rs': case 'sr': return O_RDONLY;
    case 'rs+': case 'sr+': return O_RDWR;
    case 'w': return O_WRONLY | O_CREAT | O_TRUNC;
    case 'wx': case 'xw': return O_WRONLY | O_CREAT | O_TRUNC | O_EXCL;
    case 'w+': return O_RDWR | O_CREAT | O_TRUNC;
    case 'wx+': case 'xw+': return O_RDWR | O_CREAT | O_TRUNC | O_EXCL;
    case 'a': return O_WRONLY | O_CREAT | O_APPEND;
    case 'ax': case 'xa': return O_WRONLY | O_CREAT | O_APPEND | O_EXCL;
    case 'a+': return O_RDWR | O_CREAT | O_APPEND;
    case 'ax+': case 'xa+': return O_RDWR | O_CREAT | O_APPEND | O_EXCL;
    default: return O_RDONLY;
  }
}

/** Where a program's fds 1 and 2 go (fs.writeSync(1, ...), fs.writeFileSync(process.stdout.fd, ...)). */
export interface FsStdio {
  stdout?: { write(text: string): unknown };
  stderr?: { write(text: string): unknown };
}

// The file behind each fs module's open fds, for a child process handed one as its stdout or
// stderr (child_process.ts): Claude Code opens an output file and spawns its shell with
// stdio: ['pipe', fd, fd].
const fdFiles = new WeakMap<object, (fd: number) => string | null>();

/** Node's fs functions that take a callback, each filled in from its Sync form where missing. */
const CALLBACK_FUNCTIONS = ['access', 'appendFile', 'chmod', 'chown', 'close', 'copyFile', 'cp', 'fchmod', 'fchown', 'fdatasync', 'fstat', 'fsync', 'ftruncate', 'futimes', 'lchmod', 'lchown', 'link', 'lstat', 'lutimes', 'mkdir', 'mkdtemp', 'open', 'read', 'readdir', 'readFile', 'readlink', 'readv', 'realpath', 'rename', 'rm', 'rmdir', 'stat', 'statfs', 'symlink', 'truncate', 'unlink', 'utimes', 'write', 'writeFile', 'writev'];

/** The file path behind `fd` in this fs module (from createFs), or null. */
export function fileOfFd(fsModule: unknown, fd: number): string | null {
  const look = fsModule && typeof fsModule === 'object' ? fdFiles.get(fsModule) : undefined;
  return look ? look(fd) : null;
}

/**
 * Explicit resource management (`await using fh = await open(...)`), as Node's FileHandle and
 * Dir have: the key is Symbol.asyncDispose where the engine has it, and the Symbol.for() name
 * bundlers' `using` helpers fall back to (Claude Code reads its shell output that way).
 */
const ASYNC_DISPOSE = [(Symbol as { asyncDispose?: symbol }).asyncDispose, Symbol.for('Symbol.asyncDispose')].filter((k): k is symbol => !!k);
const DISPOSE = [(Symbol as { dispose?: symbol }).dispose, Symbol.for('Symbol.dispose')].filter((k): k is symbol => !!k);
function withDispose<T extends object>(target: T, dispose: () => void): T {
  for (const key of ASYNC_DISPOSE) Object.defineProperty(target, key, { value: async () => dispose(), configurable: true });
  for (const key of DISPOSE) Object.defineProperty(target, key, { value: () => dispose(), configurable: true });
  return target;
}

export function createFs(vfs: VFS, cwdAt: string | (() => string), stdio: FsStdio = {}) {
  // A node run's cwd can move (process.chdir), so relative paths resolve against it at call time.
  const cwdNow = typeof cwdAt === 'function' ? cwdAt : () => cwdAt;
  // ─── File descriptor table ───

  const fdTable = new Map<number, FdEntry>();
  let nextFd = 10; // start above stdin/stdout/stderr

  function getFd(fd: number): FdEntry {
    const entry = fdTable.get(fd);
    if (!entry || entry.closed) throw makeEbadf('fd');
    return entry;
  }

  // ─── Sync API ───

  function readFileSync(path: string | URL, options?: string | { encoding?: string; flag?: string }): string | Uint8Array {
    const encoding = typeof options === 'string' ? options : options?.encoding;
    const abs = resolvePath(cwdNow(), path);
    if (encoding) {
      return vfs.readFileString(abs);
    }
    // Return Buffer (not raw Uint8Array) so .toString() yields UTF-8 text.
    // Many packages do JSON.parse(fs.readFileSync('package.json')) without
    // encoding, expecting Buffer.toString() to return the file contents.
    const raw = vfs.readFile(abs);
    return Buffer.from(raw);
  }

  /** A write to fd 1 or 2 goes to the program's stdout or stderr, as in Node. True if it did. */
  function writeStdio(fd: unknown, data: string | Uint8Array): boolean {
    const out = fd === 1 ? stdio.stdout : fd === 2 ? stdio.stderr : undefined;
    if (!out) return false;
    out.write(typeof data === 'string' ? data : new TextDecoder().decode(data));
    return true;
  }

  function writeFileSync(path: string | URL | number, data: string | Uint8Array, _options?: string | { encoding?: string }): void {
    if (writeStdio(path, data)) return;
    const abs = resolvePath(cwdNow(), path as string | URL);
    vfs.writeFile(abs, data);
  }

  function appendFileSync(path: string | URL | number, data: string | Uint8Array): void {
    if (writeStdio(path, data)) return;
    const abs = resolvePath(cwdNow(), path as string | URL);
    vfs.appendFile(abs, data);
  }

  function existsSync(path: string | URL): boolean {
    const abs = resolvePath(cwdNow(), path);
    return vfs.exists(abs);
  }

  function statSync(path: string | URL, options: { bigint: true; throwIfNoEntry?: boolean }): BigIntNodeStat;
  function statSync(path: string | URL, options: { throwIfNoEntry: false; bigint?: false }): NodeStat | undefined;
  function statSync(path: string | URL, options?: { throwIfNoEntry?: true; bigint?: false }): NodeStat;
  function statSync(path: string | URL, options?: { throwIfNoEntry?: boolean; bigint?: boolean }): NodeStat | BigIntNodeStat | undefined;
  function statSync(path: string | URL, options?: { throwIfNoEntry?: boolean; bigint?: boolean }): NodeStat | BigIntNodeStat | undefined {
    const abs = resolvePath(cwdNow(), path);
    // Node's `throwIfNoEntry: false` returns undefined instead of throwing on
    // a missing path. expo's directoryExistsSync relies on this.
    if (options && options.throwIfNoEntry === false && !vfs.exists(abs)) {
      return undefined;
    }
    return withStatOptions(toNodeStat(vfs.stat(abs)), options);
  }

  /** A VFS call with VFSErrors turned into Node errors (code, errno, syscall, path). */
  function vfsCall<T>(syscall: string, abs: string, fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof VFSError) throw toNodeError(e, syscall, abs);
      throw e;
    }
  }

  function lstatSync(path: string | URL, options: { bigint: true; throwIfNoEntry?: boolean }): BigIntNodeStat;
  function lstatSync(path: string | URL, options: { throwIfNoEntry: false; bigint?: false }): NodeStat | undefined;
  function lstatSync(path: string | URL, options?: { throwIfNoEntry?: true; bigint?: false }): NodeStat;
  function lstatSync(path: string | URL, options?: { throwIfNoEntry?: boolean; bigint?: boolean }): NodeStat | BigIntNodeStat | undefined;
  function lstatSync(path: string | URL, options?: { throwIfNoEntry?: boolean; bigint?: boolean }): NodeStat | BigIntNodeStat | undefined {
    const abs = resolvePath(cwdNow(), path);
    try {
      return withStatOptions(toNodeStat(vfs.lstat(abs)), options);
    } catch (e) {
      if (e instanceof VFSError && e.code === 'ENOENT' && options?.throwIfNoEntry === false) return undefined;
      if (e instanceof VFSError) throw toNodeError(e, 'lstat', abs);
      throw e;
    }
  }

  function mkdirSync(path: string | URL, options?: { recursive?: boolean; mode?: number } | number): void {
    const abs = resolvePath(cwdNow(), path);
    const opts = typeof options === 'number' ? {} : options;
    vfs.mkdir(abs, { recursive: opts?.recursive });
  }

  /** A new directory named prefix + six random characters (fs.mkdtemp). */
  function mkdtempSync(prefix: string): string {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const bytes = new Uint8Array(6);
    for (let attempt = 0; attempt < 16; attempt++) {
      crypto.getRandomValues(bytes);
      let suffix = '';
      for (const b of bytes) suffix += chars[b % chars.length];
      const abs = resolvePath(cwdNow(), `${prefix}${suffix}`);
      if (vfs.exists(abs)) continue;
      vfs.mkdir(abs);
      return abs;
    }
    throw toNodeError(new VFSError('EEXIST', `mkdtemp '${prefix}XXXXXX'`), 'mkdtemp', prefix);
  }

  function readdirSync(path: string | URL, options?: { encoding?: string; withFileTypes?: boolean }): string[] | Dirent[] {
    const abs = resolvePath(cwdNow(), path);
    const entries = vfs.readdir(abs);
    if (options?.withFileTypes) {
      return entries.map((e) => ({
        name: e.name,
        path: abs,
        isFile: () => e.type === 'file',
        isDirectory: () => e.type === 'directory',
        isSymbolicLink: () => e.type === 'symlink',
        isBlockDevice: () => false,
        isCharacterDevice: () => false,
        isFIFO: () => false,
        isSocket: () => false,
      }));
    }
    return entries.map((e) => e.name);
  }

  /**
   * fs.Dir (opendir): a directory's entries one at a time, by read()/readSync() or
   * `for await`. Next.js lists the app directory this way to find pages.
   */
  function opendirSync(path: string | URL, _options?: unknown) {
    const abs = resolvePath(cwdNow(), path);
    const entries = readdirSync(abs, { withFileTypes: true }) as Dirent[];
    let next = 0;
    let closed = false;
    const closedError = () => Object.assign(new Error('Directory handle was closed'), { code: 'ERR_DIR_CLOSED' });
    const readSync = (): Dirent | null => {
      if (closed) throw closedError();
      return next < entries.length ? entries[next++] : null;
    };
    const closeSync = (): void => {
      if (closed) throw closedError();
      closed = true;
    };
    const settle = <T>(fn: () => T, cb?: (err: unknown, value?: T) => void): Promise<T> | undefined => {
      if (!cb) return Promise.resolve().then(fn);
      queueMicrotask(() => {
        let value: T;
        try { value = fn(); } catch (e) { cb(e); return; }
        cb(null, value);
      });
      return undefined;
    };
    return withDispose({
      path: typeof path === 'string' ? path : abs,
      readSync,
      read: (cb?: (err: unknown, entry?: Dirent | null) => void) => settle(readSync, cb),
      closeSync,
      close: (cb?: (err: unknown) => void) => settle(closeSync, cb),
      async *[Symbol.asyncIterator](): AsyncGenerator<Dirent> {
        try {
          for (let entry = readSync(); entry !== null; entry = readSync()) yield entry;
        } finally {
          closed = true;
        }
      },
    }, () => { closed = true; });
  }

  function opendir(path: string | URL, optionsOrCb: unknown, cb?: (err: unknown, dir?: ReturnType<typeof opendirSync>) => void): void {
    const done = (typeof optionsOrCb === 'function' ? optionsOrCb : cb) as (err: unknown, dir?: ReturnType<typeof opendirSync>) => void;
    queueMicrotask(() => {
      let dir: ReturnType<typeof opendirSync>;
      try { dir = opendirSync(path); } catch (e) { done(e); return; }
      done(null, dir);
    });
  }

  function unlinkSync(path: string | URL): void {
    const abs = resolvePath(cwdNow(), path);
    vfs.unlink(abs);
  }

  function rmdirSync(path: string | URL, options?: { recursive?: boolean }): void {
    const abs = resolvePath(cwdNow(), path);
    if (options?.recursive) {
      vfs.rmdirRecursive(abs);
    } else {
      vfs.rmdir(abs);
    }
  }

  /** Node's rmSync: files, or directories with `recursive`; `force` ignores a missing path. */
  function rmSync(path: string | URL, options?: { recursive?: boolean; force?: boolean }): void {
    const abs = resolvePath(cwdNow(), path);
    // lstat, not exists/stat: a dangling symlink exists to rm, and rm removes a link, not its target.
    const st = lstatSync(abs, { throwIfNoEntry: false });
    if (!st) {
      if (options?.force) return;
      throw makeEnoent('rm', abs);
    }
    if (st.isDirectory()) {
      if (options?.recursive) vfs.rmdirRecursive(abs);
      else vfs.rmdir(abs);
    } else {
      vfs.unlink(abs);
    }
  }

  function renameSync(oldPath: string | URL, newPath: string | URL): void {
    const abs1 = resolvePath(cwdNow(), oldPath);
    const abs2 = resolvePath(cwdNow(), newPath);
    vfs.rename(abs1, abs2);
  }

  function copyFileSync(src: string | URL, dest: string | URL): void {
    const abs1 = resolvePath(cwdNow(), src);
    const abs2 = resolvePath(cwdNow(), dest);
    vfs.copyFile(abs1, abs2);
  }

  /** A mode as Node takes it: a number, or an octal string like '755'. */
  function toMode(mode: number | string): number {
    return typeof mode === 'string' ? parseInt(mode, 8) : mode;
  }

  /** A time as Node takes it: a Date, or seconds since the epoch (number or numeric string). */
  function toMs(t: unknown): number {
    if (t instanceof Date) return t.getTime();
    const n = typeof t === 'string' ? Number(t) : (t as number);
    return Number.isFinite(n) ? n * 1000 : Date.now();
  }

  function chmodSync(path: string | URL, mode: number | string): void {
    const abs = resolvePath(cwdNow(), path);
    vfsCall('chmod', abs, () => vfs.chmod(abs, toMode(mode)));
  }

  function chownSync(_path: string | URL, _uid: number, _gid: number): void {
    // No-op in VFS
  }

  // Owners aren't kept (every file is the box user's). Emscripten's NODEFS (PGlite) calls
  // utimesSync on every file it creates.
  function utimesSync(path: string | URL, atime: unknown, mtime: unknown): void {
    const abs = resolvePath(cwdNow(), path);
    if (!vfs.exists(abs)) throw makeEnoent('utime', abs);
    vfsCall('utime', abs, () => vfs.utimes(abs, toMs(atime), toMs(mtime)));
  }
  // The VFS keeps no times on a symlink itself; on a link these set its target's.
  const lutimesSync = utimesSync;
  function futimesSync(fd: number, atime: unknown, mtime: unknown): void {
    const entry = getFd(fd);
    vfsCall('futime', entry.path, () => vfs.utimes(entry.path, toMs(atime), toMs(mtime)));
  }
  function fchmodSync(fd: number, mode: number | string): void {
    const entry = getFd(fd);
    vfsCall('fchmod', entry.path, () => vfs.chmod(entry.path, toMode(mode)));
  }
  function fchownSync(fd: number, _uid: number, _gid: number): void {
    getFd(fd);
  }
  const lchmodSync = chmodSync;
  const lchownSync = chownSync;

  function accessSync(path: string | URL, _mode?: number): void {
    const abs = resolvePath(cwdNow(), path);
    if (!vfs.exists(abs)) {
      throw makeEnoent('access', abs);
    }
  }

  function realpathOf(path: string | URL): string {
    const abs = resolvePath(cwdNow(), path);
    if (!vfs.exists(abs)) throw makeEnoent('realpath', abs);
    return vfsCall('realpath', abs, () => vfs.realpath(abs));
  }
  const realpathSync = Object.assign(
    function realpathSync(path: string | URL): string {
      return realpathOf(path);
    },
    {
      native: function realpathSyncNative(path: string | URL): string {
        return realpathOf(path);
      },
    },
  );

  function truncateSync(path: string | URL, len?: number): void {
    const abs = resolvePath(cwdNow(), path);
    const data = vfs.readFile(abs);
    const newLen = len ?? 0;
    if (newLen >= data.length) return;
    vfs.writeFile(abs, data.slice(0, newLen));
  }

  // ─── File descriptor sync API ───
  // NOTE: File descriptor operations work with mounted native filesystems via VFS
  // delegation. The fd table maps fds to VFS paths. When operations like readSync/
  // writeSync call vfs.readFile()/vfs.writeFile() on those paths, the VFS mount system
  // automatically delegates to the appropriate provider (e.g. NativeFsProvider).

  function openSync(path: string | URL, flags?: string | number, _mode?: number): number {
    const abs = resolvePath(cwdNow(), path);
    const numFlags = parseFlags(flags ?? 'r');

    if (numFlags & O_CREAT) {
      if (vfs.exists(abs)) {
        if (numFlags & O_EXCL) {
          const err = new Error(`EEXIST: file already exists, open '${abs}'`) as NodeJS.ErrnoException;
          err.code = 'EEXIST';
          err.errno = -17;
          err.path = abs;
          throw err;
        }
      } else {
        vfs.writeFile(abs, '');
      }
    }

    if (numFlags & O_TRUNC) {
      vfs.writeFile(abs, '');
    }

    if (!vfs.exists(abs)) {
      throw makeEnoent('open', abs);
    }

    const fd = nextFd++;
    fdTable.set(fd, {
      path: abs,
      position: (numFlags & O_APPEND) ? vfs.readFile(abs).length : 0,
      flags: typeof flags === 'string' ? flags : 'r',
      closed: false,
    });
    return fd;
  }

  function closeSync(fd: number): void {
    const entry = getFd(fd);
    entry.closed = true;
    fdTable.delete(fd);
  }

  function readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null): number {
    const entry = getFd(fd);
    const data = vfs.readFile(entry.path);
    const pos = position !== null ? position : entry.position;
    const available = Math.max(0, data.length - pos);
    const bytesToRead = Math.min(length, available);
    if (bytesToRead === 0) return 0;
    buffer.set(data.subarray(pos, pos + bytesToRead), offset);
    if (position === null) {
      entry.position = pos + bytesToRead;
    }
    return bytesToRead;
  }

  function writeSync(fd: number, bufferOrString: Uint8Array | string, offsetOrPosition?: number, lengthOrEncoding?: number | string, position?: number | null): number {
    if (fd === 1 || fd === 2) {
      const chunk = typeof bufferOrString === 'string' ? bufferOrString
        : bufferOrString.subarray((offsetOrPosition as number) ?? 0, typeof lengthOrEncoding === 'number' ? ((offsetOrPosition as number) ?? 0) + lengthOrEncoding : undefined);
      if (writeStdio(fd, chunk)) return typeof chunk === 'string' ? encode(chunk).length : chunk.length;
    }
    const entry = getFd(fd);

    let data: Uint8Array;
    let pos: number;

    if (typeof bufferOrString === 'string') {
      data = encode(bufferOrString);
      pos = typeof offsetOrPosition === 'number' ? offsetOrPosition : entry.position;
    } else {
      const offset = (offsetOrPosition as number) ?? 0;
      const length = (typeof lengthOrEncoding === 'number' ? lengthOrEncoding : bufferOrString.length - offset);
      data = bufferOrString.subarray(offset, offset + length);
      pos = position !== null && position !== undefined ? position : entry.position;
    }

    const fileData = vfs.readFile(entry.path);
    const endPos = pos + data.length;
    const newSize = Math.max(fileData.length, endPos);
    const newData = new Uint8Array(newSize);
    newData.set(fileData, 0);
    newData.set(data, pos);
    vfs.writeFile(entry.path, newData);

    entry.position = endPos;
    return data.length;
  }

  function fstatSync(fd: number, options: { bigint: true }): BigIntNodeStat;
  function fstatSync(fd: number, options?: { bigint?: false }): NodeStat;
  function fstatSync(fd: number, options?: { bigint?: boolean }): NodeStat | BigIntNodeStat;
  function fstatSync(fd: number, options?: { bigint?: boolean }): NodeStat | BigIntNodeStat {
    const entry = getFd(fd);
    return withStatOptions(toNodeStat(vfs.stat(entry.path)), options);
  }

  function ftruncateSync(fd: number, len?: number): void {
    const entry = getFd(fd);
    truncateSync(entry.path, len);
  }

  function fsyncSync(_fd: number): void {
    // No-op - VFS is always in sync
  }

  function fdatasyncSync(_fd: number): void {
    // No-op
  }

  // ─── Links ───

  function symlinkSync(target: string | URL, path: string | URL, _type?: string): void {
    const abs = resolvePath(cwdNow(), path);
    // The target is stored as given (relative targets resolve from the link's directory).
    const to = target instanceof URL ? target.pathname : String(target);
    vfsCall('symlink', abs, () => vfs.symlink(to, abs));
  }

  function linkSync(_existingPath: string, _newPath: string): void {
    // No-op
  }

  function readlinkSync(path: string | URL): string {
    // Node's readlink throws ENOENT on a missing path and EINVAL on a non-symlink — returning the
    // path itself (as before symlinks existed) made resolvers like enhanced-resolve treat every
    // file as a self-symlink and fail.
    const abs = resolvePath(cwdNow(), path);
    try {
      return vfs.readlink(abs);
    } catch (e) {
      if (!(e instanceof VFSError) || (e.code !== 'ENOENT' && e.code !== 'EINVAL')) {
        if (e instanceof VFSError) throw toNodeError(e, 'readlink', abs);
        throw e;
      }
    }
    if (!vfs.exists(abs) && !lstatSync(abs, { throwIfNoEntry: false })) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, readlink '${abs}'`), {
        code: 'ENOENT', errno: -2, syscall: 'readlink', path: abs,
      });
    }
    throw Object.assign(new Error(`EINVAL: invalid argument, readlink '${abs}'`), {
      code: 'EINVAL', errno: -22, syscall: 'readlink', path: abs,
    });
  }

  // ─── Callback API ───

  function wrapCallback<T>(syncFn: () => T, cb: Callback<T>): void {
    queueMicrotask(() => {
      try {
        const result = syncFn();
        cb(null, result);
      } catch (e) {
        if (e instanceof VFSError) {
          cb(toNodeError(e, '', ''));
        } else if ((e as NodeError).code) {
          cb(e as NodeError);
        } else {
          throw e;
        }
      }
    });
  }

  function readFile(path: string | URL, optionsOrCb: string | { encoding?: string } | Callback<string | Uint8Array>, cb?: Callback<string | Uint8Array>): void {
    const callback = typeof optionsOrCb === 'function' ? optionsOrCb : cb!;
    const options = typeof optionsOrCb === 'function' ? undefined : optionsOrCb;
    wrapCallback(() => readFileSync(path, options), callback);
  }

  function writeFile(path: string | URL, data: string | Uint8Array, optionsOrCb: string | { encoding?: string } | Callback<void>, cb?: Callback<void>): void {
    const callback = typeof optionsOrCb === 'function' ? optionsOrCb : cb!;
    wrapCallback(() => writeFileSync(path, data), callback);
  }

  // (path, cb) or Node's (path, options, cb).
  function stat(path: string | URL, optionsOrCb: { bigint?: boolean } | Callback<NodeStat>, cb?: Callback<NodeStat>): void {
    const options = typeof optionsOrCb === 'function' ? undefined : optionsOrCb;
    wrapCallback(() => statSync(path, options) as NodeStat, typeof optionsOrCb === 'function' ? optionsOrCb : cb!);
  }

  function lstat(path: string | URL, optionsOrCb: { bigint?: boolean } | Callback<NodeStat>, cb?: Callback<NodeStat>): void {
    const options = typeof optionsOrCb === 'function' ? undefined : optionsOrCb;
    wrapCallback(() => lstatSync(path, options) as NodeStat, typeof optionsOrCb === 'function' ? optionsOrCb : cb!);
  }

  function mkdir(path: string | URL, optionsOrCb: { recursive?: boolean } | Callback<void>, cb?: Callback<void>): void {
    const callback = typeof optionsOrCb === 'function' ? optionsOrCb : cb!;
    const options = typeof optionsOrCb === 'function' ? undefined : optionsOrCb;
    wrapCallback(() => mkdirSync(path, options), callback);
  }

  function mkdtemp(prefix: string, optionsOrCb: unknown, cb?: Callback<string>): void {
    const callback = (typeof optionsOrCb === 'function' ? optionsOrCb : cb) as Callback<string>;
    wrapCallback(() => mkdtempSync(prefix), callback);
  }

  function readdir(path: string | URL, optionsOrCb: { encoding?: string; withFileTypes?: boolean } | Callback<string[]>, cb?: Callback<string[] | Dirent[]>): void {
    const options = typeof optionsOrCb === 'function' ? undefined : optionsOrCb;
    const callback = typeof optionsOrCb === 'function' ? optionsOrCb : cb!;
    wrapCallback(() => readdirSync(path, options), callback);
  }

  function unlink(path: string | URL, cb: Callback<void>): void {
    wrapCallback(() => unlinkSync(path), cb);
  }

  function rename(oldPath: string | URL, newPath: string | URL, cb: Callback<void>): void {
    wrapCallback(() => renameSync(oldPath, newPath), cb);
  }

  function access(path: string | URL, modeOrCb: number | Callback<void>, cb?: Callback<void>): void {
    const callback = typeof modeOrCb === 'function' ? modeOrCb : cb!;
    const mode = typeof modeOrCb === 'function' ? undefined : modeOrCb;
    wrapCallback(() => accessSync(path, mode), callback);
  }

  function exists(path: string | URL, cb: (exists: boolean) => void): void {
    queueMicrotask(() => {
      cb(existsSync(path));
    });
  }

  function open(path: string | URL, flagsOrCb: string | number | Callback<number>, modeOrCb?: number | Callback<number>, cb?: Callback<number>): void {
    let callback: Callback<number>;
    let flags: string | number;
    let mode: number | undefined;

    if (typeof flagsOrCb === 'function') {
      callback = flagsOrCb;
      flags = 'r';
    } else if (typeof modeOrCb === 'function') {
      callback = modeOrCb;
      flags = flagsOrCb;
    } else {
      callback = cb!;
      flags = flagsOrCb;
      mode = modeOrCb;
    }

    wrapCallback(() => openSync(path, flags, mode), callback);
  }

  function close(fd: number, cb: Callback<void>): void {
    wrapCallback(() => closeSync(fd), cb);
  }

  function read(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null, cb: (err: Error | null, bytesRead: number, buffer: Uint8Array) => void): void {
    queueMicrotask(() => {
      try {
        const bytesRead = readSync(fd, buffer, offset, length, position);
        cb(null, bytesRead, buffer);
      } catch (e) {
        cb(e as Error, 0, buffer);
      }
    });
  }

  // fs.write(fd, buffer, offset, length, position, cb) | fs.write(fd, string[, position[, encoding]], cb)
  function write(fd: number, data: Uint8Array | string, ...rest: unknown[]): void {
    const cb = rest.find((a) => typeof a === 'function') as
      | ((err: Error | null, written: number, data: Uint8Array | string) => void)
      | undefined;
    const nums = rest.filter((a) => typeof a === 'number') as number[];
    queueMicrotask(() => {
      try {
        let written: number;
        if (typeof data === 'string') {
          // (fd, string, position?, encoding?)
          written = writeSync(fd, data, nums[0]);
        } else {
          // (fd, buffer, offset?, length?, position?)
          const [offset, length, position] = nums;
          written = writeSync(fd, data, offset, length, position ?? null);
        }
        cb?.(null, written, data);
      } catch (e) {
        cb?.(e as Error, 0, data);
      }
    });
  }

  function fstat(fd: number, optionsOrCb: { bigint?: boolean } | Callback<NodeStat>, cb?: Callback<NodeStat>): void {
    const options = typeof optionsOrCb === 'function' ? undefined : optionsOrCb;
    wrapCallback(() => fstatSync(fd, options) as NodeStat, typeof optionsOrCb === 'function' ? optionsOrCb : cb!);
  }

  const realpath = Object.assign(
    function realpath(path: string | URL, optOrCb: unknown, cb?: Callback<string>): void {
      const callback = typeof optOrCb === 'function' ? optOrCb as Callback<string> : cb!;
      wrapCallback(() => realpathSync(path), callback);
    },
    {
      native: function realpathNative(path: string | URL, optOrCb: unknown, cb?: Callback<string>): void {
        const callback = typeof optOrCb === 'function' ? optOrCb as Callback<string> : cb!;
        wrapCallback(() => realpathSync(path), callback);
      },
    },
  );

  // ─── Stream API ───

  // NOTE: createReadStream works with mounted native filesystems via VFS delegation.
  // When the path is under a NativeFsProvider mount, vfs.readFile() delegates to the
  // mount provider, which reads from the real host filesystem. The data is still buffered
  // in memory before being pushed to the stream.
  type ReadStreamOptions = { encoding?: string; start?: number; end?: number; highWaterMark?: number };
  type WriteStreamOptions = { flags?: string; encoding?: string } | string;

  function createReadStream(path: string | URL, options?: ReadStreamOptions): Readable {
    return new (FsReadStream as unknown as new (p: string | URL, o?: ReadStreamOptions) => Readable)(path, options);
  }

  function createWriteStream(path: string | URL, options?: WriteStreamOptions): Writable {
    return new (FsWriteStream as unknown as new (p: string | URL, o?: WriteStreamOptions) => Writable)(path, options);
  }

  // fs.ReadStream / fs.WriteStream open a file from (path, options), as createReadStream /
  // createWriteStream do. They're function constructors, like Node's: graceful-fs (webpack's
  // cache in Next.js) subclasses them the pre-class way, `fs.WriteStream.apply(this, arguments)`,
  // which a class refuses ("Class constructor cannot be invoked without 'new'"). `this` gets a
  // fresh stream's fields; the methods come from the prototype chain.
  const FsReadStream = function ReadStream(this: unknown, path: string | URL, options?: ReadStreamOptions) {
    if (!(this instanceof FsReadStream)) return new (FsReadStream as unknown as new (p: string | URL, o?: ReadStreamOptions) => Readable)(path, options);
    setupReadStream(this as Readable, path, options);
  };
  FsReadStream.prototype = Object.create(ReadStream.prototype, { constructor: { value: FsReadStream, writable: true, configurable: true } });
  Object.setPrototypeOf(FsReadStream, ReadStream);

  const FsWriteStream = function WriteStream(this: unknown, path: string | URL, options?: WriteStreamOptions) {
    if (!(this instanceof FsWriteStream)) return new (FsWriteStream as unknown as new (p: string | URL, o?: WriteStreamOptions) => Writable)(path, options);
    setupWriteStream(this as Writable, path, options);
  };
  FsWriteStream.prototype = Object.create(WriteStream.prototype, { constructor: { value: FsWriteStream, writable: true, configurable: true } });
  Object.setPrototypeOf(FsWriteStream, WriteStream);

  function setupReadStream(target: Readable, path: string | URL, options?: ReadStreamOptions): void {
    const abs = resolvePath(cwdNow(), path);
    const stream = Object.assign(target, Reflect.construct(Readable, [])) as Readable & { path: string };
    stream.path = typeof path === 'string' ? path : abs;

    queueMicrotask(() => {
      try {
        const data = vfs.readFile(abs);
        const start = options?.start ?? 0;
        const end = options?.end !== undefined ? options.end + 1 : data.length;
        const slice = data.subarray(start, end);

        if (options?.encoding) {
          stream.push(decode(slice));
        } else {
          // No encoding → emit raw bytes (Buffer), like Node. Decoding to a
          // string here corrupts binary files (wasm, images, fonts) served via
          // fs.createReadStream (e.g. Vite/sirv static serving).
          stream.push(Buffer.from(slice));
        }
        stream.push(null);
      } catch (e) {
        stream.emit('error', e);
      }
    });
  }

  // NOTE: createWriteStream works with mounted native filesystems via VFS delegation.
  // When the path is under a NativeFsProvider mount, vfs.writeFile() and vfs.appendFile()
  // delegate to the mount provider, which writes to the real host filesystem.
  function setupWriteStream(target: Writable, path: string | URL, options?: WriteStreamOptions): void {
    const abs = resolvePath(cwdNow(), path);
    const opts = typeof options === 'string' ? { encoding: options } : options;
    const append = (opts?.flags ?? 'w').includes('a');
    const toBytes = (c: unknown, enc?: string): Uint8Array =>
      typeof c === 'string' ? Buffer.from(c, (enc && enc !== 'buffer' ? enc : opts?.encoding) as BufferEncoding | undefined) : (c as Uint8Array);

    let openError: unknown = null;
    if (!append) {
      try { vfs.writeFile(abs, ''); } catch (e) { openError = e; }
    }

    // The file's bytes as written so far ('w'), or the bytes not yet appended ('a'). Small files
    // go to the VFS on every write, as Node hands each write to the OS. Past 1 MB they're
    // flushed every 50 ms and on end/close instead: writing the whole file on every chunk made a
    // large download quadratic (a 10 MB tarball arrives in hundreds of chunks).
    const chunks: Uint8Array[] = [];
    let size = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (chunks.length === 0 && append) return;
      const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
      if (append) {
        vfs.appendFile(abs, all);
        chunks.length = 0;
      } else {
        if (chunks.length > 1) { chunks.length = 0; chunks.push(all); }
        vfs.writeFile(abs, all);
      }
    };

    const stream = Object.assign(target, Reflect.construct(Writable, [{
      write(chunk: unknown, encoding: string, callback: (err?: Error | null) => void) {
        if (openError) return callback(openError as Error);
        const bytes = toBytes(chunk, encoding);
        chunks.push(bytes);
        size += bytes.length;
        stream.bytesWritten += bytes.length;
        try {
          if (size <= 1024 * 1024) flush();
          else timer ??= setTimeout(() => { try { flush(); } catch (e) { stream.destroy(e); } }, 50);
        } catch (e) {
          return callback(e as Error);
        }
        callback();
      },
      final(callback: (err?: Error | null) => void) {
        try { flush(); callback(); } catch (e) { callback(e as Error); }
      },
    }])) as Writable & { bytesWritten: number; path: string; pending: boolean; close(cb?: (err?: Error | null) => void): void };
    stream.bytesWritten = 0;
    stream.path = typeof path === 'string' ? path : abs;
    stream.pending = false;
    stream.close = (cb) => {
      if (cb) stream.once('close', () => cb(null));
      if (!stream.writableEnded) stream.end();
    };
    queueMicrotask(() => {
      if (openError) { stream.emit('error', openError); return; }
      stream.emit('open', 3);
      stream.emit('ready');
    });
  }

  // ─── Watch API ───

  function watch(filename: string | URL, optionsOrListener?: { persistent?: boolean; recursive?: boolean; encoding?: string } | ((eventType: string, filename: string) => void), listener?: (eventType: string, filename: string) => void): EventEmitter {
    const abs = resolvePath(cwdNow(), filename);
    const cb = typeof optionsOrListener === 'function' ? optionsOrListener : listener;
    const options = typeof optionsOrListener === 'object' && optionsOrListener !== null ? optionsOrListener : {};

    const watcher = new EventEmitter();

    // Scoped, per-path subscription on the VFS event bus.
    // Node semantics: eventType is 'change' (content modified) or 'rename'
    // (created / deleted / renamed); filename is relative to the watched path.
    const emit = (eventPath: string, type: string) => {
      const eventType = type === 'modify' ? 'change' : 'rename';
      let name: string;
      if (eventPath === abs) {
        name = basename(abs);
      } else {
        name = eventPath.slice(abs.length + 1);
        // Without { recursive: true }, only direct children are reported.
        if (!options.recursive && name.includes('/')) return;
      }
      if (cb) cb(eventType, name);
      watcher.emit('change', eventType, name);
    };

    const unsubscribe = vfs.watch(abs, (event) => {
      emit(event.path === abs || event.path.startsWith(abs + '/') ? event.path : event.oldPath!, event.type);
    });

    (watcher as unknown as Record<string, unknown>).close = () => {
      unsubscribe();
      watcher.emit('close');
    };

    return watcher;
  }

  // Stat-polling API (chokidar fallback) — event-driven here, no actual polling.
  const watchFileSubs = new Map<string, Map<(curr: unknown, prev: unknown) => void, () => void>>();

  function statOrZero(abs: string): ReturnType<typeof statSync> | { mtimeMs: number; size: number; ino: number; mtime: Date; ctimeMs: number; isFile(): boolean; isDirectory(): boolean } {
    try {
      return statSync(abs);
    } catch {
      return { mtimeMs: 0, size: 0, ino: 0, mtime: new Date(0), ctimeMs: 0, isFile: () => false, isDirectory: () => false };
    }
  }

  function watchFile(filename: string | URL, optionsOrListener?: { persistent?: boolean; interval?: number } | ((curr: unknown, prev: unknown) => void), listener?: (curr: unknown, prev: unknown) => void): EventEmitter {
    const abs = resolvePath(cwdNow(), filename);
    const cb = typeof optionsOrListener === 'function' ? optionsOrListener : listener;

    // Node returns a StatWatcher (EventEmitter with ref/unref/stop). Callers
    // store it and call .unref()/.stop() — e.g. Expo's FileNotifier does
    // `watchFile(...).unref()`, which crashed when we returned undefined.
    const watcher = new EventEmitter() as EventEmitter & {
      ref: () => unknown; unref: () => unknown; stop: () => void;
    };
    watcher.ref = () => watcher;
    watcher.unref = () => watcher;

    if (!cb) { watcher.stop = () => {}; return watcher; }

    let prev = statOrZero(abs);
    const unsubscribe = vfs.watch(abs, () => {
      const curr = statOrZero(abs);
      const p = prev;
      prev = curr;
      cb(curr, p);
      watcher.emit('change', curr, p);
    });

    let subs = watchFileSubs.get(abs);
    if (!subs) {
      subs = new Map();
      watchFileSubs.set(abs, subs);
    }
    subs.set(cb, unsubscribe);

    watcher.stop = () => {
      unsubscribe();
      subs!.delete(cb);
      if (subs!.size === 0) watchFileSubs.delete(abs);
    };
    return watcher;
  }

  function unwatchFile(filename: string | URL, listener?: (curr: unknown, prev: unknown) => void): void {
    const abs = resolvePath(cwdNow(), filename);
    const subs = watchFileSubs.get(abs);
    if (!subs) return;
    if (listener) {
      subs.get(listener)?.();
      subs.delete(listener);
    } else {
      for (const unsub of subs.values()) unsub();
      subs.clear();
    }
    if (subs.size === 0) watchFileSubs.delete(abs);
  }

  // ─── Promises API ───

  const promises = {
    readFile: async (path: string | URL, options?: string | { encoding?: string }) => readFileSync(path, options),
    writeFile: async (path: string | URL, data: unknown) => writeFileSync(path, await drainWriteData(data)),
    appendFile: async (path: string | URL, data: unknown) => appendFileSync(path, await drainWriteData(data)),
    stat: async (path: string | URL, options?: { bigint?: boolean }) => statSync(path, options),
    lstat: async (path: string | URL, options?: { bigint?: boolean }) => lstatSync(path, options),
    symlink: async (target: string | URL, path: string | URL, _type?: string) => symlinkSync(target, path),
    readlink: async (path: string | URL) => readlinkSync(path),
    mkdir: async (path: string | URL, options?: { recursive?: boolean }) => { mkdirSync(path, options); },
    mkdtemp: async (prefix: string) => mkdtempSync(prefix),
    readdir: async (path: string | URL, options?: { encoding?: string; withFileTypes?: boolean }) => readdirSync(path, options),
    opendir: async (path: string | URL, options?: unknown) => opendirSync(path, options),
    unlink: async (path: string | URL) => unlinkSync(path),
    rmdir: async (path: string | URL, options?: { recursive?: boolean }) => rmdirSync(path, options),
    rename: async (oldPath: string | URL, newPath: string | URL) => renameSync(oldPath, newPath),
    copyFile: async (src: string | URL, dest: string | URL) => copyFileSync(src, dest),
    access: async (path: string | URL, mode?: number) => accessSync(path, mode),
    realpath: async (path: string | URL) => realpathSync(path),
    truncate: async (path: string | URL, len?: number) => truncateSync(path, len),
    chmod: async (path: string | URL, mode: number | string) => chmodSync(path, mode),
    lchmod: async (path: string | URL, mode: number | string) => chmodSync(path, mode),
    utimes: async (path: string | URL, atime: unknown, mtime: unknown) => utimesSync(path, atime, mtime),
    lutimes: async (path: string | URL, atime: unknown, mtime: unknown) => utimesSync(path, atime, mtime),
    chown: async (_path: string | URL, _uid: number, _gid: number) => {},
    open: async (path: string | URL, flags?: string | number, mode?: number) => {
      const fd = openSync(path, flags, mode);
      return withDispose({
        fd,
        close: async () => closeSync(fd),
        read: async (buffer: Uint8Array, offset: number, length: number, position: number | null) => ({
          bytesRead: readSync(fd, buffer, offset, length, position),
          buffer,
        }),
        write: async (data: Uint8Array | string) => ({
          bytesWritten: writeSync(fd, data),
        }),
        stat: async (options?: { bigint?: boolean }) => fstatSync(fd, options),
        truncate: async (len?: number) => ftruncateSync(fd, len),
        chmod: async (mode: number | string) => fchmodSync(fd, mode),
        utimes: async (atime: unknown, mtime: unknown) => futimesSync(fd, atime, mtime),
        chown: async (_uid: number, _gid: number) => {},
        sync: async () => {},
        datasync: async () => {},
        writeFile: async (data: Uint8Array | string) => { writeSync(fd, data); },
        readFile: async (options?: string | { encoding?: string }) => {
          const entry = getFd(fd);
          return readFileSync(entry.path, options);
        },
      }, () => { if (fdTable.get(fd)?.closed === false) closeSync(fd); });
    },
    rm: async (path: string | URL, options?: { recursive?: boolean; force?: boolean }) => {
      const abs = resolvePath(cwdNow(), path);
      try {
        const s = vfs.stat(abs);
        if (s.type === 'directory') {
          if (options?.recursive) {
            vfs.rmdirRecursive(abs);
          } else {
            vfs.rmdir(abs);
          }
        } else {
          vfs.unlink(abs);
        }
      } catch (e) {
        if (options?.force && e instanceof VFSError && e.code === 'ENOENT') return;
        throw e;
      }
    },
  };

  // ─── Constants ───

  const constants = {
    F_OK: 0,
    R_OK: 4,
    W_OK: 2,
    X_OK: 1,
    O_RDONLY,
    O_WRONLY,
    O_RDWR,
    O_CREAT,
    O_TRUNC,
    O_APPEND,
    COPYFILE_EXCL: 1,
    COPYFILE_FICLONE: 2,
    COPYFILE_FICLONE_FORCE: 4,
  };

  const api = {
    // Sync
    opendirSync,
    opendir,
    readFileSync,
    writeFileSync,
    appendFileSync,
    existsSync,
    statSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    unlinkSync,
    rmdirSync,
    rmSync,
    renameSync,
    copyFileSync,
    chmodSync,
    chownSync,
    fchmodSync,
    lchmodSync,
    fchownSync,
    lchownSync,
    utimesSync,
    futimesSync,
    lutimesSync,
    accessSync,
    realpathSync,
    truncateSync,
    openSync,
    closeSync,
    readSync,
    writeSync,
    fstatSync,
    ftruncateSync,
    fsyncSync,
    fdatasyncSync,
    symlinkSync,
    linkSync,
    readlinkSync,
    // Callback
    readFile,
    writeFile,
    stat,
    lstat,
    mkdir,
    mkdtemp,
    readdir,
    unlink,
    rename,
    rm: (path: string | URL, optsOrCb: unknown, maybeCb?: (err: Error | null) => void) => {
      const cb = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as (err: Error | null) => void;
      try { rmSync(path, typeof optsOrCb === 'object' ? (optsOrCb as { recursive?: boolean; force?: boolean }) : undefined); cb(null); } catch (e) { cb(e as Error); }
    },
    access,
    exists,
    open,
    close,
    read,
    write,
    fstat,
    realpath,
    chmod: (path: string | URL, mode: number | string, cb: (err: Error | null) => void) => {
      queueMicrotask(() => { try { chmodSync(path, mode); cb(null); } catch (e) { cb(e as Error); } });
    },
    lchmod: (path: string | URL, mode: number | string, cb: (err: Error | null) => void) => {
      queueMicrotask(() => { try { chmodSync(path, mode); cb(null); } catch (e) { cb(e as Error); } });
    },
    fchmod: (fd: number, mode: number | string, cb: (err: Error | null) => void) => {
      queueMicrotask(() => { try { fchmodSync(fd, mode); cb(null); } catch (e) { cb(e as Error); } });
    },
    symlink: (target: string | URL, path: string | URL, typeOrCb: unknown, cb?: (err: Error | null) => void) => {
      const done = (typeof typeOrCb === 'function' ? typeOrCb : cb) as (err: Error | null) => void;
      queueMicrotask(() => { try { symlinkSync(target, path); done(null); } catch (e) { done(e as Error); } });
    },
    readlink: (path: string | URL, optOrCb: unknown, cb?: Callback<string>) => {
      const done = (typeof optOrCb === 'function' ? optOrCb : cb) as Callback<string>;
      wrapCallback(() => readlinkSync(path), done);
    },
    utimes: (path: string | URL, atime: unknown, mtime: unknown, cb: (err: Error | null) => void) => {
      try { utimesSync(path, atime, mtime); cb(null); } catch (e) { cb(e as Error); }
    },
    futimes: (fd: number, atime: unknown, mtime: unknown, cb: (err: Error | null) => void) => {
      try { futimesSync(fd, atime, mtime); cb(null); } catch (e) { cb(e as Error); }
    },
    // Streams
    createReadStream,
    createWriteStream,
    ReadStream: FsReadStream,
    WriteStream: FsWriteStream,
    // Watch
    watch,
    watchFile,
    unwatchFile,
    // Promises
    promises,
    // Constants
    constants,
  };
  // Node's callback API, for every function that only had a Sync form here (graceful-fs and
  // proper-lockfile call fs.rmdir(path, cb); Claude Code's lock cleanup threw "rmdir is not a
  // function"). The last argument is the callback; the Sync form gets the rest.
  const record = api as unknown as Record<string, unknown>;
  for (const name of CALLBACK_FUNCTIONS) {
    const sync = record[`${name}Sync`];
    if (typeof record[name] === 'function' || typeof sync !== 'function') continue;
    record[name] = (...args: unknown[]) => {
      const cb = typeof args[args.length - 1] === 'function' ? (args.pop() as (err: unknown, value?: unknown) => void) : undefined;
      queueMicrotask(() => {
        let value: unknown;
        try { value = (sync as (...a: unknown[]) => unknown)(...args); } catch (e) { cb?.(e); return; }
        cb?.(null, value);
      });
    };
  }
  fdFiles.set(api, (fd) => {
    const entry = fdTable.get(fd);
    return entry && !entry.closed ? entry.path : null;
  });
  return api;
}
