/**
 * bun and bunx for Lifo: Bun's CLI, run on the box's npm, npx and node.
 *
 * Real Bun is a native binary (Zig and JavaScriptCore) with no WebAssembly build, so this
 * package maps its commands onto what a box already runs:
 *
 *   bun install | i [pkgs]         npm install (-d/-D/--dev, -E/--exact, --optional, --peer, -g)
 *   bun add | a <pkgs>             npm install <pkgs>
 *   bun remove | rm <pkgs>         npm uninstall <pkgs>
 *   bun update [pkgs] [--latest]   reinstall within the ranges; named packages go to their latest
 *   bun run <script|file|bin>      the package.json script, node <file> (TypeScript and JSX too),
 *                                  or a command from node_modules
 *   bun <script|file>              the same, without `run`
 *   bun x | bunx <pkg> [args]      npx
 *   bun create <template> [args]   create-<template> through npx (bun create vite my-app)
 *   bun init [dir]                 a blank TypeScript project, then bun install
 *   bun pm ls|bin|cache|pack       npm ls, the bin directory, the npx cache, npm pack
 *   bun info <pkg>                 npm info
 *   bun exec "<command>"           the box's shell
 *
 * It runs those as command lines in the box's shell (ctx.runInherited), as a person would type
 * them, so it uses nothing from Lifo's internals and installs like any other Lifo package.
 *
 * Every run sets npm_config_user_agent to Bun's, so create-next-app, create-vite and the
 * TanStack CLI pick bun (and run `bun install`) as they do on a real machine. As in Bun, running
 * a script or a file loads .env, .env.<NODE_ENV> and .env.local.
 *
 * Not here yet: Bun's own APIs (Bun.serve, Bun.file, bun:sqlite), bun test and bun build.
 */

import type { CommandContext } from '@lifo-sh/core';
import { resolve, join, basename, dirname } from './path.js';

/** The Bun release whose CLI this maps (bun --version). */
export const BUN_VERSION = '1.4.5';
export const BUN_USER_AGENT = `bun/${BUN_VERSION} npm/? node/v24.3.0 linux x64`;

const NOTE = "💡 bun in a Lifo box runs on Lifo's npm and node (Bun itself is a native binary). Bun's own APIs (Bun.serve, bun:sqlite), bun test and bun build aren't here yet.\n";

const USAGE = `Bun in a Lifo box: Bun's CLI on Lifo's npm and node.

Usage: bun <command> [...flags] [...args]

Commands:
  run       ./my-script.ts     Run a file (TypeScript and JSX included) or a package.json script
  <file>    ./index.tsx        Run a file, like bun run
  <script>  dev                Run a package.json script, like bun run
  x         prettier           Run a package's command, installing it if needed (also bunx)
  exec      "echo hi"          Run a command in the box's shell

  install                      Install the dependencies in package.json (bun i)
  add       react              Add a dependency (-d dev, -E exact, --optional, --peer, -g global)
  remove    react              Remove a dependency (bun rm)
  update    [react] [--latest] Update dependencies
  info      react              Show a package's details from the registry
  pm        ls | bin | cache   Package manager utilities

  init      [dir]              Start a blank TypeScript project
  create    vite my-app        Run a create-<template> package (bunx create-vite my-app)

Flags:
  --cwd <dir>                  Run in another directory
  --env-file <file>            Load this env file instead of .env, .env.<NODE_ENV>, .env.local
  -e, --eval <code>            Evaluate code
  -p, --print <code>           Evaluate code and print the result
  -v, --version                Print the version

Not in a box yet: Bun's own APIs (Bun.serve, Bun.file, bun:sqlite), bun test, bun build,
bun create <github-user/repo>, workspaces (--filter).
`;

const BUNX_USAGE = `Usage: bunx [--bun] [-p <package>] <package>[@version] [args...]

Runs a package's command, installing it into a cache if the project doesn't have it (npx in a box).
`;

