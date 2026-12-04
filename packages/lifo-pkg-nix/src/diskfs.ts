/**
 * A disk image the host holds (an unkernel BlockDevice: a file, an image read over HTTP, a disk
 * kept in IndexedDB) shown to the guest as one file in a 9p file system, which the guest then
 * mounts: an erofs image directly, an ext4 image through a loop device.
 *
 * unkernel attaches block devices only at boot, and the guest here boots once per thread with no
 * disks (for Nix). Serving the images as files lets a distro be added to the running guest the
 * first time someone uses it, and taken away again (`alpine --reset`).
 *
 * The guest's loop driver reads and writes whole blocks; anything unaligned (a tool that probes
 * a few bytes) is widened to 4 KiB and, for a write, read first.
 */

import type { BlockDevice, Fs, FsAttr, FsFile } from 'unkernel';

const ALIGN = 4096;

function enoent(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
}

export interface DiskFsStats {
  reads: number;
  readBytes: number;
  writes: number;
  writeBytes: number;
  flushes: number;
}

export class DiskFs implements Fs {
  readonly stats: DiskFsStats = { reads: 0, readBytes: 0, writes: 0, writeBytes: 0, flushes: 0 };

  constructor(
    /** The file's name in the mount's root directory. */
    readonly name: string,
    readonly dev: BlockDevice,
    readonly readOnly = !!dev.readOnly,
  ) {}

  private attr(): FsAttr {
    // A constant version: only the guest writes the file, through this mount, so its page cache
    // stays right.
    return { type: 'file', mode: this.readOnly ? 0o444 : 0o644, size: this.dev.size, uid: 0, gid: 0, mtimeMs: 0, version: 1 };
  }

  getattr(path: string): FsAttr {
    if (path === '/') return { type: 'dir', mode: 0o755, uid: 0, gid: 0, mtimeMs: 0 };
    if (path === `/${this.name}`) return this.attr();
    throw enoent(path);
  }

  readdir(path: string) {
    if (path !== '/') throw enoent(path);
    return [{ name: this.name, type: 'file' as const }];
  }

  /** Bytes [off, off + len) of the disk, read in aligned pieces. */
  private async readRange(off: number, len: number): Promise<Uint8Array> {
    const size = this.dev.size;
    len = Math.max(0, Math.min(len, size - off));
    if (!len) return new Uint8Array(0);
    const start = off - (off % ALIGN);
    const end = Math.min(size, Math.ceil((off + len) / ALIGN) * ALIGN);
    const buf = new Uint8Array(end - start);
    await this.dev.read(start, [buf]);
    this.stats.reads++;
    this.stats.readBytes += buf.byteLength;
    return start === off && buf.byteLength === len ? buf : buf.slice(off - start, off - start + len);
  }

  private async writeRange(off: number, data: Uint8Array): Promise<number> {
    const len = Math.min(data.byteLength, this.dev.size - off);
    if (len <= 0) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    if (len < data.byteLength) data = data.subarray(0, len);
    if (off % ALIGN === 0 && len % ALIGN === 0) {
      await this.dev.write(off, [data]);
    } else {
      const start = off - (off % ALIGN);
      const end = Math.min(this.dev.size, Math.ceil((off + len) / ALIGN) * ALIGN);
      const buf = new Uint8Array(end - start);
      await this.dev.read(start, [buf]);
      buf.set(data, off - start);
      await this.dev.write(start, [buf]);
    }
    this.stats.writes++;
    this.stats.writeBytes += len;
    return len;
  }

  open(path: string, flags: { write: boolean }): FsFile {
    if (path !== `/${this.name}`) throw enoent(path);
    if (flags.write && this.readOnly) throw Object.assign(new Error(`EROFS: ${path}`), { code: 'EROFS' });
    const file: FsFile = {
      read: (off, len) => this.readRange(off, len),
      getattr: () => this.attr(),
      fsync: async () => {
        this.stats.flushes++;
        await this.dev.flush?.();
      },
    };
    if (!this.readOnly) file.write = (off, data) => this.writeRange(off, data);
    return file;
  }

  statfs() {
    return { bsize: ALIGN, blocks: Math.ceil(this.dev.size / ALIGN), bfree: 0, files: 1, ffree: 0 };
  }
}
