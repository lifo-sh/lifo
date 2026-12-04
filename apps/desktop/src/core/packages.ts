// Desktop app packages in the box: discovery at boot and while running, loading, install and
// uninstall, and the /Applications folder.
//
// Layout, like macOS: /Applications/<Name>.app is the app bundle, a folder holding the package
// (package.json with lifo.app, the icon file, the entry module and whatever else it ships). The
// apps that come with the desktop are in /System/Applications, written from the desktop's bundle
// when they change, and linked from /Applications as on a Mac. All of them load the same way.
// Installing from npm goes through the box's own `npm install -g` (which fetches the package into
// /usr/lib/node_modules) and then moves the package into its bundle: /Applications persists with
// the box's files, while node_modules folders are never saved (core/persistence), so an app
// installed there would be gone after a reload. A package that appears in /usr/lib/node_modules
// some other way (`npm install -g` in a Terminal) is moved into /Applications the same way.
//
// An installed app's entry is read from the box and imported through a blob URL, as the Lifo
// runtime loads a package's ES module; its lifo.commands are registered with the Lifo runtime
// too. Apps run in the desktop's page with the same AppContext as the built-in apps: install
// apps you trust (a web page you don't trust belongs in `desktop register --url`, an iframe).

import type { Command } from '@lifo-sh/core';
import type { AppContext, AppDefinition, AppInstance } from '../types';
import type { AppRegistry } from './AppRegistry';
import type { EventBus } from './EventBus';
import { definitionFromManifest, parseAppManifest, rasterIcon, ManifestError, type AppManifest, type AppModule, type AppSource } from '../apps/manifest';
import { DesktopError } from '../api/types';

export const GLOBAL_MODULES = '/usr/lib/node_modules';
export const APPLICATIONS = '/Applications';
export const SYSTEM_APPLICATIONS = '/System/Applications';
const SYSTEM_VERSION_FILE = `${SYSTEM_APPLICATIONS}/.version`;

/** A system app's bundle, to write into /System/Applications: file name -> text, or a URL to fetch bytes from. */
export interface SystemBundle {
  name: string;
  hidden: boolean;
  files: Record<string, string | { url: string }>;
}

/** The parts of the box's VFS this uses. */
export interface PackageFs {
  exists(path: string): boolean;
  readFile(path: string): Uint8Array;
  readFileString(path: string): string;
  writeFile(path: string, data: string | Uint8Array): void;
  mkdir(path: string, opts?: { recursive?: boolean }): void;
  readdirStat(path: string): Array<{ name: string; type: string }>;
  stat(path: string): { type: string };
  symlink(target: string, path: string): void;
  readlink(path: string): string;
  unlink(path: string): void;
  rmdirRecursive(path: string): void;
  watch(path: string, cb: () => void): () => void;
}

export interface PackagesDeps {
  vfs: PackageFs;
  registry: AppRegistry;
  bus: EventBus;
  /** The Dock's pinned app ids (changed in place, then dock:change). */
  pinned: string[];
  /** Import an ES module from its source text (a blob URL in the page). */
  importModule(source: string): Promise<AppModule>;
  /** A URL for a file's bytes (a raster icon). */
  fileUrl(bytes: Uint8Array, type: string): string;
  /** Run a line in the box's shell (npm install -g), from `cwd`. */
  run(line: string, cwd?: string): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  /** Register a terminal command from a file in a package, with the Lifo runtime. */
  registerCommand(name: string, file: string): void;
  /** Register a command an app's module implements (its `commands` export). */
  registerCommandImpl(name: string, command: Command): void;
  hasCommand(name: string): boolean;
  unregisterCommand(name: string): void;
  /** The context apps get (for an app module's `commands(ctx)`). */
  context(): AppContext;
  /** Close all of an app's windows (before it's removed). */
  quit(appId: string): Promise<unknown>;
  contentInstance: (appId: string, title: string, mount: NonNullable<AppModule['mount']>, ctx: AppContext, arg?: string) => AppInstance;
  /** The CDN bare imports in an entry are rewritten to (as the Lifo runtime does). */
  cdn?: string;
}

