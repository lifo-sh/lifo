// Desktop settings and remembered layout, kept like a Mac's preferences: in a file in the box,
// ~/Library/Preferences/lifo.desktop.json, so a snapshot of the box carries them. localStorage
// keeps a copy, only as a cache (see boxfile.ts): the splash screen needs the appearance before
// the box has loaded, and a change made just before a reload can beat the box's save to
// IndexedDB. Values older desktops kept in localStorage move into the file once, on the first
// start with a box that has no preferences file. Storage that's unavailable (private windows,
// blocked site data) only loses the cache.

import { BoxJsonFile, guarded, pageStorage, type JsonFs, type KeyValueStorage } from './boxfile';
import { HOME } from './box';

export type Appearance = 'dark' | 'light' | 'auto';

export interface SettingsData {
  appearance: Appearance;
  wallpaper: string;
  dockSize: number;
  magnification: boolean;
  magnifiedSize: number;
  showDesktopIcons: boolean;
  /** Login items the person changed: app id -> open at startup. Apps not here use their own default. */
  openAtLogin: Record<string, boolean>;
  /** Reopen the windows that were open when the desktop last ran (as macOS does), instead of the login items. */
  reopenWindows: boolean;
}

export type Bounds = { x: number; y: number; width: number; height: number };

/** What the preferences file holds. */
export interface PreferencesFile extends SettingsData {
  /** Each app's last window size and position, for its next new window. */
  windowBounds: Record<string, Bounds>;
  /** Apps' own preferences: app id -> key -> JSON value (Finder's view, say). */
  apps: Record<string, Record<string, unknown>>;
}

const DEFAULTS: SettingsData = {
  appearance: 'dark',
  wallpaper: 'lifo-night',
  dockSize: 50,
  magnification: true,
  magnifiedSize: 84,
  showDesktopIcons: true,
  openAtLogin: {},
  reopenWindows: true,
};

export const PREFERENCES_PATH = `${HOME}/Library/Preferences/lifo.desktop.json`;
const CACHE_KEY = 'lifo-desktop:preferences';
/** Where desktops before the preferences file kept these (read once, to move them into it). */
export const LEGACY_KEYS = { settings: 'lifo-desktop:settings', bounds: 'lifo-desktop:bounds', finderView: 'lifo-desktop:finder-view' };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A preferences file as read (any version, hand-edited): known keys of the right type, the rest defaults. */
export function normalizePreferences(raw: unknown): PreferencesFile {
  const r = isObj(raw) ? raw : {};
  const out: PreferencesFile = { ...DEFAULTS, openAtLogin: {}, windowBounds: {}, apps: {} };
  for (const k of Object.keys(DEFAULTS) as (keyof SettingsData)[]) {
    if (k in r && typeof r[k] === typeof DEFAULTS[k] && (k !== 'openAtLogin' || isObj(r[k]))) (out as unknown as Record<string, unknown>)[k] = r[k];
  }
  if (!['dark', 'light', 'auto'].includes(out.appearance)) out.appearance = DEFAULTS.appearance;
  if (isObj(r.windowBounds)) {
    for (const [id, b] of Object.entries(r.windowBounds)) {
      if (isObj(b) && ['x', 'y', 'width', 'height'].every((k) => typeof b[k] === 'number' && Number.isFinite(b[k]))) out.windowBounds[id] = b as unknown as Bounds;
    }
  }
  if (isObj(r.apps)) for (const [id, prefs] of Object.entries(r.apps)) if (isObj(prefs)) out.apps[id] = { ...prefs };
  return out;
}

