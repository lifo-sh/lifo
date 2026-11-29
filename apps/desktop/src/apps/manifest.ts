// A desktop app is a package: a package.json whose `lifo.app` field is the app's manifest (next
// to `lifo.commands`, which Lifo packages already use for terminal commands), an icon file and an
// ES module entry. The built-in apps in this folder are such packages, bundled with the desktop;
// installed ones live in the box (src/core/packages.ts). Both become an AppDefinition here.
// Documented in docs/build/desktop.md, "Build a desktop app".

import type { Command } from '@lifo-sh/core';
import type { AppContext, AppDefinition, AppInstance } from '../types';
import type { AppWindow } from '../api/types';

/** `lifo.app` in package.json. Paths are relative to the package folder. */
export interface AppManifestJson {
  /** Lowercase letters, digits, - and _, starting with a letter. */
  id: string;
  name: string;
  /** An SVG, PNG or WebP file in the package, ideally on the 64x64 macOS icon grid. */
  icon: string;
  /** The ES module that draws the app (see AppModule). One file: bundle it. */
  entry: string;
  window?: {
    width?: number;
    height?: number;
    minWidth?: number;
    minHeight?: number;
    /** standard: the window draws a title bar; unified: the app draws its toolbar (data-drag). */
    chrome?: 'standard' | 'unified';
    /** One window at most; opening it again focuses it. */
    singleton?: boolean;
  };
  /** What it opens: file extensions (".csv") and URL schemes ("clock" for clock://…). */
  opens?: { extensions?: string[]; schemes?: string[] };
  /** Open a window when the desktop starts (a login item people can turn off). */
  launchAtStartup?: boolean;
  /** Pin to the Dock when it's installed. */
  dock?: boolean;
  /** Not in the Dock, Spotlight or Applications. */
  hidden?: boolean;
}

/** A validated manifest, with what package.json adds. */
export interface AppManifest extends AppManifestJson {
  package: string;
  version: string;
  description: string;
  /** `lifo.commands`: terminal commands the package adds (name -> file in the package). */
  commands: Record<string, string>;
}

/**
 * What an app's entry module exports. Either `createInstance` (the full form the built-in apps
 * use: menus, unsaved-changes checks, resize) or `mount` (draw into an element and return a
 * cleanup function). `commands` gives the implementations of a bundled app's `lifo.commands`;
 * an installed app's commands are files the Lifo runtime loads instead.
 */
export interface AppModule {
  createInstance?: (ctx: AppContext, arg?: string) => AppInstance;
  mount?: (container: HTMLElement, win: AppWindow, ctx: AppContext) => void | (() => void);
  commands?: (ctx: AppContext) => Record<string, Command>;
}

export class ManifestError extends Error {}

const APP_ID = /^[a-z][a-z0-9_-]{0,39}$/;
const SCHEME = /^[a-z][a-z0-9+.-]*$/;
const ICON = /\.(svg|png|webp)$/i;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const relPath = (v: unknown) => typeof v === 'string' && v.length > 0 && !v.startsWith('/') && !v.split('/').includes('..');

