// The system apps: the apps that come with the desktop. Each folder here is an app package, like
// an installed one: package.json (its lifo.app manifest), an icon file and the entry module. At
// boot the desktop writes each one's bundle into the box, /System/Applications/<Name>.app (only
// when they changed), and loads them from there through the same loader as installed apps
// (src/core/packages.ts). Their code ships in the desktop's bundle, so the entry in the box is a
// thin module that takes it from the desktop: nothing is fetched to start them.

import type { AppRegistry } from '../core/AppRegistry';
import { panelDefinition } from '../api/webapp';
import { parseAppManifest, rasterIcon, type AppManifest, type AppModule } from './manifest';
import { SYSTEM_MODULES, systemEntry } from './system';

export { systemBundleFiles } from './system';

/** Hand the system apps' code to their entry modules in the box (see apps/system.ts). */
export function provideSystemModules(): void {
  (globalThis as Record<string, unknown>)[SYSTEM_MODULES] = Object.fromEntries(BUNDLED_APPS.map((a) => [a.manifest.id, a.module]));
}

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

/** Registration order of the system apps: Finder first; Code before TextEdit, so code files open in Code (TextEdit stays in Open With). */
export const SYSTEM_ORDER = ORDER;

/** Changes when any system app's bundle would: its bundles in the box are rewritten only then. */
export const SYSTEM_VERSION = (() => {
  let hash = 2166136261;
  const text = BUNDLED_APPS.map((a) => JSON.stringify(a.packageJson) + (a.iconFile.svg ?? a.iconFile.url) + systemEntry(a)).join('\n');
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
  return `1-${hash.toString(36)}`;
})();

/** The panel (windows.create) isn't an app package: an internal window type, always there. */
export function registerInternalApps(registry: AppRegistry): void {
  registry.register(panelDefinition, { builtin: true });
}
