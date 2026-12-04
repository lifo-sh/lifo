/**
 * The box's files as a file system the guest mounts over 9p, so a Nix program reads and writes
 * the same files Lifo's own commands do.
 *
 * The guest runs the program with this mount as its root (see guest.ts), so absolute paths, the
 * working directory, HOME and /tmp are all the box's. Next to the box's own files the guest sees:
 *
 *  - empty directories at /nix, /proc, /dev and /sys, where it mounts the store and its own
 *    proc, devices and sysfs (the box's /proc and /dev are Lifo's and stay hidden);
 *  - /bin/sh and /usr/bin/env, as links to the guest's busybox, unless the box has its own: the two
 *    paths scripts name in a #! line, and the only two a NixOS system keeps outside /nix;
 *  - /etc/passwd, /etc/group and (with a network) /etc/resolv.conf, unless the box has them.
 *
 * Programs run as root in the guest, so every file is shown as root's. Lifo's VFS reads and
 * writes whole files, so a file opened for writing collects the guest's writes in a buffer that is
 * written back to the box when the file is closed or synced, and otherwise a moment after the
 * last write.
 */

import type { VFS } from '@lifo-sh/core';
import type { Fs, FsAttr, FsDirEntry, FsFile, FsOpenFlags, FsSetAttr } from 'unkernel';

export interface BoxFsOptions {
  /** Directories shown empty, over whatever the box has there: where the guest mounts its own. */
  mountPoints?: string[];
  /** Read-only files shown where the box has none. */
  files?: Record<string, string>;
  /** Symlinks shown where the box has nothing. */
  links?: Record<string, string>;
}

const FLUSH_DELAY_MS = 50;
const encoder = new TextEncoder();

