/**
 * The Nix store the guest sees at /nix: store paths fetched from a binary cache (cache.nixos.org),
 * checked, and served to the guest as a read-only file system over 9p.
 *
 * A closure is walked from narinfos first, each one's signature checked against the trusted keys,
 * so the guest's /nix/store lists every path of it at once. NARs then download in the background,
 * a few at a time; a guest lookup inside a path that has not arrived waits for that path (and moves
 * it ahead of the queue). Each NAR is checked against the signed NarSize and NarHash before
 * anything reads it, and kept in memory as one buffer: its files are views into it.
 */

import type { Fs, FsAttr, FsDirEntry, FsFile } from 'unkernel';
import type { ByteCache } from './cache.js';
import { decompressNar } from './decompress.js';
import { CACHE_NIXOS_ORG_KEY, narHashOf, verifySignatures } from './hash.js';
import { lookupNar, parseNar, type NarNode } from './nar.js';
import { digestOf, fingerprint, parseNarInfo, type NarInfo } from './narinfo.js';

export const DEFAULT_SUBSTITUTER = 'https://cache.nixos.org';
/** Where unkernel's busybox is bound inside the store, for /bin/sh and /usr/bin/env in a box. */
export const HELPER_BIN = '/nix/var/lifo/bin';

const NARINFO_CONCURRENCY = 20;
const NAR_CONCURRENCY = 6;
/** Nix gives every store file a modification time of one second past the epoch. */
const STORE_MTIME_MS = 1000;

export interface StoreEvent {
  type: 'download' | 'cached';
  info: NarInfo;
  bytes: number;
  ms: number;
}

export interface StoreOptions {
  cache: ByteCache;
  substituter?: string;
  trustedKeys?: string[];
  onEvent?: (e: StoreEvent) => void;
}

interface Loaded {
  root: NarNode;
  bytes: Uint8Array;
}

interface PathState {
  info: NarInfo;
  loaded?: Loaded;
  loading?: Promise<Loaded>;
}

export class NixStore {
  readonly substituter: string;
  private trustedKeys: string[];
  private cache: ByteCache;
  private paths = new Map<string, PathState>();
  private infos = new Map<string, Promise<NarInfo>>();
  private queue: string[] = [];
  private active = 0;
  onEvent?: (e: StoreEvent) => void;
  /** Compressed bytes downloaded, and NARs read from the cache, since the store was made. */
  readonly stats = { downloadedBytes: 0, downloadedPaths: 0, cachedPaths: 0 };

  constructor(opts: StoreOptions) {
    this.cache = opts.cache;
    this.substituter = (opts.substituter ?? DEFAULT_SUBSTITUTER).replace(/\/$/, '');
    this.trustedKeys = opts.trustedKeys ?? [CACHE_NIXOS_ORG_KEY];
    this.onEvent = opts.onEvent;
  }

  /** The narinfo of a digest, from the cache or the substituter, signature checked. */
  narinfo(digest: string): Promise<NarInfo> {
    let p = this.infos.get(digest);
    if (p) return p;
    p = (async () => {
      const key = `narinfo/${digest}.narinfo`;
      let text: string | null = null;
      const cached = await this.cache.get(key);
      if (cached) text = new TextDecoder().decode(cached);
      let fetched = false;
      if (!text) {
        const res = await fetch(`${this.substituter}/${digest}.narinfo`);
        if (res.status === 404) throw new Error(`path with digest ${digest} is not in ${this.substituter}`);
        if (!res.ok) throw new Error(`${this.substituter}/${digest}.narinfo answered ${res.status}`);
        text = await res.text();
        fetched = true;
      }
      const info = parseNarInfo(text);
      if (info.digest !== digest) throw new Error(`${digest}.narinfo describes ${info.storePath}`);
      if (!(await verifySignatures(fingerprint(info), info.sigs, this.trustedKeys))) {
        throw new Error(`${info.storePath} is not signed by a trusted key (${this.trustedKeys.map((k) => k.split(':')[0]).join(', ')})`);
      }
      if (fetched) await this.cache.put(key, new TextEncoder().encode(text));
      return info;
    })();
    this.infos.set(digest, p);
    p.catch(() => this.infos.delete(digest));
    return p;
  }

