// The apps bundled with the desktop. Each folder here is an app package, like an installed one:
// package.json (its lifo.app manifest), an icon file and the entry module. They are bundled so
// the desktop starts without loading anything, and registered through the same manifest code as
// apps installed into the box (src/core/packages.ts).

import type { AppRegistry } from '../core/AppRegistry';
import type { AppContext, AppDefinition } from '../types';
import { panelDefinition, contentInstance } from '../api/webapp';
import { definitionFromManifest, parseAppManifest, rasterIcon, type AppManifest, type AppModule } from './manifest';

const MANIFESTS = import.meta.glob('./*/package.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const MODULES = import.meta.glob('./*/*App.ts', { eager: true }) as Record<string, AppModule>;
const SVG_ICONS = import.meta.glob('./*/icon.svg', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
const RASTER_ICONS = import.meta.glob(['./*/icon.png', './*/icon.webp'], { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

export interface BundledApp {
  manifest: AppManifest;
  module: AppModule;
  /** The icon as markup (SVG, or a raster image on the icon grid). */
  icon: string;
  /** The icon file as shipped (SVG text, or the URL of the raster file), for /Applications. */
  iconFile: { name: string; svg?: string; url?: string };
  /** package.json as written in the repo. */
  packageJson: unknown;
}

/** Dock order at startup (the API's dock.pin/unpin change it for the session). */
export const PINNED = ['finder', 'examples', 'terminal', 'code', 'browser', 'firefox', 'textedit', 'activity', 'settings'];

/** Registration order: Finder first; Code before TextEdit, so code files open in Code (TextEdit stays in Open With). */
const ORDER = ['finder', 'examples', 'terminal', 'browser', 'firefox', 'code', 'textedit', 'activity', 'settings', 'about'];

export const BUNDLED_APPS: BundledApp[] = Object.entries(MANIFESTS)
  .map(([path, pkg]) => {
    const dir = path.slice(0, -'/package.json'.length);
    const manifest = parseAppManifest(pkg, `apps/desktop/src/apps/${dir.slice(2)}/package.json`);
    const module = MODULES[`${dir}/${manifest.entry}`];
    if (!module) throw new Error(`${manifest.package}: entry ${manifest.entry} not found`);
    const svg = SVG_ICONS[`${dir}/${manifest.icon}`];
    const url = RASTER_ICONS[`${dir}/${manifest.icon}`];
    if (!svg && !url) throw new Error(`${manifest.package}: icon ${manifest.icon} not found`);
    return { manifest, module, icon: svg ?? rasterIcon(url), iconFile: { name: manifest.icon, svg, url }, packageJson: pkg };
  })
  .sort((a, b) => ORDER.indexOf(a.manifest.id) - ORDER.indexOf(b.manifest.id));

export const bundledIcon = (id: string): string => BUNDLED_APPS.find((a) => a.manifest.id === id)?.icon ?? '';

export function bundledDefinition(app: BundledApp): AppDefinition {
  return definitionFromManifest(app.manifest, app.module, app.icon, 'builtin', contentInstance);
}

export function registerBuiltinApps(registry: AppRegistry): void {
  for (const app of BUNDLED_APPS) registry.register(bundledDefinition(app), { builtin: true });
  registry.register(panelDefinition, { builtin: true });
}

/** Register the terminal commands bundled apps declare in lifo.commands (Firefox's `browser`). Installed commands win. */
export function registerBundledCommands(ctx: AppContext): void {
  for (const app of BUNDLED_APPS) {
    const names = Object.keys(app.manifest.commands);
    if (!names.length || !app.module.commands) continue;
    const impls = app.module.commands(ctx);
    for (const name of names) if (impls[name] && !ctx.box.registry.has(name)) ctx.box.registry.register(name, impls[name]);
  }
}