/** What an older desktop left in localStorage, as a preferences file; null when it left nothing. */
function legacyPreferences(storage: KeyValueStorage): PreferencesFile | null {
  const parse = (key: string): unknown => {
    try {
      const raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : undefined;
    } catch {
      return undefined;
    }
  };
  const settings = parse(LEGACY_KEYS.settings);
  const bounds = parse(LEGACY_KEYS.bounds);
  let view: string | null = null;
  try {
    view = storage.getItem(LEGACY_KEYS.finderView);
  } catch {
    view = null;
  }
  if (settings === undefined && bounds === undefined && !view) return null;
  return normalizePreferences({ ...(isObj(settings) ? settings : {}), windowBounds: bounds, apps: view ? { finder: { view } } : {} });
}

export class Settings {
  private data: PreferencesFile;
  private file: BoxJsonFile<PreferencesFile>;
  private listeners = new Set<() => void>();
  private media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  private storage: KeyValueStorage;

  constructor(opts: { storage?: KeyValueStorage; path?: string } = {}) {
    this.storage = guarded(opts.storage ?? pageStorage());
    this.file = new BoxJsonFile<PreferencesFile>(opts.path ?? PREFERENCES_PATH, CACHE_KEY, this.storage);
    // Before the box loads: the cache, else what an older desktop kept, else the defaults.
    this.data = normalizePreferences(this.file.cached() ?? legacyPreferences(this.storage) ?? {});
    this.media?.addEventListener('change', () => this.data.appearance === 'auto' && this.notify());
  }

  /** Where the preferences live in the box. */
  get path(): string {
    return this.file.path;
  }

  /**
   * The box has loaded: read the preferences file (or, the first time, write it from what an
   * older desktop kept in localStorage, then forget that). Listeners hear about any change.
   */
  attach(fs: JsonFs): void {
    const before = JSON.stringify(this.data);
    const loaded = this.file.attach(fs);
    if (loaded) this.data = normalizePreferences(loaded);
    else {
      this.data = normalizePreferences(legacyPreferences(this.storage) ?? {});
      this.file.write(this.data);
    }
    for (const key of Object.values(LEGACY_KEYS)) this.storage.removeItem(key);
    if (JSON.stringify(this.data) !== before) this.notify();
  }

  /** Read the preferences file again (a snapshot was restored into the box). */
  reload(): void {
    const loaded = this.file.reload();
    if (!loaded) return;
    this.data = normalizePreferences(loaded);
    this.notify();
  }

  /** Everything in the preferences file, as it is now. */
  snapshot(): PreferencesFile {
    return JSON.parse(JSON.stringify(this.data)) as PreferencesFile;
  }

  get<K extends keyof SettingsData>(key: K): SettingsData[K] {
    return this.data[key];
  }

  set<K extends keyof SettingsData>(key: K, value: SettingsData[K]): void {
    this.data = { ...this.data, [key]: value };
    this.file.write(this.data);
    this.notify();
  }

  /** Whether an app opens when the desktop starts: the person's choice, else the app's default. */
  opensAtLogin(appId: string, appDefault = false): boolean {
    return this.data.openAtLogin?.[appId] ?? appDefault;
  }

  setOpensAtLogin(appId: string, on: boolean): void {
    this.set('openAtLogin', { ...(this.data.openAtLogin ?? {}), [appId]: on });
  }

  /** An app's own preference (Finder's view, say), or `fallback`. */
  appPref<T>(appId: string, key: string, fallback: T): T {
    const v = this.data.apps[appId]?.[key];
    return v === undefined ? fallback : (v as T);
  }

  /** Keep an app's preference (any JSON value; undefined removes it). */
  setAppPref(appId: string, key: string, value: unknown): void {
    const prefs = { ...(this.data.apps[appId] ?? {}) };
    if (value === undefined) delete prefs[key];
    else prefs[key] = JSON.parse(JSON.stringify(value));
    this.data = { ...this.data, apps: { ...this.data.apps, [appId]: prefs } };
    this.file.write(this.data);
  }