  /** The runtime closure of `digests`: their narinfos and those of everything they reference. */
  async closure(digests: string[]): Promise<NarInfo[]> {
    const seen = new Map<string, NarInfo>();
    const enqueued = new Set(digests);
    let frontier = [...enqueued];
    while (frontier.length) {
      const next: string[] = [];
      for (let i = 0; i < frontier.length; i += NARINFO_CONCURRENCY) {
        const batch = frontier.slice(i, i + NARINFO_CONCURRENCY);
        const infos = await Promise.all(batch.map((d) => this.narinfo(d)));
        for (const info of infos) {
          seen.set(info.digest, info);
          for (const ref of info.references) {
            const d = digestOf(ref);
            if (!enqueued.has(d)) {
              enqueued.add(d);
              next.push(d);
            }
          }
        }
      }
      frontier = next;
    }
    return [...seen.values()];
  }

  /** Make paths visible in /nix/store (their NARs download when asked for, or by prefetch()). */
  add(infos: NarInfo[]): void {
    for (const info of infos) if (!this.paths.has(info.basename)) this.paths.set(info.basename, { info });
  }

  has(basename: string): boolean {
    return this.paths.has(basename);
  }

  isLoaded(basename: string): boolean {
    return !!this.paths.get(basename)?.loaded;
  }

  /** Start downloading `basenames` in the background, a few at a time, in the order given. */
  prefetch(basenames: string[]): void {
    for (const b of basenames) {
      const s = this.paths.get(b);
      if (s && !s.loaded && !s.loading && !this.queue.includes(b)) this.queue.push(b);
    }
    this.pump();
  }