const join = (a: string, b: string) => (a.endsWith('/') ? a + b : `${a}/${b}`).replace(/\/\.\//g, '/');
const MIME: Record<string, string> = { png: 'image/png', webp: 'image/webp' };

/** `import x from 'pkg'` and `import('pkg')` to the CDN; relative and absolute specifiers are left as they are. */
export function rewriteBareImports(source: string, cdn = 'https://esm.sh'): string {
  return source
    .replace(/(\bfrom\s+)(["'])([^"'./][^"']*)\2/g, (_m, pre: string, q: string, spec: string) => `${pre}${q}${spec.includes(':') ? spec : `${cdn}/${spec}`}${q}`)
    .replace(/(\bimport\s*\(\s*)(["'])([^"'./][^"']*)\2(\s*\))/g, (_m, pre: string, q: string, spec: string, post: string) => `${pre}${q}${spec.includes(':') ? spec : `${cdn}/${spec}`}${q}${post}`);
}

/** The package name in an npm install spec: "lifo-app-clock@1.2.0" -> "lifo-app-clock", "@me/app@^1" -> "@me/app". */
export function packageNameFromSpec(spec: string): string {
  const s = spec.trim();
  if (s.startsWith('@')) {
    const at = s.indexOf('@', 1);
    return at > 0 ? s.slice(0, at) : s;
  }
  const at = s.indexOf('@');
  return at > 0 ? s.slice(0, at) : s;
}

/** How a spec is installed: from a folder in the box, or from npm. */
export function specKind(spec: string): 'path' | 'npm' | 'url' {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(spec)) return 'url';
  if (spec.startsWith('/')) return 'path';
  return 'npm';
}

export class AppPackages {
  /** Installed apps: id -> package folder. */
  private installed = new Map<string, string>();
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;

  constructor(private d: PackagesDeps) {}

  // ─── Reading packages ───

  /** The manifest of the package at `dir`, or null when it isn't a desktop app. */
  manifestAt(dir: string): AppManifest | null {
    try {
      const pkg = JSON.parse(this.d.vfs.readFileString(join(dir, 'package.json')));
      return parseAppManifest(pkg, join(dir, 'package.json'));
    } catch {
      return null;
    }
  }

  /** Load an installed package: its manifest, entry module and icon, as an AppDefinition. */
  async load(dir: string, source: AppSource = 'installed'): Promise<AppDefinition> {
    const pkgPath = join(dir, 'package.json');
    if (!this.d.vfs.exists(pkgPath)) throw new DesktopError('not_found', `no package.json in ${dir}`);
    let pkg: unknown;
    try {
      pkg = JSON.parse(this.d.vfs.readFileString(pkgPath));
    } catch {
      throw new DesktopError('invalid', `${pkgPath} is not valid JSON`);
    }
    let m: AppManifest;
    try {
      m = parseAppManifest(pkg, pkgPath);
    } catch (e) {
      throw new DesktopError('invalid', (e as Error).message);
    }
    const entry = join(dir, m.entry);
    if (!this.d.vfs.exists(entry)) throw new DesktopError('invalid', `${m.package}: its entry ${m.entry} is missing`);
    let mod: AppModule;
    try {
      mod = await this.d.importModule(rewriteBareImports(this.d.vfs.readFileString(entry), this.d.cdn));
    } catch (e) {
      throw new DesktopError('invalid', `${m.package}: its entry ${m.entry} failed to load: ${(e as Error).message}`);
    }
    try {
      return definitionFromManifest(m, mod, this.icon(dir, m), source, this.d.contentInstance, dir);
    } catch (e) {
      throw new DesktopError('invalid', e instanceof ManifestError ? e.message : String(e));
    }
  }

  private icon(dir: string, m: AppManifest): string {
    const path = join(dir, m.icon);
    if (!this.d.vfs.exists(path)) return '';
    const ext = m.icon.split('.').pop()!.toLowerCase();
    if (ext === 'svg') return this.d.vfs.readFileString(path);
    return rasterIcon(this.d.fileUrl(this.d.vfs.readFile(path), MIME[ext] ?? 'image/png'));
  }

  // ─── Registering ───