/** The app manifest from a parsed package.json, or a ManifestError saying what's wrong. */
export function parseAppManifest(pkg: unknown, where = 'package.json'): AppManifest {
  const bad = (msg: string): never => {
    throw new ManifestError(`${where}: ${msg}`);
  };
  if (!isObj(pkg)) bad('not a JSON object');
  const p = pkg as Record<string, unknown>;
  const lifo = p.lifo;
  if (!isObj(lifo) || !isObj(lifo.app)) bad('no "lifo.app" field, so it is not a desktop app');
  const a = (lifo as Record<string, unknown>).app as Record<string, unknown>;
  if (typeof a.id !== 'string' || !APP_ID.test(a.id)) bad(`lifo.app.id "${String(a.id)}" must be lowercase letters, digits, - or _, starting with a letter`);
  if (typeof a.name !== 'string' || !a.name.trim()) bad('lifo.app.name is missing');
  if (!relPath(a.icon) || !ICON.test(a.icon as string)) bad('lifo.app.icon must be an .svg, .png or .webp file in the package');
  if (!relPath(a.entry)) bad('lifo.app.entry must be a file in the package');
  const win = a.window === undefined ? {} : a.window;
  if (!isObj(win)) bad('lifo.app.window must be an object');
  const w = win as Record<string, unknown>;
  for (const k of ['width', 'height', 'minWidth', 'minHeight']) {
    if (w[k] !== undefined && !(typeof w[k] === 'number' && (w[k] as number) > 0 && (w[k] as number) < 10000)) bad(`lifo.app.window.${k} must be a number of pixels`);
  }
  if (w.chrome !== undefined && w.chrome !== 'standard' && w.chrome !== 'unified') bad('lifo.app.window.chrome is "standard" or "unified"');
  const opens = a.opens === undefined ? {} : a.opens;
  if (!isObj(opens)) bad('lifo.app.opens must be an object');
  const o = opens as Record<string, unknown>;
  const list = (v: unknown, what: string, ok: (s: string) => boolean): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((s) => typeof s === 'string' && ok(s))) bad(`lifo.app.opens.${what} is not a list of valid ${what}`);
    return v as string[];
  };
  const extensions = list(o.extensions, 'extensions', (s) => /^\.?[A-Za-z0-9_-]+$/.test(s)).map((e) => (e.startsWith('.') ? e : `.${e}`).toLowerCase());
  const schemes = list(o.schemes, 'schemes', (s) => SCHEME.test(s.replace(/:$/, ''))).map((s) => s.replace(/:$/, ''));
  const cmds = (lifo as Record<string, unknown>).commands;
  if (cmds !== undefined && (!isObj(cmds) || !Object.values(cmds).every(relPath))) bad('lifo.commands maps command names to files in the package');
  return {
    id: a.id as string,
    name: (a.name as string).trim(),
    icon: a.icon as string,
    entry: a.entry as string,
    window: {
      width: w.width as number | undefined,
      height: w.height as number | undefined,
      minWidth: w.minWidth as number | undefined,
      minHeight: w.minHeight as number | undefined,
      chrome: w.chrome as 'standard' | 'unified' | undefined,
      singleton: !!w.singleton,
    },
    opens: { extensions, schemes },
    launchAtStartup: !!a.launchAtStartup,
    dock: !!a.dock,
    hidden: !!a.hidden,
    package: typeof p.name === 'string' ? p.name : (a.id as string),
    version: typeof p.version === 'string' ? p.version : '0.0.0',
    description: typeof p.description === 'string' ? p.description : '',
    commands: (cmds as Record<string, string> | undefined) ?? {},
  };
}

/** Where an app came from: bundled with the desktop, installed into the box, or added for the session (apps.register). */
export type AppSource = 'builtin' | 'installed' | 'session';

/**
 * The AppDefinition for a manifest and its loaded entry module. `contentInstance` wraps the
 * short `mount` form (api/webapp.ts), passed in to keep this module free of DOM code.
 */
export function definitionFromManifest(
  m: AppManifest,
  mod: AppModule,
  icon: string,
  source: AppSource,
  contentInstance: (appId: string, title: string, mount: NonNullable<AppModule['mount']>, ctx: AppContext, arg?: string) => AppInstance,
  packageDir?: string,
): AppDefinition {
  const create = mod.createInstance;
  const mount = mod.mount;
  if (typeof create !== 'function' && typeof mount !== 'function') {
    throw new ManifestError(`${m.package}: its entry (${m.entry}) exports neither createInstance nor mount`);
  }
  const w = m.window ?? {};
  return {
    id: m.id,
    name: m.name,
    icon,
    extensions: m.opens?.extensions?.length ? m.opens.extensions : undefined,
    schemes: m.opens?.schemes?.length ? m.opens.schemes : undefined,
    size: w.width && w.height ? { width: w.width, height: w.height } : undefined,
    minSize: w.minWidth && w.minHeight ? { width: w.minWidth, height: w.minHeight } : undefined,
    chrome: w.chrome,
    singleton: !!w.singleton,
    hidden: !!m.hidden,
    launchAtStartup: !!m.launchAtStartup,
    manifest: m,
    source,
    packageDir,
    commands: typeof mod.commands === 'function' ? mod.commands : undefined,
    createInstance: create ? (ctx, arg) => create(ctx, arg) : (ctx, arg) => contentInstance(m.id, m.name, mount!, ctx, arg),
  };
}

/** A raster icon (PNG, WebP) drawn on the icon grid, with the same soft shadow as the tiles. */
export function rasterIcon(url: string): string {
  const safe = url.replace(/["<>]/g, encodeURIComponent);
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><defs><filter id="ri" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="1.2" stdDeviation="1.3" flood-color="#000" flood-opacity=".3"/></filter></defs><image href="${safe}" x="7.5" y="6.5" width="49" height="49" filter="url(#ri)"/></svg>`;
}
