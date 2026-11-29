import { describe, it, expect, beforeEach } from 'vitest';
import { VFS } from '@lifo-sh/core';
import { AppRegistry } from '../AppRegistry';
import { EventBus } from '../EventBus';
import { AppPackages, APPLICATIONS, GLOBAL_MODULES, SYSTEM_APPLICATIONS, packageNameFromSpec, rewriteBareImports, specKind } from '../packages';
import { SYSTEM_MODULES, systemBundleFiles } from '../../apps/system';
import { parseAppManifest, ManifestError, definitionFromManifest } from '../../apps/manifest';
import type { BundledApp } from '../../apps/index';

// The bundled apps' packages (their entry modules need a browser, so they aren't imported here).
const MANIFESTS = import.meta.glob('../../apps/*/package.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const SVGS = import.meta.glob('../../apps/*/icon.svg', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
const ENTRIES = Object.keys(import.meta.glob('../../apps/*/*App.ts'));
const BUNDLED: BundledApp[] = Object.entries(MANIFESTS).map(([path, pkg]) => {
  const dir = path.slice(0, -'/package.json'.length);
  const manifest = parseAppManifest(pkg, path);
  return { manifest, module: {}, icon: SVGS[`${dir}/${manifest.icon}`] ?? '', iconFile: { name: manifest.icon, svg: SVGS[`${dir}/${manifest.icon}`], url: SVGS[`${dir}/${manifest.icon}`] ? undefined : 'icon.webp' }, packageJson: pkg };
});
import type { AppInstance } from '../../types';

const ICON = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="64"/></svg>';
const CLOCK_JS = `export function mount(el) { el.textContent = 'tick'; return () => {}; }`;

const pkgJson = (extra: Record<string, unknown> = {}, app: Record<string, unknown> = {}) => ({
  name: 'lifo-app-clock',
  version: '1.0.0',
  description: 'A clock',
  type: 'module',
  lifo: { app: { id: 'clock', name: 'Clock', icon: 'icon.svg', entry: 'app.js', window: { width: 300, height: 180 }, dock: true, ...app }, commands: { clock: 'cli.js' } },
  ...extra,
});

function writePackage(vfs: VFS, dir: string, pkg: unknown = pkgJson(), entry = CLOCK_JS) {
  vfs.mkdir(dir, { recursive: true });
  vfs.writeFile(`${dir}/package.json`, JSON.stringify(pkg));
  vfs.writeFile(`${dir}/icon.svg`, ICON);
  vfs.writeFile(`${dir}/app.js`, entry);
  vfs.writeFile(`${dir}/cli.js`, 'export default async (ctx) => { ctx.stdout.write("12:00\\n"); return 0; }');
}

const dataImport = (src: string) => import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);