  /** The appearance in effect ('auto' resolved against the system). */
  theme(): 'dark' | 'light' {
    const a = this.data.appearance;
    if (a === 'auto') return this.media?.matches === false ? 'light' : 'dark';
    return a;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  boundsFor(appId: string): Bounds | undefined {
    return this.data.windowBounds[appId];
  }

  rememberBounds(appId: string, b: Bounds): void {
    const cur = this.data.windowBounds[appId];
    if (cur && cur.x === b.x && cur.y === b.y && cur.width === b.width && cur.height === b.height) return;
    this.data = { ...this.data, windowBounds: { ...this.data.windowBounds, [appId]: { x: b.x, y: b.y, width: b.width, height: b.height } } };
    this.file.write(this.data);
  }

  resetLayout(): void {
    this.data = { ...this.data, windowBounds: {} };
    this.file.write(this.data);
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}

export const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Phones and narrow windows: one full-screen window at a time. */
export const compactMode = (): boolean => window.innerWidth < 720;

// Original gradient wallpapers.
export const WALLPAPERS: { id: string; name: string; css: string; theme: 'dark' | 'light' }[] = [
  {
    id: 'lifo-night',
    name: 'Lifo Night',
    theme: 'dark',
    css: 'radial-gradient(120% 90% at 85% 110%, rgba(158,206,106,0.38) 0%, transparent 55%), radial-gradient(90% 70% at 10% 0%, rgba(122,162,247,0.35) 0%, transparent 60%), radial-gradient(70% 60% at 60% 40%, rgba(187,154,247,0.18) 0%, transparent 70%), linear-gradient(160deg, #0b0d1a 0%, #141729 55%, #0a0c14 100%)',
  },
  {
    id: 'horizon',
    name: 'Horizon',
    theme: 'dark',
    css: 'radial-gradient(160% 70% at 70% 118%, #ffc79a 0%, #ff6a4a 18%, #8b5cf6 34%, #3b5bff 46%, transparent 62%), radial-gradient(60% 40% at 20% 10%, rgba(59,91,255,0.25), transparent 70%), linear-gradient(180deg, #05060f 0%, #0b0c22 70%, #120d2a 100%)',
  },
  {
    id: 'lagoon',
    name: 'Lagoon',
    theme: 'dark',
    css: 'radial-gradient(100% 80% at 0% 100%, #0f766e 0%, transparent 60%), radial-gradient(90% 70% at 100% 0%, #1d4ed8 0%, transparent 60%), radial-gradient(60% 60% at 60% 60%, rgba(45,212,191,0.35), transparent 70%), linear-gradient(135deg, #042f2e, #0c1e3d)',
  },
  {
    id: 'dune',
    name: 'Dune',
    theme: 'light',
    css: 'radial-gradient(120% 80% at 20% 110%, #c2410c 0%, transparent 55%), radial-gradient(100% 70% at 90% 100%, #f59e0b 0%, transparent 60%), radial-gradient(80% 60% at 50% 0%, #fde68a 0%, transparent 70%), linear-gradient(180deg, #fff7ed, #fdba74)',
  },
  {
    id: 'meadow',
    name: 'Meadow',
    theme: 'light',
    css: 'radial-gradient(90% 70% at 10% 100%, #86efac 0%, transparent 60%), radial-gradient(80% 60% at 90% 10%, #93c5fd 0%, transparent 65%), radial-gradient(60% 50% at 50% 50%, #fef9c3, transparent 70%), linear-gradient(160deg, #ecfccb, #dbeafe)',
  },
  {
    id: 'graphite',
    name: 'Graphite',
    theme: 'dark',
    css: 'radial-gradient(100% 80% at 50% 120%, #3f3f46 0%, transparent 60%), radial-gradient(80% 60% at 0% 0%, #27272a 0%, transparent 70%), linear-gradient(180deg, #18181b, #09090b)',
  },
];

export function wallpaperCss(id: string): string {
  return (WALLPAPERS.find((w) => w.id === id) ?? WALLPAPERS[0]).css;
}
