// The system apps' bundles in the box (/System/Applications/<Name>.app): what's written there for
// each app that comes with the desktop. No DOM and no app code here, so tests can use it.

import type { BundledApp } from './index';
import type { SystemBundle } from '../core/packages';

/** The global a system app's entry module in the box takes its code from (see systemEntry). */
export const SYSTEM_MODULES = '__lifoSystemApps';

/**
 * A system app's entry in the box (its bundle's app.js). The code is part of the desktop, like a
 * Mac's system apps are part of the OS, so the entry is a thin module that takes it from the
 * desktop; it's still read from the box and imported like any app's entry.
 */
export function systemEntry(app: Pick<BundledApp, 'manifest'>): string {
  const id = JSON.stringify(app.manifest.id);
  return `// ${app.manifest.name} comes with Lifo Desktop: its code is part of the desktop, which hands it to
// this module, the app's entry. The desktop reads it from the box and imports it like any app's.
const app = globalThis.${SYSTEM_MODULES}?.[${id}];
if (!app) throw new Error(${JSON.stringify(`${app.manifest.name} is part of Lifo Desktop and runs only there`)});
export const createInstance = app.createInstance;
export const mount = app.mount;
export const commands = app.commands;
`;
}

/** A system app's bundle as files (package.json with its entry and commands pointing at app.js, the icon, app.js). */
export function systemBundleFiles(app: Pick<BundledApp, 'manifest' | 'packageJson' | 'iconFile'>): SystemBundle {
  const pkg = JSON.parse(JSON.stringify(app.packageJson)) as { lifo: { app: { entry: string }; commands?: Record<string, string> } };
  pkg.lifo.app.entry = 'app.js';
  if (pkg.lifo.commands) for (const k of Object.keys(pkg.lifo.commands)) pkg.lifo.commands[k] = 'app.js';
  return {
    name: app.manifest.name,
    hidden: !!app.manifest.hidden,
    files: {
      'package.json': JSON.stringify(pkg, null, 2) + '\n',
      [app.iconFile.name]: app.iconFile.svg ?? { url: app.iconFile.url! },
      'app.js': systemEntry(app),
    },
  };
}