// Global and run flags that take a value (skipped together with it unless handled).
const VALUE_FLAGS = new Set([
	'--define', '-d', '--preload', '-r', '--require', '--import', '--conditions', '--tsconfig-override',
	'--jsx-factory', '--jsx-fragment', '--jsx-import-source', '--jsx-runtime', '--main-fields',
	'--extension-order', '--loader', '-l', '--port', '--shell', '--elide-lines', '--config', '-c',
	'--console-depth', '--max-http-header-size', '--dns-result-order', '--title', '--unhandled-rejections',
]);

// Install flags that take a value; --registry is passed on, the rest don't apply in a box.
const INSTALL_VALUE_FLAGS = new Set([
	'--registry', '--cwd', '--backend', '--cache-dir', '--linker', '--omit', '--concurrent-scripts',
	'--network-concurrency', '--config', '-c', '--filter', '-F', '--ca', '--cafile', '--minimum-release-age',
]);

type Env = Record<string, string>;

/** A bun run: the command's context with bun's cwd and env, plus the env the shell gave it. */
interface Ctx extends CommandContext {
	/** The environment the shell started bun with; children inherit it, so only changes are passed. */
	shellEnv: Env;
}

interface PackageJson {
	name?: string;
	main?: unknown;
	module?: unknown;
	scripts?: Record<string, string>;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	bin?: string | Record<string, string>;
	[key: string]: unknown;
}

interface RunFlags {
	cwd?: string;
	envFiles: string[];
	watch: boolean;
	ifPresent: boolean;
	filter: boolean;
	eval?: string;
	print?: string;
}

// ── Running commands in the box's shell ──

