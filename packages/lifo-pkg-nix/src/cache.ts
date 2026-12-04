/**
 * Where downloads are kept between runs.
 *
 * Node: files under $LIFO_NIX_CACHE, else $XDG_CACHE_HOME/lifo-nix, else ~/.cache/lifo-nix.
 * NARs are kept decompressed and checked (against the signed NarHash) before they are written,
 * so a cached run reads them back with no decompression.
 *
 * Browsers: the Cache API, with the NAR kept as the cache served it (compressed, 3 to 6 times
 * smaller) and decompressed again in each page. Where the Cache API is missing (an insecure
 * origin, some workers) nothing is kept beyond the page's memory.
 */

import { isNode, nodeImport } from './platform.js';

export interface ByteCache {
  /** Whether NARs are kept decompressed (Node) or as downloaded (browsers). */
  readonly decompressed: boolean;
  readonly where: string;
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, bytes: Uint8Array): Promise<void>;
}

const VERSION = 'v1';

class MemoryCache implements ByteCache {
  readonly decompressed = false;
  readonly where = 'memory';
  private map = new Map<string, Uint8Array>();
  async get(key: string) {
    return this.map.get(key) ?? null;
  }
  async put(key: string, bytes: Uint8Array) {
    this.map.set(key, bytes);
  }
}

class BrowserCache implements ByteCache {
  readonly decompressed = false;
  readonly where = 'the browser Cache API';
  private cache: Promise<Cache>;
  constructor() {
    this.cache = caches.open(`lifo-nix-${VERSION}`);
  }
  private url(key: string) {
    return `https://lifo-nix.invalid/${key}`;
  }
  async get(key: string) {
    try {
      const res = await (await this.cache).match(this.url(key));
      return res ? new Uint8Array(await res.arrayBuffer()) : null;
    } catch {
      return null;
    }
  }
  async put(key: string, bytes: Uint8Array) {
    try {
      await (await this.cache).put(this.url(key), new Response(bytes as BodyInit));
    } catch {
      // Over quota or not allowed: the page still has the bytes for this run.
    }
  }
}

type NodeFs = typeof import('node:fs/promises');

class DiskCache implements ByteCache {
  readonly decompressed = true;
  constructor(
    readonly where: string,
    private fs: NodeFs,
  ) {}
  private file(key: string) {
    return `${this.where}/${key}`;
  }
  async get(key: string) {
    try {
      const buf = await this.fs.readFile(this.file(key));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch {
      return null;
    }
  }
  async put(key: string, bytes: Uint8Array) {
    const file = this.file(key);
    const dir = file.slice(0, file.lastIndexOf('/'));
    const tmp = `${file}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      await this.fs.mkdir(dir, { recursive: true });
      await this.fs.writeFile(tmp, bytes);
      await this.fs.rename(tmp, file);
    } catch {
      await this.fs.rm(tmp, { force: true }).catch(() => {});
    }
  }
}

let shared: Promise<ByteCache> | null = null;

export function defaultCache(env: Record<string, string | undefined> = {}): Promise<ByteCache> {
  shared ??= (async (): Promise<ByteCache> => {
    if (isNode()) {
      const proc = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process;
      const os = await nodeImport<typeof import('node:os')>('node:os');
      const fs = await nodeImport<NodeFs>('node:fs/promises');
      const e = { ...proc.env, ...env };
      const base = e.LIFO_NIX_CACHE ?? `${e.XDG_CACHE_HOME ?? `${os.homedir()}/.cache`}/lifo-nix`;
      return new DiskCache(`${base}/${VERSION}`, fs);
    }
    if (typeof caches !== 'undefined') return new BrowserCache();
    return new MemoryCache();
  })();
  return shared;
}