describe('app manifests (package.json lifo.app)', () => {
  it('reads a manifest with what package.json adds', () => {
    const m = parseAppManifest(pkgJson({}, { opens: { extensions: ['CLOCK', '.tz'], schemes: ['clock:'] }, launchAtStartup: true }));
    expect(m).toMatchObject({ id: 'clock', name: 'Clock', package: 'lifo-app-clock', version: '1.0.0', icon: 'icon.svg', entry: 'app.js', dock: true, launchAtStartup: true, commands: { clock: 'cli.js' } });
    expect(m.opens).toEqual({ extensions: ['.clock', '.tz'], schemes: ['clock'] });
    expect(m.window).toMatchObject({ width: 300, height: 180, singleton: false });
  });

  it('says what is wrong with a bad one', () => {
    const bad = (app: Record<string, unknown>, msg: string) => expect(() => parseAppManifest(pkgJson({}, app))).toThrow(msg);
    expect(() => parseAppManifest({ name: 'x' })).toThrow('no "lifo.app"');
    bad({ id: 'Clock' }, 'lifo.app.id');
    bad({ icon: 'icon.gif' }, 'lifo.app.icon');
    bad({ entry: '../outside.js' }, 'lifo.app.entry');
    bad({ entry: '/abs.js' }, 'lifo.app.entry');
    bad({ window: { width: -1 } }, 'lifo.app.window.width');
    bad({ window: { chrome: 'fancy' } }, 'chrome');
    bad({ opens: { schemes: ['no spaces'] } }, 'schemes');
    expect(() => parseAppManifest(pkgJson())).not.toThrow();
    try {
      parseAppManifest({}, '/x/package.json');
    } catch (e) {
      expect(e).toBeInstanceOf(ManifestError);
      expect((e as Error).message.startsWith('/x/package.json:')).toBe(true);
    }
  });

  it('every bundled app is a valid package with its icon file and entry module', () => {
    expect(BUNDLED.map((a) => a.manifest.id).sort()).toEqual(['about', 'activity', 'browser', 'code', 'examples', 'finder', 'firefox', 'settings', 'terminal', 'textedit']);
    for (const a of BUNDLED) {
      const dir = `../../apps/${a.manifest.id}`;
      expect(ENTRIES, a.manifest.id).toContain(`${dir}/${a.manifest.entry}`);
      if (a.manifest.icon.endsWith('.svg')) expect(a.icon.startsWith('<svg'), a.manifest.id).toBe(true);
      expect(a.manifest.package).toBe(`@lifo-sh/desktop-app-${a.manifest.id}`);
    }
    expect(BUNDLED.find((a) => a.manifest.id === 'firefox')!.manifest).toMatchObject({ icon: 'icon.webp', commands: { browser: 'FirefoxApp.ts' } });
    expect(BUNDLED.filter((a) => a.manifest.launchAtStartup).map((a) => a.manifest.id).sort()).toEqual(['examples', 'finder']);
  });

  it('refuses an entry that exports neither createInstance nor mount', () => {
    expect(() => definitionFromManifest(parseAppManifest(pkgJson()), {}, ICON, 'installed', () => ({}) as AppInstance)).toThrow('neither createInstance nor mount');
  });
});

describe('install specs and imports', () => {
  it('tells npm packages, folders and URLs apart, and finds the package name', () => {
    expect(specKind('lifo-app-clock')).toBe('npm');
    expect(specKind('/home/user/clock')).toBe('path');
    expect(specKind('https://example.com/app.tgz')).toBe('url');
    expect(packageNameFromSpec('lifo-app-clock@1.2.0')).toBe('lifo-app-clock');
    expect(packageNameFromSpec('@me/app@^1')).toBe('@me/app');
    expect(packageNameFromSpec('@me/app')).toBe('@me/app');
  });

  it('rewrites bare imports to the CDN and leaves relative and URL imports', () => {
    const out = rewriteBareImports(`import a from 'preact';\nimport b from './b.js';\nimport c from "https://x.dev/c.js";\nconst d = await import('date-fns');`);
    expect(out).toContain(`from 'https://esm.sh/preact'`);
    expect(out).toContain(`from './b.js'`);
    expect(out).toContain(`from "https://x.dev/c.js"`);
    expect(out).toContain(`import('https://esm.sh/date-fns')`);
  });
});