/** A word for the shell, quoted when it needs to be. */
export function quote(word: string): string {
	return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Run a command line in the box's shell, with `env`'s differences from bun's own env set on it. */
async function shLine(c: Ctx, line: string, env: Env = c.env): Promise<number> {
	if (!c.runInherited) {
		c.stderr.write("bun: this shell can't run other commands for bun\n");
		return 1;
	}
	const assignments = Object.entries(env)
		.filter(([name, value]) => c.shellEnv[name] !== value && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
		.map(([name, value]) => `${name}=${quote(value)} `);
	return c.runInherited(assignments.join('') + line, { cwd: c.cwd });
}

/** Run a command (npm, npx, node) with these arguments in the box's shell. */
function sh(c: Ctx, argv: string[], env: Env = c.env): Promise<number> {
	return shLine(c, argv.map(quote).join(' '), env);
}

// ── Files ──

function isFile(c: Ctx, path: string): boolean {
	try {
		return c.vfs.stat(path).type === 'file';
	} catch {
		return false;
	}
}

function readJson<T>(c: Ctx, path: string): T | null {
	try {
		return JSON.parse(c.vfs.readFileString(path)) as T;
	} catch {
		return null;
	}
}

function readPackageJson(c: Ctx): PackageJson | null {
	return readJson<PackageJson>(c, join(c.cwd, 'package.json'));
}

function writePackageJson(c: Ctx, pkg: object): void {
	c.vfs.writeFile(join(c.cwd, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
}

/** The name in a package spec: `react@19` → `react`, `@types/node@22` → `@types/node`. */
export function packageName(spec: string): string {
	const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0);
	return at === -1 ? spec : spec.slice(0, at);
}

/**
 * The package `bun create <template>` runs, by the rule npm and Bun share:
 * `vite@latest` → `create-vite@latest`, `@scope/foo` → `@scope/create-foo`, `@scope` → `@scope/create`.
 */
export function initializerPackage(template: string): string {
	const name = packageName(template);
	const version = template.slice(name.length);
	if (!name.startsWith('@')) return `create-${name}${version}`;
	const slash = name.indexOf('/');
	return slash === -1 ? `${name}/create${version}` : `${name.slice(0, slash)}/create-${name.slice(slash + 1)}${version}`;
}

/** The script of a command named `name` from a package in node_modules, here or above. */
function findLocalBin(c: Ctx, name: string): string | null {
	const binOf = (dir: string): string | null => {
		const pkg = readJson<PackageJson>(c, join(dir, 'package.json'));
		if (!pkg?.bin) return null;
		const bin = typeof pkg.bin === 'string' ? { [basename(pkg.name ?? '')]: pkg.bin } : pkg.bin;
		return bin[name] ? resolve(dir, bin[name]) : null;
	};
	for (let dir = c.cwd; ; dir = dirname(dir)) {
		const modules = join(dir, 'node_modules');
		if (c.vfs.exists(modules)) {
			// Most commands are named after their package (vite, next); check that one first.
			const own = binOf(join(modules, name));
			if (own) return own;
			const dirs: string[] = [];
			try {
				for (const entry of c.vfs.readdir(modules)) {
					if (entry.name.startsWith('.')) continue;
					if (!entry.name.startsWith('@')) { dirs.push(join(modules, entry.name)); continue; }
					try {
						for (const scoped of c.vfs.readdir(join(modules, entry.name))) dirs.push(join(modules, entry.name, scoped.name));
					} catch { /* not a directory */ }
				}
			} catch { /* unreadable */ }
			for (const d of dirs) {
				const bin = binOf(d);
				if (bin) return bin;
			}
		}
		if (dir === '/') return null;
	}
}

// ── Environment ──

/** Parse a dotenv file: KEY=value lines, `export` prefixes, quotes, comments, ${VAR} expansion. */
export function parseDotEnv(text: string, lookup: (name: string) => string | undefined = () => undefined): Env {
	const out: Env = {};
	const expand = (v: string) => v.replace(/\\?\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, name: string) =>
		m.startsWith('\\') ? m.slice(1) : (out[name] ?? lookup(name) ?? ''));
	const re = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`]*`|[^\n#]*)?\s*(?:#.*)?$/gm;
	for (let m = re.exec(text); m; m = re.exec(text)) {
		let v = (m[2] ?? '').trim();
		const q = v[0];
		if (q === "'" || q === '`') v = v.slice(1, -1);
		else if (q === '"') v = expand(v.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"'));
		else v = expand(v);
		out[m[1]] = v;
	}
	return out;
}

/** The env Bun gives a script or a file: .env files under the process env (which wins). */
function envWithDotEnv(c: Ctx, files: string[]): Env {
	const nodeEnv = c.env.NODE_ENV || 'development';
	const names = files.length > 0 ? files : ['.env', `.env.${nodeEnv}`, ...(nodeEnv === 'test' ? [] : ['.env.local'])];
	const loaded: Env = {};
	for (const name of names) {
		const path = resolve(c.cwd, name);
		if (!c.vfs.exists(path)) continue;
		try {
			Object.assign(loaded, parseDotEnv(c.vfs.readFileString(path), (k) => c.env[k] ?? loaded[k]));
		} catch { /* unreadable: skip */ }
	}
	return { ...loaded, ...c.env };
}

// ── Flags ──

/** Parse the flags in front of a command or a run target; returns the flags and what's left. */
function parseRunFlags(args: string[], flags: RunFlags = { envFiles: [], watch: false, ifPresent: false, filter: false }): { flags: RunFlags; rest: string[] } {
	let i = 0;
	const value = (a: string, name: string): string | undefined => {
		if (a.startsWith(name + '=')) return a.slice(name.length + 1);
		return args[++i];
	};
	for (; i < args.length; i++) {
		const a = args[i];
		if (!a.startsWith('-') || a === '-') break;
		if (a === '--') { i++; break; }
		const name = a.includes('=') ? a.slice(0, a.indexOf('=')) : a;
		if (a === '-v' || a === '--version' || a === '--revision' || a === '-h' || a === '--help') break;
		if (name === '--cwd') flags.cwd = value(a, name);
		else if (name === '--env-file') { const f = value(a, name); if (f) flags.envFiles.push(f); }
		else if (name === '-e' || name === '--eval') flags.eval = value(a, name);
		else if (name === '-p' || name === '--print') flags.print = value(a, name);
		else if (name === '--filter' || name === '-F') { flags.filter = true; value(a, name); }
		else if (a === '--watch' || a === '--hot') flags.watch = true;
		else if (a === '--if-present') flags.ifPresent = true;
		else if (VALUE_FLAGS.has(name) && !a.includes('=')) i++;
		// Every other flag (--bun, --smol, --silent, --no-install, ...) changes nothing in a box.
	}
	return { flags, rest: args.slice(i) };
}

const header = (c: Ctx, sub: string) => c.stdout.write(`bun ${sub} v${BUN_VERSION} (lifo)\n\n`);

const unavailable = (c: Ctx, what: string, hint: string): number => {
	c.stderr.write(`bun ${what} isn't available in a Lifo box yet. ${hint}\n`);
	return 1;
};

// ── Packages ──

async function install(c: Ctx, args: string[], sub: 'install' | 'add'): Promise<number> {
	const pkgs: string[] = [];
	let dev = false, exact = false, optional = false, peer = false, global = false;
	let env = c.env;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === '-d' || a === '-D' || a === '--dev' || a === '--development' || a === '--save-dev') dev = true;
		else if (a === '-E' || a === '--exact') exact = true;
		else if (a === '--optional') optional = true;
		else if (a === '--peer') peer = true;
		else if (a === '-g' || a === '--global') global = true;
		else if (a === '--registry' || a.startsWith('--registry=')) {
			const url = a.includes('=') ? a.slice(11) : args[++i];
			if (url) env = { ...env, NPM_REGISTRY: url };
		} else if (INSTALL_VALUE_FLAGS.has(a)) i++;
		else if (!a.startsWith('-')) pkgs.push(a);
	}
	if (sub === 'add' && pkgs.length === 0) {
		c.stderr.write('error: no package specified (bun add <package>)\n');
		return 1;
	}
	header(c, sub);
	const code = await sh(c, ['npm', 'install', ...(global ? ['-g'] : []), ...(dev ? ['-D'] : []), ...pkgs], env);
	if (code !== 0 || global || pkgs.length === 0 || !(exact || optional || peer)) return code;
	// npm saved ^<version> under dependencies; Bun's flags change the range or the section.
	const pkg = readPackageJson(c);
	if (!pkg) return code;
	const sections = pkg as unknown as Record<string, Record<string, string> | undefined>;
	const from = dev ? 'devDependencies' : 'dependencies';
	const to = optional ? 'optionalDependencies' : peer ? 'peerDependencies' : from;
	for (const spec of pkgs) {
		const name = packageName(spec);
		const deps = sections[from];
		if (!deps || deps[name] === undefined) continue;
		const range = exact ? deps[name].replace(/^[\^~]/, '') : deps[name];
		delete deps[name];
		(sections[to] ??= {})[name] = range;
	}
	writePackageJson(c, pkg);
	return code;
}

async function remove(c: Ctx, args: string[]): Promise<number> {
	const global = args.includes('-g') || args.includes('--global');
	const pkgs = args.filter((a) => !a.startsWith('-'));
	if (pkgs.length === 0) {
		c.stderr.write('error: no package specified (bun remove <package>)\n');
		return 1;
	}
	header(c, 'remove');
	return sh(c, ['npm', 'uninstall', ...(global ? ['-g'] : []), ...pkgs]);
}

async function update(c: Ctx, args: string[]): Promise<number> {
	const latest = args.includes('--latest');
	const named = args.filter((a) => !a.startsWith('-'));
	const pkg = readPackageJson(c);
	if (!pkg) {
		c.stderr.write('error: no package.json in this directory\n');
		return 1;
	}
	const dev = pkg.devDependencies ?? {};
	const deps = pkg.dependencies ?? {};
	header(c, 'update');
	if (named.length === 0 && !latest) {
		// Within the ranges: drop the installed copies so npm resolves each one again.
		for (const name of [...Object.keys(deps), ...Object.keys(dev)]) {
			try { c.vfs.rmdirRecursive(join(c.cwd, 'node_modules', name)); } catch { /* not installed */ }
		}
		return sh(c, ['npm', 'install']);
	}
	// Named packages (or every one with --latest) move to their latest version.
	const names = named.length > 0 ? named.map(packageName) : [...Object.keys(deps), ...Object.keys(dev)];
	const toLatest = (n: string) => `${n}@latest`;
	const devNames = names.filter((n) => dev[n] !== undefined);
	const prodNames = names.filter((n) => dev[n] === undefined);
	if (prodNames.length > 0) {
		const code = await sh(c, ['npm', 'install', ...prodNames.map(toLatest)]);
		if (code !== 0) return code;
	}
	if (devNames.length > 0) return sh(c, ['npm', 'install', '-D', ...devNames.map(toLatest)]);
	return 0;
}

// ── Running ──

function findFile(c: Ctx, target: string): string | null {
	const abs = resolve(c.cwd, target);
	if (isFile(c, abs)) return abs;
	// A path without its extension (bun ./index): the extensions Bun tries, in its order.
	if (/^\.{0,2}\//.test(target)) {
		for (const ext of ['.tsx', '.jsx', '.ts', '.mjs', '.js', '.mts', '.cjs', '.cts']) if (isFile(c, abs + ext)) return abs + ext;
	}
	return null;
}

const watchNote = (c: Ctx, flags: RunFlags) => {
	if (flags.watch) c.stderr.write('💡 --watch/--hot: not in a box yet; running once.\n');
};

async function runFile(c: Ctx, file: string, args: string[], flags: RunFlags): Promise<number> {
	try {
		const src = c.vfs.readFileString(file);
		if (/\bBun\.[A-Za-z]|\bfrom\s*["']bun(?::[\w-]+)?["']|\brequire\(\s*["']bun(?::[\w-]+)?["']\s*\)/.test(src)) {
			c.stderr.write(`💡 ${basename(file)} uses Bun's own APIs (Bun.serve, bun:sqlite, ...), which a Lifo box doesn't have yet; it fails where it calls them.\n`);
		}
	} catch { /* node reports it */ }
	watchNote(c, flags);
	return sh(c, ['node', file, ...args], envWithDotEnv(c, flags.envFiles));
}

/**
 * A package.json script, with its pre and post scripts, as `bun run` does: each prints
 * `$ <script>` and runs through npm (which puts node_modules' commands on hand), npm's own
 * banner and hooks turned off.
 */
async function runScript(c: Ctx, pkg: PackageJson, name: string, args: string[], flags: RunFlags): Promise<number> {
	watchNote(c, flags);
	const env = envWithDotEnv(c, flags.envFiles);
	const scripts = pkg.scripts ?? {};
	const steps: [string, string[]][] = [];
	if (scripts[`pre${name}`] !== undefined && !name.startsWith('pre')) steps.push([`pre${name}`, []]);
	steps.push([name, args]);
	if (scripts[`post${name}`] !== undefined && !name.startsWith('post')) steps.push([`post${name}`, []]);
	for (const [step, extra] of steps) {
		if (!scripts[step]) continue;
		const shown = [scripts[step], ...extra.map(quote)].join(' ');
		c.stderr.write(c.stderr.isTTY ? `\x1b[2m$ ${shown}\x1b[22m\n` : `$ ${shown}\n`);
		const code = await sh(c, ['npm', 'run', '--silent', '--ignore-scripts', step, ...(extra.length > 0 ? ['--', ...extra] : [])], env);
		if (code !== 0) return code;
	}
	return 0;
}

/** `bun run <target>` / `bun <target>`: a script, then a file, then a command from node_modules. */
async function runTarget(c: Ctx, target: string, args: string[], flags: RunFlags): Promise<number> {
	const pkg = readPackageJson(c);
	if (pkg?.scripts?.[target] !== undefined) return runScript(c, pkg, target, args, flags);
	const file = findFile(c, target);
	if (file) return runFile(c, file, args, flags);
	const bin = findLocalBin(c, target);
	if (bin) return sh(c, ['node', bin, ...args], envWithDotEnv(c, flags.envFiles));
	if (flags.ifPresent) return 0;
	c.stderr.write(`error: Script not found "${target}"\n`);
	return 1;
}

function listScripts(c: Ctx): number {
	const scripts = readPackageJson(c)?.scripts ?? {};
	const names = Object.keys(scripts);
	c.stdout.write(`bun run v${BUN_VERSION} (lifo)\n\n`);
	if (names.length === 0) {
		c.stdout.write('No scripts in package.json. Run a file with: bun run ./index.ts\n');
		return 0;
	}
	c.stdout.write('package.json scripts:\n');
	for (const n of names) c.stdout.write(`  bun run ${n}\n    ${scripts[n]}\n`);
	return 0;
}

// ── Projects ──

async function create(c: Ctx, args: string[]): Promise<number> {
	const at = args.findIndex((a) => !a.startsWith('-'));
	const template = at === -1 ? undefined : args[at];
	if (!template) {
		c.stderr.write('Usage: bun create <template> [...args]   (e.g. bun create vite my-app)\n');
		return 1;
	}
	if (/^\.{0,2}\//.test(template) || /\.[jt]sx?$/.test(template)) {
		c.stderr.write(`bun create ${template}: scaffolding from a component file isn't available in a box yet.\n`);
		return 1;
	}
	if (!template.startsWith('@') && /^[\w.-]+\/[\w.-]+$/.test(template)) {
		c.stderr.write(`bun create ${template}: GitHub templates aren't available in a box yet. Clone it with git, then run bun install.\n`);
		return 1;
	}
	return bunx(c, [initializerPackage(template), ...args.slice(at + 1)]);
}

async function init(c: Ctx, args: string[]): Promise<number> {
	const positional = args.filter((a) => !a.startsWith('-'));
	if (args.some((a) => a.startsWith('--react'))) {
		c.stderr.write("💡 bun init --react isn't available in a box yet; starting a blank project (bun create vite my-app --template react-ts gives you React).\n");
	}
	const dir = positional[0] ? resolve(c.cwd, positional[0]) : c.cwd;
	try { c.vfs.mkdir(dir, { recursive: true }); } catch { /* exists */ }
	const at: Ctx = { ...c, cwd: dir };
	const name = basename(dir).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+/, '') || 'project';
	const written: string[] = [];
	const write = (file: string, content: string, label = file) => {
		const path = join(dir, file);
		if (c.vfs.exists(path)) return;
		try { c.vfs.mkdir(dirname(path), { recursive: true }); } catch { /* exists */ }
		c.vfs.writeFile(path, content);
		written.push(label);
	};
	const existing = readPackageJson(at);
	const entry = typeof existing?.module === 'string' ? existing.module : (typeof existing?.main === 'string' ? existing.main : 'index.ts');
	write('package.json', JSON.stringify({
		name, module: 'index.ts', type: 'module', private: true,
		devDependencies: { '@types/bun': 'latest' },
		peerDependencies: { typescript: '^5' },
	}, null, 2) + '\n');
	write('.gitignore', GITIGNORE);
	write(entry, 'console.log("Hello via Bun!");\n');
	write('tsconfig.json', TSCONFIG, 'tsconfig.json (for editor autocomplete)');
	write('README.md', readme(name, entry));
	c.stdout.write(`bun init v${BUN_VERSION} (lifo)\n\n`);
	for (const f of written) c.stdout.write(` + ${f}\n`);
	if (written.length === 0) c.stdout.write(' (nothing to add: the project already has these files)\n');
	c.stdout.write(`\nTo get started, run:\n\n    ${dir === c.cwd ? '' : `cd ${positional[0]} && `}bun run ${entry}\n\n`);
	const code = await install(at, [], 'install');
	if (code !== 0) c.stderr.write('bun init: the project is ready, but installing its dependencies failed (run bun install to retry).\n');
	return 0;
}

async function pm(c: Ctx, args: string[]): Promise<number> {
	const [sub, ...rest] = args;
	const global = rest.includes('-g') || rest.includes('--global');
	switch (sub) {
		case 'ls':
			return sh(c, ['npm', 'ls', ...(global ? ['-g'] : [])]);
		case 'bin':
			c.stdout.write((global ? '/usr/bin' : join(c.cwd, 'node_modules', '.bin')) + '\n');
			return 0;
		case 'cache':
			if (rest[0] === 'rm') {
				try { c.vfs.rmdirRecursive('/tmp/.npx-cache'); } catch { /* empty */ }
				c.stdout.write('Cleared the bunx cache\n');
				return 0;
			}
			c.stdout.write('/tmp/.npx-cache\n');
			return 0;
		case 'pack':
			return sh(c, ['npm', 'pack']);
		default:
			c.stderr.write(`bun pm ${sub ?? ''}: in a box, bun pm has ls, bin, cache and pack.\n`);
			return 1;
	}
}

async function bunx(c: Ctx, args: string[]): Promise<number> {
	const out: string[] = ['-y'];
	let i = 0;
	for (; i < args.length; i++) {
		const a = args[i];
		if (a === '-p' || a === '--package') { if (args[i + 1]) out.push('--package', args[++i]); }
		else if (a.startsWith('--package=')) out.push(a);
		else if (a === '-h' || a === '--help') { c.stdout.write(BUNX_USAGE); return 0; }
		else if (!a.startsWith('-')) break;
		// --bun, --silent, --verbose, --no-install: nothing to change in a box
	}
	if (i >= args.length) {
		c.stderr.write(BUNX_USAGE);
		return 1;
	}
	return sh(c, ['npx', ...out, ...args.slice(i)]);
}

// ── The commands ──

// Boxes that have seen the note, keyed by their filesystem, so it shows once per box. Kept on
// globalThis: `lifo install bun` loads this module afresh for every run.
const NOTED = Symbol.for('lifo-pkg-bun.noted');
const noted: WeakSet<object> = ((globalThis as Record<symbol, unknown>)[NOTED] ??= new WeakSet<object>()) as WeakSet<object>;

/** Bun's context for a run: its cwd and env (Bun's user agent), and the env the shell gave it. */
function bunContext(ctx: CommandContext, cwd?: string): Ctx {
	return {
		...ctx,
		shellEnv: ctx.env,
		cwd: cwd ? resolve(ctx.cwd, cwd) : ctx.cwd,
		env: { ...ctx.env, npm_config_user_agent: BUN_USER_AGENT },
	};
}

function note(ctx: CommandContext): void {
	if (noted.has(ctx.vfs)) return;
	noted.add(ctx.vfs);
	ctx.stderr.write(NOTE);
}

export async function bun(ctx: CommandContext): Promise<number> {
	const { flags, rest } = parseRunFlags(ctx.args);
	const [sub, ...args] = rest;
	if (sub === '-v' || sub === '--version') { ctx.stdout.write(BUN_VERSION + '\n'); return 0; }
	if (sub === '--revision') { ctx.stdout.write(`${BUN_VERSION}+lifo\n`); return 0; }
	if ((!sub && flags.eval === undefined && flags.print === undefined) || sub === '-h' || sub === '--help' || sub === 'help') {
		ctx.stdout.write(USAGE);
		return 0;
	}
	const c = bunContext(ctx, flags.cwd);
	note(ctx);
	if (flags.filter) return unavailable(c, '--filter', 'Run the command inside each workspace package instead.');
	if (flags.eval !== undefined || flags.print !== undefined) {
		const code = flags.print !== undefined ? `console.log(eval(${JSON.stringify(flags.print)}))` : flags.eval!;
		return sh(c, ['node', '-e', code, ...rest], envWithDotEnv(c, flags.envFiles));
	}

	switch (sub) {
		case 'install':
		case 'i':
			return install(c, args, args.some((a) => !a.startsWith('-')) ? 'add' : 'install');
		case 'add':
		case 'a':
			return install(c, args, 'add');
		case 'remove':
		case 'rm':
		case 'uninstall':
			return remove(c, args);
		case 'update':
			return update(c, args);
		case 'run': {
			const r = parseRunFlags(args, flags);
			const [target, ...targetArgs] = r.rest;
			return target ? runTarget(c, target, targetArgs, r.flags) : listScripts(c);
		}
		case 'x':
			return bunx(c, args);
		case 'create':
		case 'c':
			return create(c, args);
		case 'init':
			return init(c, args);
		case 'pm':
			return pm(c, args);
		case 'info':
			return sh(c, ['npm', 'info', ...args]);
		case 'exec':
			// The .env values go on the line's first command, as prefix assignments do in a shell.
			return shLine(c, args.join(' '), envWithDotEnv(c, flags.envFiles));
		case 'test':
			return unavailable(c, 'test', 'Run your tests with vitest or jest: bunx vitest');
		case 'build':
			return unavailable(c, 'build', "Bundle with your project's bundler (vite build), or bunx esbuild.");
		case 'repl':
			return unavailable(c, 'repl', 'Run code with bun -e "<code>", or a file with bun ./file.ts');
		case 'upgrade':
			c.stdout.write(`bun in a Lifo box is Lifo's mapping of Bun ${BUN_VERSION}'s CLI; there's nothing to upgrade.\n`);
			return 0;
		case 'link':
		case 'unlink':
		case 'publish':
		case 'patch':
		case 'patch-commit':
		case 'audit':
		case 'outdated':
		case 'why':
		case 'completions':
		case 'feedback':
			return unavailable(c, sub, 'See bun --help for what a box has.');
		default:
			return runTarget(c, sub, args, flags);
	}
}

export async function bunxCommand(ctx: CommandContext): Promise<number> {
	if (ctx.args.length === 0 || ctx.args[0] === '-h' || ctx.args[0] === '--help') {
		(ctx.args.length === 0 ? ctx.stderr : ctx.stdout).write(BUNX_USAGE);
		return ctx.args.length === 0 ? 1 : 0;
	}
	note(ctx);
	return bunx(bunContext(ctx), ctx.args);
}

const TSCONFIG = `{
  "compilerOptions": {
    // Environment setup & latest features
    "lib": ["ESNext"],
    "target": "ESNext",
    "module": "Preserve",
    "moduleDetection": "force",
    "jsx": "react-jsx",
    "allowJs": true,

    // Bundler mode
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "noEmit": true,

    // Best practices
    "strict": true,
    "skipLibCheck": true,
    "noFallthroughCasesInSwitch": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,

    // Some stricter flags (disabled by default)
    "noUnusedLocals": false,
    "noUnusedParameters": false,
    "noPropertyAccessFromIndexSignature": false
  }
}
`;

const GITIGNORE = `# dependencies (bun install)
node_modules

# output
out
dist
*.tgz

# code coverage
coverage
*.lcov

# logs
logs
*.log

# dotenv environment variable files
.env
.env.development.local
.env.test.local
.env.production.local
.env.local

# caches
.eslintcache
.cache
*.tsbuildinfo

# IntelliJ based IDEs
.idea

# Finder (MacOS) folder config
.DS_Store
`;

function readme(name: string, entry: string): string {
	return `# ${name}

To install dependencies:

\`\`\`bash
bun install
\`\`\`

To run:

\`\`\`bash
bun run ${entry}
\`\`\`

This project was created using \`bun init\` in a Lifo box, where bun runs on Lifo's npm and node.
`;
}