  private register(def: AppDefinition): void {
    const { registry, bus } = this.d;
    const existing = registry.get(def.id);
    if (existing && registry.isBuiltin(def.id)) throw new DesktopError('refused', `"${def.id}" is a built-in app's id; ${def.manifest?.package ?? 'this package'} needs another`);
    if (existing && existing.source === 'installed' && existing.packageDir !== def.packageDir) {
      throw new DesktopError('refused', `"${def.id}" is already installed from ${existing.packageDir}`);
    }
    if (existing) registry.unregister(def.id); // a new version, or a session app of the same id
    registry.register(def);
    this.installed.set(def.id, def.packageDir!);
    this.registerCommands(def);
    bus.emit('app:register', { appId: def.id });
    if (def.manifest?.dock && !this.d.pinned.includes(def.id)) {
      this.d.pinned.push(def.id);
      bus.emit('dock:change', {});
    }
  }

  /**
   * An app's terminal commands (its lifo.commands): from its module's `commands` export when it
   * has one, else the files, run by the Lifo runtime. A system app's command doesn't replace one
   * already there (a Lifo package installed with the same name); an installed app's does.
   */
  registerCommands(def: AppDefinition): void {
    const names = Object.entries(def.manifest?.commands ?? {});
    if (!names.length) return;
    const impls = def.commands?.(this.d.context()) ?? {};
    for (const [name, file] of names) {
      if (def.source === 'builtin' && this.d.hasCommand(name)) continue;
      if (impls[name]) this.d.registerCommandImpl(name, impls[name]);
      else if (def.packageDir && this.d.vfs.exists(join(def.packageDir, file))) this.d.registerCommand(name, join(def.packageDir, file));
    }
  }

  // ─── System apps ───

  /**
   * Write the system apps' bundles into /System/Applications, when they changed (`version`
   * differs from the one written last; otherwise nothing is written), and link each from
   * /Applications, as on a Mac.
   */
  async materializeSystem(bundles: SystemBundle[], version: string, fetchBytes: (url: string) => Promise<Uint8Array>): Promise<boolean> {
    const { vfs } = this.d;
    const current = vfs.exists(SYSTEM_VERSION_FILE) ? vfs.readFileString(SYSTEM_VERSION_FILE) : null;
    const missing = bundles.some((b) => !vfs.exists(join(SYSTEM_APPLICATIONS, `${b.name}.app`)));
    const write = current !== version || missing;
    if (write) {
      const bytes = new Map<string, Uint8Array>();
      await Promise.all(
        bundles.flatMap((b) => Object.values(b.files).filter((f): f is { url: string } => typeof f !== 'string').map(async (f) => bytes.set(f.url, await fetchBytes(f.url)))),
      );
      if (vfs.exists(SYSTEM_APPLICATIONS)) vfs.rmdirRecursive(SYSTEM_APPLICATIONS);
      vfs.mkdir(SYSTEM_APPLICATIONS, { recursive: true });
      for (const b of bundles) {
        const dir = join(SYSTEM_APPLICATIONS, `${b.name}.app`);
        vfs.mkdir(dir, { recursive: true });
        for (const [name, data] of Object.entries(b.files)) vfs.writeFile(join(dir, name), typeof data === 'string' ? data : bytes.get(data.url)!);
      }
      vfs.writeFile(SYSTEM_VERSION_FILE, version);
    }
    if (!vfs.exists(APPLICATIONS)) vfs.mkdir(APPLICATIONS, { recursive: true });
    for (const b of bundles) {
      if (b.hidden) continue;
      const link = join(APPLICATIONS, `${b.name}.app`);
      const target = join(SYSTEM_APPLICATIONS, `${b.name}.app`);
      if (this.linkTarget(link) === target) continue;
      // An older desktop wrote these as folders; a link takes their place.
      if (vfs.exists(link) || this.linkTarget(link) !== null) {
        const m = this.manifestAt(link);
        if (this.linkTarget(link) === null && m && !this.isSystemId(m.id, bundles)) continue; // someone's app with that name
        if (this.linkTarget(link) !== null) vfs.unlink(link);
        else vfs.rmdirRecursive(link);
      }
      vfs.symlink(target, link);
    }
    return write;
  }

  private isSystemId(id: string, bundles: SystemBundle[]): boolean {
    return bundles.some((b) => {
      const pkg = b.files['package.json'];
      return typeof pkg === 'string' && pkg.includes(`"id": ${JSON.stringify(id)}`);
    });
  }

  private linkTarget(path: string): string | null {
    try {
      return this.d.vfs.readlink(path);
    } catch {
      return null;
    }
  }

