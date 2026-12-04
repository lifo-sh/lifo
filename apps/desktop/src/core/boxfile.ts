// A JSON file in the box, with a copy in localStorage. The desktop keeps its preferences and its
// session (the open windows) this way.
//
// The file is what counts: it's in the box, so a snapshot of the box carries it and restoring one
// brings it back. The copy in localStorage is a cache, kept for two reasons:
//
// - Startup. The desktop paints its splash screen (in the person's appearance) before the box has
//   loaded from IndexedDB, so it needs the preferences before it can read the file.
// - The box saves its files to IndexedDB about a second after they change. A change made just
//   before the tab closes (a window dragged, then a reload) can miss that save; localStorage is
//   written at once.
//
// So when the box has loaded, the file wins, except when the cache is a later edit of that very
// file: every write gets a new revision, and the cache remembers the revisions this browser wrote.
// If the file's revision is one of them, the file is just behind (the second case above) and the
// cache wins. If it isn't, the file came from somewhere else (a restored snapshot, another
// browser) and wins. Every localStorage access is guarded: private windows and blocked storage
// just go without the cache.

/** The localStorage calls this uses (tests pass their own). */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The parts of the box's VFS this uses. */
export interface JsonFs {
  exists(path: string): boolean;
  readFileString(path: string): string;
  writeFile(path: string, data: string): void;
  mkdir(path: string, opts?: { recursive?: boolean }): void;
}

/** localStorage when the page has it and allows it; otherwise a storage that keeps nothing. */
export function pageStorage(): KeyValueStorage {
  const ls = (): Storage | null => {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null; // a sandboxed frame throws on the property itself
    }
  };
  return {
    getItem(key) {
      try {
        return ls()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        ls()?.setItem(key, value);
      } catch {
        /* storage unavailable or full: the file in the box still has it */
      }
    },
    removeItem(key) {
      try {
        ls()?.removeItem(key);
      } catch {
        /* fine */
      }
    },
  };
}

/** Never throws: storage that misbehaves (a test's, a broken one) counts as no storage. */
export function guarded(s: KeyValueStorage): KeyValueStorage {
  return {
    getItem: (k) => {
      try {
        return s.getItem(k);
      } catch {
        return null;
      }
    },
    setItem: (k, v) => {
      try {
        s.setItem(k, v);
      } catch {
        /* fine */
      }
    },
    removeItem: (k) => {
      try {
        s.removeItem(k);
      } catch {
        /* fine */
      }
    },
  };
}

interface CacheEntry<T> {
  rev: string;
  /** Revisions this browser wrote, oldest first (the last one is `rev`). */
  history: string[];
  data: T;
}

const HISTORY = 32;
let revCounter = 0;
const newRev = () => `${Date.now().toString(36)}-${(++revCounter).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/';

export class BoxJsonFile<T extends object> {
  private fs: JsonFs | null = null;
  private storage: KeyValueStorage;
  private rev: string | null = null;

  constructor(
    /** Where the file lives in the box. */
    readonly path: string,
    /** The localStorage key of its cached copy. */
    readonly cacheKey: string,
    storage: KeyValueStorage = pageStorage(),
  ) {
    this.storage = guarded(storage);
  }

  /** The cached copy, before the box has loaded (null when there's none). */
  cached(): T | null {
    return this.readCache()?.data ?? null;
  }

  /**
   * The box has loaded: read the file, reconcile it with the cache (see the top of this file) and
   * write back whichever is behind. Null when there's neither (a first start).
   */
  attach(fs: JsonFs): T | null {
    this.fs = fs;
    const file = this.readFile();
    const cache = this.readCache();
    if (file && !(cache && cache.rev !== file.rev && cache.history.includes(file.rev))) {
      this.rev = file.rev;
      this.storage.setItem(this.cacheKey, JSON.stringify({ rev: file.rev, history: [file.rev], data: file.data } satisfies CacheEntry<T>));
      return file.data;
    }
    if (cache) {
      // The file is missing, unreadable, or behind this browser's last change: the cache has it.
      this.rev = cache.rev;
      this.writeFile(cache.rev, cache.data);
      return cache.data;
    }
    return null;
  }

  /** Read the file again (after a snapshot was restored into the box): it wins over the cache. Null when it isn't there. */
  reload(): T | null {
    const file = this.readFile();
    if (!file) return null;
    this.rev = file.rev;
    this.storage.setItem(this.cacheKey, JSON.stringify({ rev: file.rev, history: [file.rev], data: file.data } satisfies CacheEntry<T>));
    return file.data;
  }

  /** Save: the file (once the box is attached) and the cache, under a new revision. */
  write(data: T): void {
    const rev = newRev();
    const prev = this.readCache();
    const history = [...(prev && (prev.rev === this.rev || this.rev === null) ? prev.history : this.rev ? [this.rev] : []), rev].slice(-HISTORY);
    this.rev = rev;
    this.storage.setItem(this.cacheKey, JSON.stringify({ rev, history, data } satisfies CacheEntry<T>));
    if (this.fs) this.writeFile(rev, data);
  }

  private readFile(): { rev: string; data: T } | null {
    const fs = this.fs;
    if (!fs) return null;
    try {
      if (!fs.exists(this.path)) return null;
      const raw = JSON.parse(fs.readFileString(this.path)) as Record<string, unknown>;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const { version: _v, rev, ...data } = raw;
      void _v;
      // A file without a revision (written by hand): give it one, so it reconciles like any other.
      return { rev: typeof rev === 'string' ? rev : `file-${newRev()}`, data: data as T };
    } catch (e) {
      console.warn(`[desktop] ${this.path} could not be read; using the defaults:`, (e as Error)?.message ?? e);
      return null;
    }
  }

  private writeFile(rev: string, data: T): void {
    const fs = this.fs;
    if (!fs) return;
    try {
      const dir = dirOf(this.path);
      if (!fs.exists(dir)) fs.mkdir(dir, { recursive: true });
      fs.writeFile(this.path, JSON.stringify({ version: 1, rev, ...data }, null, 2) + '\n');
    } catch (e) {
      console.warn(`[desktop] could not write ${this.path}:`, (e as Error)?.message ?? e);
    }
  }

  private readCache(): CacheEntry<T> | null {
    const raw = this.storage.getItem(this.cacheKey);
    if (!raw) return null;
    try {
      const c = JSON.parse(raw) as CacheEntry<T>;
      if (!c || typeof c.rev !== 'string' || !Array.isArray(c.history) || !c.data || typeof c.data !== 'object') return null;
      return c;
    } catch {
      return null;
    }
  }
}