  private pump(): void {
    while (this.active < NAR_CONCURRENCY && this.queue.length) {
      const b = this.queue.shift()!;
      const s = this.paths.get(b);
      if (!s || s.loaded || s.loading) continue;
      this.active++;
      this.load(b)
        .catch(() => {
          // A failed background download is tried again when the guest asks for the path.
        })
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  /** A path's archive, downloading it now if it has not arrived. */
  load(basename: string): Promise<Loaded> {
    const s = this.paths.get(basename);
    if (!s) return Promise.reject(new Error(`${basename} is not in the store`));
    if (s.loaded) return Promise.resolve(s.loaded);
    if (s.loading) return s.loading;
    const p = this.fetchNar(s.info).then(
      (loaded) => {
        s.loaded = loaded;
        s.loading = undefined;
        return loaded;
      },
      (err) => {
        s.loading = undefined;
        throw err;
      },
    );
    s.loading = p;
    return p;
  }

  private async fetchNar(info: NarInfo): Promise<Loaded> {
    const t0 = Date.now();
    const hashKey = info.narHash.replace(/^sha256:/, '');
    const decompressedKey = `nar/${hashKey}.nar`;
    const compressedKey = `nar/${info.url.split('/').pop()}`;
    if (this.cache.decompressed) {
      const nar = await this.cache.get(decompressedKey);
      // Checked when written; the size catches a file that was cut short since.
      if (nar && nar.byteLength === info.narSize) {
        this.stats.cachedPaths++;
        this.onEvent?.({ type: 'cached', info, bytes: nar.byteLength, ms: Date.now() - t0 });
        return { root: parseNar(nar), bytes: nar };
      }
    } else {
      const z = await this.cache.get(compressedKey);
      if (z) {
        const nar = await this.unpack(info, z).catch(() => null);
        if (nar) {
          this.stats.cachedPaths++;
          this.onEvent?.({ type: 'cached', info, bytes: z.byteLength, ms: Date.now() - t0 });
          return { root: parseNar(nar), bytes: nar };
        }
      }
    }
    const url = `${this.substituter}/${info.url}`;
    // One more try for a download that failed or arrived damaged.
    let z: Uint8Array;
    let nar: Uint8Array;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url} answered ${res.status}`);
        z = new Uint8Array(await res.arrayBuffer());
        nar = await this.unpack(info, z);
        break;
      } catch (e) {
        if (attempt >= 2) throw e;
      }
    }
    this.stats.downloadedBytes += z.byteLength;
    this.stats.downloadedPaths++;
    if (this.cache.decompressed) await this.cache.put(decompressedKey, nar);
    else await this.cache.put(compressedKey, z);
    this.onEvent?.({ type: 'download', info, bytes: z.byteLength, ms: Date.now() - t0 });
    return { root: parseNar(nar), bytes: nar };
  }

  /** Decompress and check against what the cache signed: NarSize, then NarHash. */
  private async unpack(info: NarInfo, z: Uint8Array): Promise<Uint8Array> {
    const nar = await decompressNar(z, info.compression, info.narSize);
    if (info.narSize && nar.byteLength !== info.narSize) {
      throw new Error(`${info.storePath}: unpacked to ${nar.byteLength} bytes, the narinfo says ${info.narSize}`);
    }
    if ((await narHashOf(nar)) !== info.narHash) throw new Error(`${info.storePath}: the NAR does not match its NarHash`);
    return nar;
  }

  /** The node at `rel` inside a path (loading it), or null. */
  async node(basename: string, rel: string): Promise<{ node: NarNode; bytes: Uint8Array } | null> {
    const { root, bytes } = await this.load(basename);
    const node = lookupNar(root, rel);
    return node ? { node, bytes } : null;
  }

  /** The /nix file system the guest mounts (read-only). */
  fs(): Fs {
    return new StoreFs(this, this.paths);
  }
}

function enoent(path: string): Error {
  return Object.assign(new Error(`${path}: no such file or directory`), { code: 'ENOENT' });
}

function attrOf(node: NarNode): FsAttr {
  const times = { mtimeMs: STORE_MTIME_MS, atimeMs: STORE_MTIME_MS, ctimeMs: STORE_MTIME_MS, uid: 0, gid: 0 };
  if (node.type === 'directory') return { type: 'dir', mode: 0o555, size: 4096, nlink: 2, ...times };
  if (node.type === 'symlink') return { type: 'symlink', mode: 0o777, size: new TextEncoder().encode(node.target).length, ...times };
  return { type: 'file', mode: node.executable ? 0o555 : 0o444, size: node.size, nlink: 1, ...times };
}

const DIR: FsAttr = { type: 'dir', mode: 0o555, size: 4096, nlink: 2, mtimeMs: STORE_MTIME_MS, atimeMs: STORE_MTIME_MS, ctimeMs: STORE_MTIME_MS, uid: 0, gid: 0 };

/** Directories that exist outside the store paths: /, /store, and the helper mount point. */
const FIXED: Record<string, string[]> = { '/': ['store', 'var'], '/var': ['lifo'], '/var/lifo': ['bin'], '/var/lifo/bin': [] };

class StoreFs implements Fs {
  constructor(
    private store: NixStore,
    private paths: Map<string, PathState>,
  ) {}

  private split(path: string): { base: string; rel: string } | null {
    if (!path.startsWith('/store/')) return null;
    const rest = path.slice('/store/'.length);
    const slash = rest.indexOf('/');
    return slash < 0 ? { base: rest, rel: '' } : { base: rest.slice(0, slash), rel: rest.slice(slash + 1) };
  }

  private async find(path: string): Promise<{ node: NarNode; bytes: Uint8Array }> {
    const p = this.split(path);
    if (!p || !this.paths.has(p.base)) throw enoent(path);
    const found = await this.store.node(p.base, p.rel).catch((err) => {
      throw Object.assign(new Error(`${p.base}: ${(err as Error).message}`), { code: 'EIO' });
    });
    if (!found) throw enoent(path);
    return found;
  }

  async getattr(path: string): Promise<FsAttr> {
    if (path in FIXED) return DIR;
    if (path === '/store') return { ...DIR, mode: 0o1775 };
    return attrOf((await this.find(path)).node);
  }

  async readdir(path: string): Promise<FsDirEntry[]> {
    if (path in FIXED) return FIXED[path].map((name) => ({ name, type: 'dir' as const }));
    if (path === '/store') {
      return [...this.paths].map(([name, s]) => ({
        name,
        type: s.loaded ? attrOf(s.loaded.root).type : ('dir' as const),
      }));
    }
    const { node } = await this.find(path);
    if (node.type !== 'directory') throw Object.assign(new Error(path), { code: 'ENOTDIR' });
    return [...node.entries].map(([name, n]) => ({ name, type: attrOf(n).type }));
  }

  async readlink(path: string): Promise<string> {
    const { node } = await this.find(path);
    if (node.type !== 'symlink') throw Object.assign(new Error(path), { code: 'EINVAL' });
    return node.target;
  }

  async open(path: string): Promise<FsFile> {
    const { node, bytes } = await this.find(path);
    if (node.type === 'directory') throw Object.assign(new Error(path), { code: 'EISDIR' });
    if (node.type !== 'regular') throw Object.assign(new Error(path), { code: 'EINVAL' });
    return {
      read: (offset: number, length: number) => {
        const start = Math.min(offset, node.size);
        const end = Math.min(offset + length, node.size);
        return bytes.subarray(node.offset + start, node.offset + end);
      },
      getattr: () => attrOf(node),
    };
  }
}