  /** Load the system apps from /System/Applications, through the same loader as installed apps, in `order`. */
  async loadSystem(order: string[] = []): Promise<AppDefinition[]> {
    const { vfs } = this.d;
    if (!vfs.exists(SYSTEM_APPLICATIONS)) return [];
    const dirs = vfs
      .readdirStat(SYSTEM_APPLICATIONS)
      .filter((e) => e.type === 'directory' && e.name.endsWith('.app'))
      .map((e) => join(SYSTEM_APPLICATIONS, e.name));
    const defs = await Promise.all(dirs.map((dir) => this.load(dir, 'builtin')));
    const at = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
    return defs.sort((a, b) => at(a.id) - at(b.id));
  }

  /** Where a package's bundle goes: /Applications/<Name>.app, or "<Name> (<id>).app" when that's taken. */
  bundlePath(m: AppManifest): string {
    for (const name of [`${m.name}.app`, `${m.name} (${m.id}).app`]) {
      const path = join(APPLICATIONS, name);
      const there = this.manifestAt(path);
      if (!this.d.vfs.exists(path) || (there?.id === m.id && !this.d.registry.isBuiltin(m.id))) return path;
    }
    throw new DesktopError('refused', `/Applications already has a "${m.name}.app"`);
  }

  // ─── Discovery ───

  /** The installed app bundles: folders in /Applications with a manifest (not the bundled apps'). */
  appDirs(): string[] {
    const { vfs, registry } = this.d;
    if (!vfs.exists(APPLICATIONS)) return [];
    return vfs
      .readdirStat(APPLICATIONS)
      .filter((e) => e.type === 'directory' && e.name.endsWith('.app'))
      .map((e) => join(APPLICATIONS, e.name))
      .filter((dir) => {
        const m = this.manifestAt(dir);
        return m !== null && !registry.isBuiltin(m.id);
      });
  }

  /** App packages in /usr/lib/node_modules (put there by `npm install -g`). */
  private npmAppDirs(): string[] {
    const { vfs } = this.d;
    if (!vfs.exists(GLOBAL_MODULES)) return [];
    const dirs: string[] = [];
    for (const e of vfs.readdirStat(GLOBAL_MODULES)) {
      if (e.type !== 'directory') continue;
      const p = join(GLOBAL_MODULES, e.name);
      if (e.name.startsWith('@')) {
        for (const s of vfs.readdirStat(p)) if (s.type === 'directory') dirs.push(join(p, s.name));
      } else dirs.push(p);
    }
    return dirs.filter((dir) => this.manifestAt(dir) !== null);
  }

  /** Move an npm-installed app package into its bundle in /Applications. */
  private adopt(npmDir: string): string {
    const m = this.manifestAt(npmDir)!;
    const bundle = this.bundlePath(m);
    this.copyPackage(npmDir, bundle);
    this.d.vfs.rmdirRecursive(npmDir);
    return bundle;
  }