function err(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: ${path}`), { code });
}

function parentOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** VFS errors carry Node-style codes (ENOENT, ...), which the 9p server answers with as they are. */
function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e && typeof (e as { code?: unknown }).code === 'string') throw e;
    throw err('EIO', String((e as Error)?.message ?? e));
  }
}

type FileType = 'file' | 'dir' | 'symlink';
const typeOf = (t: string): FileType => (t === 'directory' ? 'dir' : t === 'symlink' ? 'symlink' : 'file');

class BoxFile implements FsFile {
  private buf: Uint8Array | null = null;
  private len = 0;
  /** The box's bytes, read once at the first read of a file that is not being written. */
  private snap: Uint8Array | null = null;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Set when the guest removed the name while the file was open: its writes then go nowhere. */
  unlinked = false;

  constructor(
    private fs: BoxFs,
    public path: string,
  ) {}

  private load(): void {
    if (this.buf) return;
    const data = this.snap ?? guard(() => this.fs.vfs.readFile(this.path));
    this.snap = null;
    this.buf = new Uint8Array(Math.max(data.byteLength, 4096));
    this.buf.set(data);
    this.len = data.byteLength;
  }

  read(offset: number, length: number): Uint8Array {
    if (!this.buf) {
      this.snap ??= guard(() => this.fs.vfs.readFile(this.path));
      return this.snap.slice(offset, offset + length);
    }
    return this.buf.slice(Math.min(offset, this.len), Math.min(offset + length, this.len));
  }

  private ensure(size: number): void {
    this.load();
    if (size <= this.buf!.byteLength) return;
    const next = new Uint8Array(Math.max(size, this.buf!.byteLength * 2));
    next.set(this.buf!.subarray(0, this.len));
    this.buf = next;
  }

  write(offset: number, data: Uint8Array): number {
    this.ensure(offset + data.byteLength);
    if (offset > this.len) this.buf!.fill(0, this.len, offset);
    this.buf!.set(data, offset);
    this.len = Math.max(this.len, offset + data.byteLength);
    this.markDirty();
    return data.byteLength;
  }

  truncate(size: number): void {
    this.ensure(size);
    if (size > this.len) this.buf!.fill(0, this.len, size);
    this.len = size;
    this.markDirty();
  }

  private markDirty(): void {
    this.dirty = true;
    this.fs.dirty.add(this);
    if (!this.timer) this.timer = setTimeout(() => this.flush(), FLUSH_DELAY_MS);
  }

  isDirty(): boolean {
    return this.dirty;
  }

  size(): number {
    return this.len;
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty) return;
    this.dirty = false;
    this.fs.dirty.delete(this);
    if (this.unlinked) return;
    const bytes = this.buf!.slice(0, this.len);
    guard(() => this.fs.vfs.writeFile(this.path, bytes));
  }

  getattr(): FsAttr {
    const attr = this.fs.getattr(this.path, true);
    return this.dirty ? { ...attr, size: this.len, mtimeMs: Date.now() } : attr;
  }

  setattr(attr: FsSetAttr): void {
    if (attr.size !== undefined) this.truncate(attr.size);
    this.fs.setattr(this.path, { ...attr, size: undefined });
  }

  fsync(): void {
    this.flush();
  }

  close(): void {
    this.flush();
    this.fs.closed(this);
  }
}

export class BoxFs implements Fs {
  readonly dirty = new Set<BoxFile>();
  private handles = new Set<BoxFile>();
  private mounts: Set<string>;
  private files: Map<string, Uint8Array>;
  private links: Map<string, string>;
  /** Directories that hold a shown file or link, and may not exist in the box. */
  private shownDirs = new Map<string, Set<string>>();

  constructor(
    readonly vfs: VFS,
    opts: BoxFsOptions = {},
  ) {
    this.mounts = new Set(opts.mountPoints ?? []);
    this.files = new Map(Object.entries(opts.files ?? {}).map(([p, c]) => [p, encoder.encode(c)]));
    this.links = new Map(Object.entries(opts.links ?? {}));
    for (const p of [...this.mounts, ...this.files.keys(), ...this.links.keys()]) {
      for (let child = p, dir = parentOf(p); ; child = dir, dir = parentOf(dir)) {
        if (!this.shownDirs.has(dir)) this.shownDirs.set(dir, new Set());
        this.shownDirs.get(dir)!.add(nameOf(child));
        if (dir === '/') break;
      }
    }
  }

  /** Write back open files with pending writes under `path` (all of them for "/"). */
  private settle(path: string): void {
    for (const f of [...this.dirty]) {
      if (f.path === path || path === '/' || f.path.startsWith(`${path}/`)) f.flush();
    }
  }

  /** Write back every pending write (before the run's result is reported). */
  flushAll(): void {
    this.settle('/');
  }

  closed(f: BoxFile): void {
    this.handles.delete(f);
  }

  private inBox(path: string): boolean {
    try {
      this.vfs.lstat(path);
      return true;
    } catch {
      return false;
    }
  }

  private shown(path: string): FsAttr | null {
    if (this.mounts.has(path)) return { type: 'dir', mode: 0o755, size: 4096, uid: 0, gid: 0 };
    if (this.inBox(path)) return null;
    const file = this.files.get(path);
    if (file) return { type: 'file', mode: 0o644, size: file.byteLength, uid: 0, gid: 0, mtimeMs: 0 };
    const link = this.links.get(path);
    if (link !== undefined) return { type: 'symlink', mode: 0o777, size: encoder.encode(link).byteLength, uid: 0, gid: 0, mtimeMs: 0 };
    if (this.shownDirs.has(path)) return { type: 'dir', mode: 0o755, size: 4096, uid: 0, gid: 0 };
    return null;
  }

  /** Whether `path` is under one of the mount points (hidden from the box's side). */
  private underMount(path: string): boolean {
    for (const m of this.mounts) if (path.startsWith(`${m}/`)) return true;
    return false;
  }

  getattr(path: string, _fromFile = false): FsAttr {
    if (this.underMount(path)) throw err('ENOENT', path);
    const shown = this.shown(path);
    if (shown) return shown;
    if (!_fromFile) this.settle(path);
    const st = guard(() => this.vfs.lstat(path));
    const type = typeOf(st.type);
    return {
      type,
      mode: (st.mode ?? (type === 'dir' ? 0o755 : 0o644)) & 0o7777,
      size: type === 'dir' ? 4096 : st.size,
      uid: 0,
      gid: 0,
      mtimeMs: st.mtime,
      ctimeMs: st.ctime ?? st.mtime,
      atimeMs: st.mtime,
    };
  }

  readdir(path: string): FsDirEntry[] {
    if (this.mounts.has(path)) return [];
    if (this.underMount(path)) throw err('ENOENT', path);
    this.settle(path);
    const entries = new Map<string, FsDirEntry>();
    if (this.inBox(path)) {
      for (const d of guard(() => this.vfs.readdir(path))) {
        entries.set(d.name, { name: d.name, type: typeOf(d.type) });
      }
    } else if (!this.shownDirs.has(path)) {
      throw err('ENOENT', path);
    }
    for (const name of this.shownDirs.get(path) ?? []) {
      const full = path === '/' ? `/${name}` : `${path}/${name}`;
      const attr = this.mounts.has(full) ? null : entries.has(name) ? null : this.shown(full);
      if (this.mounts.has(full)) entries.set(name, { name, type: 'dir' });
      else if (attr) entries.set(name, { name, type: attr.type });
    }
    return [...entries.values()];
  }

  readlink(path: string): string {
    if (!this.inBox(path) && this.links.has(path)) return this.links.get(path)!;
    return guard(() => this.vfs.readlink(path));
  }

  open(path: string, flags: FsOpenFlags): FsFile {
    if (!this.inBox(path)) {
      const file = this.files.get(path);
      if (file) {
        if (flags.write) throw err('EROFS', path);
        return { read: (o, l) => file.slice(o, o + l), getattr: () => this.shown(path)! };
      }
    }
    this.settle(path);
    const st = guard(() => this.vfs.stat(path));
    if (st.type === 'directory') throw err('EISDIR', path);
    const f = new BoxFile(this, path);
    if (flags.truncate) f.truncate(0);
    this.handles.add(f);
    return f;
  }

  create(path: string, mode: number): FsFile {
    if (this.inBox(path)) throw err('EEXIST', path);
    guard(() => this.vfs.writeFile(path, new Uint8Array(0)));
    guard(() => this.vfs.chmod(path, mode & 0o7777));
    const f = new BoxFile(this, path);
    this.handles.add(f);
    return f;
  }

  mkdir(path: string, mode: number): void {
    if (this.inBox(path)) throw err('EEXIST', path);
    guard(() => this.vfs.mkdir(path));
    guard(() => this.vfs.chmod(path, mode & 0o7777));
  }

  symlink(path: string, target: string): void {
    guard(() => this.vfs.symlink(target, path));
  }

  remove(path: string, dir: boolean): void {
    this.settle(path);
    if (dir) {
      guard(() => this.vfs.rmdir(path));
    } else {
      guard(() => this.vfs.unlink(path));
      for (const f of this.handles) if (f.path === path) f.unlinked = true;
    }
  }

  rename(from: string, to: string): void {
    this.settle(from);
    this.settle(to);
    const src = guard(() => this.vfs.lstat(from));
    if (this.inBox(to)) {
      const dst = this.vfs.lstat(to);
      if (dst.type === 'directory') {
        if (src.type !== 'directory') throw err('EISDIR', to);
        if (this.vfs.readdir(to).length) throw err('ENOTEMPTY', to);
        guard(() => this.vfs.rmdir(to));
      } else if (src.type === 'directory') {
        throw err('ENOTDIR', to);
      }
    }
    guard(() => this.vfs.rename(from, to));
    for (const f of this.handles) {
      if (f.path === from) f.path = to;
      else if (f.path.startsWith(`${from}/`)) f.path = to + f.path.slice(from.length);
    }
  }

  setattr(path: string, attr: FsSetAttr): void {
    if (attr.size !== undefined) {
      this.settle(path);
      const data = guard(() => this.vfs.readFile(path));
      const next = new Uint8Array(attr.size);
      next.set(data.subarray(0, Math.min(data.byteLength, attr.size)));
      guard(() => this.vfs.writeFile(path, next));
    }
    if (attr.mode !== undefined) guard(() => this.vfs.chmod(path, attr.mode! & 0o7777));
    if (attr.mtimeMs !== undefined) guard(() => this.vfs.utimes(path, attr.atimeMs ?? attr.mtimeMs!, attr.mtimeMs!));
  }

  statfs() {
    return { bsize: 4096, blocks: 1 << 24, bfree: 1 << 23, files: 1 << 20, ffree: 1 << 19 };
  }
}