describe('app packages in the box', () => {
  let vfs: VFS;
  let registry: AppRegistry;
  let bus: EventBus;
  let pinned: string[];
  let commands: Map<string, string>;
  let events: string[];
  let runs: string[];
  let quit: string[];
  let pkgs: AppPackages;

  beforeEach(() => {
    vfs = new VFS();
    registry = new AppRegistry();
    bus = new EventBus();
    pinned = ['finder'];
    commands = new Map();
    events = [];
    runs = [];
    quit = [];
    registry.register({ id: 'finder', name: 'Finder', icon: ICON, createInstance: () => ({}) as AppInstance }, { builtin: true });
    for (const ev of ['app:register', 'app:unregister', 'dock:change'] as const) bus.on(ev, (d) => events.push(`${ev}${'appId' in d ? ':' + d.appId : ''}`));
    pkgs = new AppPackages({
      vfs: vfs as never,
      registry,
      bus,
      pinned,
      importModule: (src) => dataImport(src),
      fileUrl: () => 'blob:icon',
      run: async (line) => {
        runs.push(line);
        // Stands in for the box's npm: put the package where `npm install -g` would.
        const name = line.replace('npm install -g ', '').replace(/@[^@/]*$/, '');
        if (name === 'nope') return { exitCode: 1, stdout: '', stderr: 'npm error 404 Not Found: nope' };
        writePackage(vfs, `${GLOBAL_MODULES}/${name}`, pkgJson({ name }));
        return { exitCode: 0, stdout: `added 1 package`, stderr: '' };
      },
      registerCommand: (name, file) => void commands.set(name, file),
      registerCommandImpl: (name) => void commands.set(name, '(module)'),
      hasCommand: (name) => commands.has(name),
      unregisterCommand: (name) => void commands.delete(name),
      context: () => ({}) as never,
      quit: async (id) => void quit.push(id),
      contentInstance: (appId) => ({ appId, mount() {}, unmount() {}, getTitle: () => appId }) as AppInstance,
    });
  });

  it('installs from a folder into its bundle, /Applications/<Name>.app: registered, pinned, its command added', async () => {
    writePackage(vfs, '/home/user/clock');
    vfs.mkdir('/home/user/clock/node_modules/dev', { recursive: true });
    const def = await pkgs.install('/home/user/clock');
    const dir = `${APPLICATIONS}/Clock.app`;
    expect(def).toMatchObject({ id: 'clock', name: 'Clock', source: 'installed', packageDir: dir, size: { width: 300, height: 180 } });
    expect(def.icon).toBe(ICON);
    expect(vfs.readFileString(`${dir}/app.js`)).toBe(CLOCK_JS);
    expect(vfs.exists(`${dir}/node_modules`)).toBe(false);
    expect(registry.get('clock')?.source).toBe('installed');
    expect(pinned).toEqual(['finder', 'clock']);
    expect(commands.get('clock')).toBe(`${dir}/cli.js`);
    expect(events).toEqual(['app:register:clock', 'dock:change']);
    // The entry's mount form becomes a working instance.
    expect(def.createInstance({} as never).appId).toBe('clock');
  });

  it("installs from npm through the box's npm install -g, then moves the package into its bundle", async () => {
    const def = await pkgs.install('lifo-app-clock@1.0.0');
    expect(runs).toEqual(['npm install -g lifo-app-clock@1.0.0']);
    expect(def.packageDir).toBe(`${APPLICATIONS}/Clock.app`);
    expect(vfs.exists(`${GLOBAL_MODULES}/lifo-app-clock`)).toBe(false); // node_modules isn't saved with the box
    await expect(pkgs.install('nope')).rejects.toMatchObject({ code: 'not_found', message: expect.stringContaining('404') });
  });

  it('uninstalls: windows closed, command, bundle and Dock entry gone', async () => {
    writePackage(vfs, '/home/user/clock');
    await pkgs.install('/home/user/clock');
    events.length = 0;
    expect(await pkgs.uninstall('clock')).toBe(true);
    expect(quit).toEqual(['clock']);
    expect(registry.get('clock')).toBeUndefined();
    expect(vfs.exists(`${APPLICATIONS}/Clock.app`)).toBe(false);
    expect(commands.has('clock')).toBe(false);
    expect(pinned).toEqual(['finder']);
    expect(events).toEqual(['app:unregister:clock', 'dock:change']);
    expect(await pkgs.uninstall('clock')).toBe(false);
    await expect(pkgs.uninstall('finder')).rejects.toMatchObject({ code: 'refused' });
  });

  it('finds apps that appear behind its back (a bundle copied in, npm install -g in a Terminal) and notices them go', async () => {
    writePackage(vfs, `${APPLICATIONS}/Clock.app`);
    writePackage(vfs, `${GLOBAL_MODULES}/@me/notes`, pkgJson({ name: '@me/notes' }, { id: 'notes', name: 'Notes', dock: false }));
    vfs.mkdir(`${GLOBAL_MODULES}/left-pad`, { recursive: true });
    vfs.writeFile(`${GLOBAL_MODULES}/left-pad/package.json`, '{"name":"left-pad"}');
    expect(await pkgs.scan()).toEqual({ added: ['clock', 'notes'], removed: [], errors: [] });
    expect(registry.get('notes')?.packageDir).toBe(`${APPLICATIONS}/Notes.app`);
    expect(vfs.exists(`${GLOBAL_MODULES}/@me/notes`)).toBe(false);
    expect(vfs.exists(`${GLOBAL_MODULES}/left-pad`)).toBe(true); // not an app: left alone
    expect((await pkgs.scan()).added).toEqual([]); // nothing new
    vfs.rmdirRecursive(`${APPLICATIONS}/Clock.app`); // say, moved to the Trash in Finder
    const r = await pkgs.scan();
    expect(r.removed).toEqual(['clock']);
    expect(registry.get('clock')).toBeUndefined();
  });

  it('reports a broken package without stopping the others', async () => {
    writePackage(vfs, `${APPLICATIONS}/Clock.app`);
    writePackage(vfs, `${APPLICATIONS}/Broken.app`, pkgJson({ name: 'broken' }, { id: 'broken', name: 'Broken' }), 'export const nothing = 1;');
    const r = await pkgs.scan();
    expect(r.added).toEqual(['clock']);
    expect(r.errors[0]).toContain('neither createInstance nor mount');
  });

  it('gives an app whose name is taken a bundle with its id in the name', async () => {
    writePackage(vfs, '/home/user/clock');
    writePackage(vfs, '/home/user/other', pkgJson({ name: 'other-clock' }, { id: 'otherclock', name: 'Clock' }));
    await pkgs.install('/home/user/clock');
    expect((await pkgs.install('/home/user/other')).packageDir).toBe(`${APPLICATIONS}/Clock (otherclock).app`);
  });

  it("won't take a built-in app's id, and says what's wrong with a folder that isn't an app", async () => {
    writePackage(vfs, '/home/user/fake', pkgJson({ name: 'fake-finder' }, { id: 'finder', name: 'Not Finder' }));
    await expect(pkgs.install('/home/user/fake')).rejects.toMatchObject({ code: 'refused' });
    vfs.mkdir('/home/user/plain', { recursive: true });
    vfs.writeFile('/home/user/plain/package.json', '{"name":"plain"}');
    await expect(pkgs.install('/home/user/plain')).rejects.toThrow('no "lifo.app"');
    await expect(pkgs.install('/home/user/missing')).rejects.toMatchObject({ code: 'not_found' });
    await expect(pkgs.install('https://example.com/app.tgz')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('writes the system apps into /System/Applications once per version, and links them from /Applications', async () => {
    const bundles = BUNDLED.map(systemBundleFiles);
    let fetched = 0;
    const fetchBytes = async () => (fetched++, new Uint8Array([82, 73, 70, 70]));
    // An older desktop wrote real folders into /Applications; a link replaces them.
    vfs.mkdir(`${APPLICATIONS}/Finder.app`, { recursive: true });
    vfs.writeFile(`${APPLICATIONS}/Finder.app/package.json`, JSON.stringify(MANIFESTS['../../apps/finder/package.json']));
    expect(await pkgs.materializeSystem(bundles, 'v1', fetchBytes)).toBe(true);
    expect(fetched).toBe(1); // Firefox's WebP icon
    const code = `${SYSTEM_APPLICATIONS}/Code.app`;
    expect(vfs.readdirStat(code).map((e) => e.name).sort()).toEqual(['app.js', 'icon.svg', 'package.json']);
    const pkg = JSON.parse(vfs.readFileString(`${code}/package.json`));
    expect(pkg.lifo.app).toMatchObject({ id: 'code', entry: 'app.js' });
    expect(JSON.parse(vfs.readFileString(`${SYSTEM_APPLICATIONS}/Firefox.app/package.json`)).lifo.commands).toEqual({ browser: 'app.js' });
    expect(vfs.readFile(`${SYSTEM_APPLICATIONS}/Firefox.app/icon.webp`)).toEqual(new Uint8Array([82, 73, 70, 70]));
    expect(vfs.readlink(`${APPLICATIONS}/Code.app`)).toBe(code);
    expect(vfs.readlink(`${APPLICATIONS}/Finder.app`)).toBe(`${SYSTEM_APPLICATIONS}/Finder.app`);
    expect(vfs.exists(`${APPLICATIONS}/About This Box.app`)).toBe(false); // hidden
    expect(pkgs.appIdAt(`${APPLICATIONS}/Code.app`)).toBe('code');
    // Same version: nothing is rewritten.
    vfs.writeFile(`${code}/marker`, 'x');
    expect(await pkgs.materializeSystem(bundles, 'v1', fetchBytes)).toBe(false);
    expect(vfs.exists(`${code}/marker`)).toBe(true);
    // A new version replaces them.
    expect(await pkgs.materializeSystem(bundles, 'v2', fetchBytes)).toBe(true);
    expect(vfs.exists(`${code}/marker`)).toBe(false);
    // The system apps' links aren't installed apps.
    expect(pkgs.appDirs()).toEqual([]);
  });

  it('loads the system apps from the box through the same loader, their code from the desktop', async () => {
    const created: string[] = [];
    (globalThis as Record<string, unknown>)[SYSTEM_MODULES] = Object.fromEntries(
      BUNDLED.map((a) => [a.manifest.id, { createInstance: () => (created.push(a.manifest.id), { appId: a.manifest.id }), commands: a.manifest.id === 'firefox' ? () => ({ browser: async () => 0 }) : undefined }]),
    );
    await pkgs.materializeSystem(BUNDLED.map(systemBundleFiles), 'v1', async () => new Uint8Array([1]));
    const defs = await pkgs.loadSystem(['finder', 'examples', 'terminal']);
    expect(defs.slice(0, 3).map((d) => d.id)).toEqual(['finder', 'examples', 'terminal']);
    expect(defs).toHaveLength(10);
    const code = defs.find((d) => d.id === 'code')!;
    expect(code).toMatchObject({ source: 'builtin', packageDir: `${SYSTEM_APPLICATIONS}/Code.app`, singleton: true });
    expect(code.icon.startsWith('<svg')).toBe(true);
    expect(defs.find((d) => d.id === 'firefox')!.icon).toContain('blob:icon'); // the WebP, from the box
    code.createInstance({} as never);
    expect(created).toEqual(['code']);
    // Firefox's `browser` comes from its module; a command already there (a Lifo package's) wins for system apps.
    const firefox = defs.find((d) => d.id === 'firefox')!;
    pkgs.registerCommands(firefox);
    expect(commands.get('browser')).toBe('(module)');
    commands.set('browser', '/usr/lib/node_modules/other/browser.js');
    pkgs.registerCommands(firefox);
    expect(commands.get('browser')).toBe('/usr/lib/node_modules/other/browser.js');
    delete (globalThis as Record<string, unknown>)[SYSTEM_MODULES];
  });

  it("a system app's entry says so when it's loaded outside the desktop", async () => {
    await pkgs.materializeSystem(BUNDLED.map(systemBundleFiles), 'v1', async () => new Uint8Array([1]));
    // (A distinct source: Node caches data: URL modules by their text; the page's blob URLs are unique.)
    const entry = `${SYSTEM_APPLICATIONS}/Code.app/app.js`;
    vfs.writeFile(entry, vfs.readFileString(entry) + '// outside\n');
    await expect(pkgs.load(`${SYSTEM_APPLICATIONS}/Code.app`, 'builtin')).rejects.toThrow('Code is part of Lifo Desktop and runs only there');
  });
});