  /**
   * Bring the registry in line with the box: register app packages that appeared (a boot, an
   * `npm install -g` in a Terminal), unregister installed apps whose package went away, drop
   * /Applications links to nothing. Errors in one package don't stop the others.
   */
  async scan(): Promise<{ added: string[]; removed: string[]; errors: string[] }> {
    const added: string[] = [];
    const removed: string[] = [];
    const errors: string[] = [];
    for (const npmDir of this.npmAppDirs()) {
      try {
        this.adopt(npmDir);
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    const dirs = this.appDirs();
    for (const dir of dirs) {
      const m = this.manifestAt(dir)!;
      const cur = this.d.registry.get(m.id);
      if (cur?.packageDir === dir && cur.manifest?.version === m.version) continue;
      try {
        this.register(await this.load(dir));
        added.push(m.id);
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    for (const [id, dir] of [...this.installed]) {
      if (dirs.includes(dir)) continue;
      await this.remove(id, dir, false);
      removed.push(id);
    }
    return { added, removed, errors };
  }

  /**
   * Rescan when /Applications changes (a bundle copied in, or moved to the Trash from Finder) or
   * /usr/lib/node_modules does (`npm install -g` in a Terminal).
   */
  watch(): () => void {
    const { vfs } = this.d;
    for (const dir of [GLOBAL_MODULES, APPLICATIONS]) if (!vfs.exists(dir)) vfs.mkdir(dir, { recursive: true });
    const later = () => {
      if (this.busy) return;
      if (this.scanTimer) clearTimeout(this.scanTimer);
      this.scanTimer = setTimeout(() => void this.scan().catch((e) => console.error('[desktop] app scan:', e)), 600);
    };
    const offs = [vfs.watch(GLOBAL_MODULES, later), vfs.watch(APPLICATIONS, later)];
    return () => offs.forEach((off) => off());
  }

  /** The app id of an /Applications entry (or any app package folder), if it is one. */
  appIdAt(path: string): string | null {
    return this.manifestAt(path)?.id ?? null;
  }

  // ─── Install and uninstall ───

  /**
   * Install an app package: an npm package (`lifo-app-clock`, `@me/app@1.2.0`, through the box's
   * `npm install -g`) or a folder in the box, into its bundle in /Applications. It's registered
   * at once: the Dock (when its manifest asks), Spotlight and Finder update.
   */
  async install(spec: string): Promise<AppDefinition> {
    const s = spec.trim();
    if (!s) throw new DesktopError('invalid', 'install what? An npm package name or a folder');
    const kind = specKind(s);
    if (kind === 'url') throw new DesktopError('invalid', `can't install from a URL yet: download it into the box (or publish it to npm) and install that`);
    this.busy = true;
    try {
      let dir: string;
      if (kind === 'path') {
        const m = this.manifestAt(s);
        if (!m) {
          if (!this.d.vfs.exists(join(s, 'package.json'))) throw new DesktopError('not_found', `no package.json in ${s}`);
          // Say what's wrong with the manifest.
          await this.load(s);
          throw new DesktopError('invalid', `${s} is not a desktop app`);
        }
        dir = this.bundlePath(m);
        if (dir !== s) this.copyPackage(s, dir);
      } else {
        const r = await this.d.run(`npm install -g ${s}`);
        if (r.exitCode !== 0) throw new DesktopError('not_found', `npm install -g ${s} failed: ${(r.stderr || r.stdout).trim().split('\n').pop() ?? ''}`);
        const npmDir = join(GLOBAL_MODULES, packageNameFromSpec(s));
        if (!this.manifestAt(npmDir)) {
          await this.load(npmDir); // throws with the reason
          throw new DesktopError('invalid', `${packageNameFromSpec(s)} is not a desktop app (no lifo.app in its package.json)`);
        }
        dir = this.adopt(npmDir);
      }
      const def = await this.load(dir);
      this.register(def);
      return def;
    } finally {
      this.busy = false;
    }
  }

  private copyPackage(from: string, to: string): void {
    const { vfs } = this.d;
    if (vfs.exists(to)) vfs.rmdirRecursive(to);
    const walk = (src: string, dst: string) => {
      vfs.mkdir(dst, { recursive: true });
      for (const e of vfs.readdirStat(src)) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const s = join(src, e.name);
        const t = join(dst, e.name);
        if (e.type === 'directory') walk(s, t);
        else if (e.type === 'file') vfs.writeFile(t, vfs.readFile(s));
      }
    };
    walk(from, to);
  }

  /** Remove an installed app: close its windows, remove its commands and its bundle. */
  async uninstall(appId: string): Promise<boolean> {
    const def = this.d.registry.get(appId);
    if (!def) return false;
    if (this.d.registry.isBuiltin(appId)) throw new DesktopError('refused', `"${appId}" comes with the desktop and can't be uninstalled`);
    if (def.source !== 'installed' || !def.packageDir) return false;
    this.busy = true;
    try {
      await this.remove(appId, def.packageDir, true);
      return true;
    } finally {
      this.busy = false;
    }
  }

  private async remove(appId: string, dir: string, deleteFiles: boolean): Promise<void> {
    const { registry, bus, vfs } = this.d;
    const def = registry.get(appId);
    await this.d.quit(appId);
    for (const name of Object.keys(def?.manifest?.commands ?? {})) this.d.unregisterCommand(name);
    if (deleteFiles && vfs.exists(dir)) vfs.rmdirRecursive(dir);
    registry.unregister(appId);
    this.installed.delete(appId);
    const i = this.d.pinned.indexOf(appId);
    if (i >= 0) this.d.pinned.splice(i, 1);
    bus.emit('app:unregister', { appId });
    bus.emit('dock:change', {});
  }
}
