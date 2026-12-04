import type { Command, CommandContext, CommandOutputStream } from '../types.js';
import type { CommandRegistry } from '../registry.js';
import type { VFS } from '../../kernel/vfs/index.js';
import type { Kernel } from '../../kernel/index.js';
import { resolve, join } from '../../utils/path.js';
import { decompressGzip, parseTar } from '../../utils/archive.js';
import { suggestForPackage, npxRedirect, npxCommand } from '../../shell/command-suggestions.js';

const GLOBAL_MODULES = '/usr/lib/node_modules';
const GLOBAL_BIN = '/usr/bin';
const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
const NPM_VERSION = '10.0.0';
// Max simultaneous package downloads across the whole install tree.
const INSTALL_CONCURRENCY = 10;

// ─── Types ───

interface PackageJson {
	name?: string;
	version?: string;
	description?: string;
	main?: string;
	bin?: string | Record<string, string>;
	scripts?: Record<string, string>;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	license?: string;
	author?: string | { name: string };
}

interface RegistryVersionInfo {
	name: string;
	version: string;
	description?: string;
	main?: string;
	bin?: string | Record<string, string>;
	scripts?: Record<string, string>;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	peerDependenciesMeta?: Record<string, { optional?: boolean }>;
	dist: {
		tarball: string;
		shasum?: string;
		integrity?: string;
	};
}

export type ShellExecuteFn = (
	cmd: string,
	ctx: CommandContext,
) => Promise<number>;

// ─── Helpers ───

function getRegistry(env: Record<string, string>): string {
	return env.NPM_REGISTRY || DEFAULT_REGISTRY;
}

export function parsePackageSpec(spec: string): { name: string; version: string | null } {
	// A package name can't contain '@', so the FIRST '@' after the name is the
	// version separator — NOT the last. lastIndexOf broke alias specs whose
	// version itself contains '@', e.g. `pg-mem@npm:@tinbase/pg-mem@^3.2.0`
	// (name `pg-mem`, version `npm:@tinbase/pg-mem@^3.2.0`).

	// Scoped: @scope/name@version
	if (spec.startsWith('@')) {
		const slashIdx = spec.indexOf('/');
		if (slashIdx === -1) return { name: spec, version: null };
		const rest = spec.slice(slashIdx + 1);
		const atIdx = rest.indexOf('@');
		if (atIdx > 0) {
			return {
				name: spec.slice(0, slashIdx + 1 + atIdx),
				version: rest.slice(atIdx + 1),
			};
		}
		return { name: spec, version: null };
	}

	// Regular: name@version
	const atIdx = spec.indexOf('@');
	if (atIdx > 0) {
		return { name: spec.slice(0, atIdx), version: spec.slice(atIdx + 1) };
	}
	return { name: spec, version: null };
}

// ─── Semver helpers ───

function parseVersion(v: string): [number, number, number] | null {
	// Tolerate partial versions: "7" → 7.0.0, "7.2" → 7.2.0. Needed so caret/tilde
	// ranges like "^7" or "~7.2" (and bare "2") resolve instead of returning null.
	const m = v.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
	if (!m) return null;
	return [parseInt(m[1]), parseInt(m[2] ?? '0'), parseInt(m[3] ?? '0')];
}

function compareVersions(a: [number, number, number], b: [number, number, number]): number {
	if (a[0] !== b[0]) return a[0] - b[0];
	if (a[1] !== b[1]) return a[1] - b[1];
	return a[2] - b[2];
}

/** The prerelease part of a version ("next.11" of 3.0.0-next.11), or null for a release. */
function prereleaseOf(v: string): string | null {
	const m = v.match(/^v?\d+\.\d+\.\d+-([0-9A-Za-z.-]+)/);
	return m ? m[1] : null;
}

/** semver's order of prerelease identifiers: numbers numerically and below words; a longer set wins a tie. */
function comparePrerelease(a: string, b: string): number {
	const pa = a.split('.');
	const pb = b.split('.');
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		if (pa[i] === undefined) return -1;
		if (pb[i] === undefined) return 1;
		const na = /^\d+$/.test(pa[i]);
		const nb = /^\d+$/.test(pb[i]);
		if (na && nb) {
			const d = Number(pa[i]) - Number(pb[i]);
			if (d !== 0) return d;
		} else if (na !== nb) {
			return na ? -1 : 1;
		} else if (pa[i] !== pb[i]) {
			return pa[i] < pb[i] ? -1 : 1;
		}
	}
	return 0;
}

/** Full semver order: x.y.z first, then a release above its prereleases, then prerelease identifiers. */
export function compareFull(a: string, b: string): number {
	const va = parseVersion(a);
	const vb = parseVersion(b);
	if (!va || !vb) return 0;
	const d = compareVersions(va, vb);
	if (d !== 0) return d;
	const pa = prereleaseOf(a);
	const pb = prereleaseOf(b);
	if (pa === null || pb === null) return pa === pb ? 0 : pa === null ? 1 : -1;
	return comparePrerelease(pa, pb);
}

function isVersionRange(version: string): boolean {
	// Range operators, wildcards, ||, or spaces (hyphen/compound ranges).
	if (/[\^~><=|*x\s]/i.test(version)) return true;
	// A bare major ("2") or major.minor ("2.0") is a range (2.x), not a dist-tag —
	// treating "inherits@2" as a tag was fetching registry/inherits/2 → 404.
	return /^\d+(\.\d+)?$/.test(version);
}

export function satisfiesRange(version: string, range: string): boolean {
	const v = parseVersion(version);
	if (!v) return false;

	// npm semantics: a prerelease version (6.2.0-canary-x, 1.0.0-beta.1) never
	// satisfies a normal range — only an exact match, or a range that itself
	// carries a prerelease tag on the SAME [major,minor,patch] tuple. Without
	// this, `^6.1.2` happily resolved to a canary (hit by @expo/metro-runtime,
	// whose canary drops the error-overlay entry expo-router imports).
	if (version.includes('-')) {
		if (range === version) return true;
		if (!range.includes('-')) return false;
		const op = range.match(/^[\^~>=<\s]*/)![0].replace(/\s/g, '');
		const base = range.replace(/^[\^~>=<\s]+/, '').replace(/^v/, '');
		const r = parseVersion(base);
		if (!r || v[0] !== r[0] || v[1] !== r[1] || v[2] !== r[2]) return false;
		const vp = prereleaseOf(version);
		const rp = prereleaseOf(base);
		if (vp === null || rp === null) return false;
		// An exact prerelease (3.0.0-next.11) is only itself; with an operator, the same x.y.z
		// at or above the range's prerelease (^3.0.0-next.5 takes next.11, not next.0).
		if (op === '' || op === '=') return comparePrerelease(vp, rp) === 0;
		if (op === '<') return comparePrerelease(vp, rp) < 0;
		if (op === '<=') return comparePrerelease(vp, rp) <= 0;
		if (op === '>') return comparePrerelease(vp, rp) > 0;
		return comparePrerelease(vp, rp) >= 0;
	}

	// Exact
	if (/^\d+\.\d+\.\d+$/.test(range)) {
		const r = parseVersion(range);
		return r !== null && v[0] === r[0] && v[1] === r[1] && v[2] === r[2];
	}

	// Caret ^X.Y.Z
	if (range.startsWith('^')) {
		const r = parseVersion(range.slice(1));
		if (!r) return false;
		if (r[0] > 0) return v[0] === r[0] && compareVersions(v, r) >= 0;
		if (r[1] > 0) return v[0] === 0 && v[1] === r[1] && compareVersions(v, r) >= 0;
		return v[0] === 0 && v[1] === 0 && v[2] === r[2];
	}

	// Tilde ~X.Y.Z
	if (range.startsWith('~')) {
		const r = parseVersion(range.slice(1));
		if (!r) return false;
		return v[0] === r[0] && v[1] === r[1] && v[2] >= r[2];
	}

	// >=X.Y.Z
	if (range.startsWith('>=')) {
		const r = parseVersion(range.slice(2).trim());
		if (!r) return false;
		return compareVersions(v, r) >= 0;
	}

	// * or latest
	if (range === '*' || range === 'latest' || range === '') return true;

	// Bare partial / x-range: "2", "2.x", "2.0", "2.0.x"
	const bare = range.replace(/\.[x*]/gi, '');
	if (/^\d+$/.test(bare)) return v[0] === parseInt(bare);
	if (/^\d+\.\d+$/.test(bare)) { const [a, b] = bare.split('.').map(Number); return v[0] === a && v[1] === b; }

	return true; // unrecognised range - accept anything
}

// ─── Registry fetch ───

function encodePackageName(name: string): string {
	return name.startsWith('@')
		? '@' + encodeURIComponent(name.slice(1))
		: encodeURIComponent(name);
}

/** Waits between attempts after a request fails (npm retries twice too, with its own backoff). */
const RETRY_DELAYS_MS = [250, 1500];

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) return reject(signal.reason);
		const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
		const onAbort = () => { clearTimeout(t); reject(signal.reason); };
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

/** Whether a registry answer is worth asking again, as npm does: timeouts, rate limits, server errors. */
function retryableStatus(status: number): boolean {
	return status === 408 || status === 429 || status >= 500;
}

/**
 * A registry request, and what `read` makes of the response, retried like npm's
 * (make-fetch-happen): a network error, a body cut off while reading, or a 408/429/5xx answer
 * is tried again, twice, honouring Retry-After. A dropped request used to drop the package
 * from the install (`warn: could not install …`), and the app failed later with "Cannot find
 * module".
 */
async function registryFetch<T>(
	url: string,
	init: RequestInit & { signal: AbortSignal },
	read: (response: Response) => Promise<T>,
): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		const last = attempt >= RETRY_DELAYS_MS.length;
		let wait = RETRY_DELAYS_MS[attempt];
		try {
			const response = await fetch(url, init);
			if (last || !retryableStatus(response.status)) return await read(response);
			const header = response.headers.get('retry-after');
			const after = header === null || header.trim() === '' ? NaN : Number(header);
			if (Number.isFinite(after) && after >= 0) wait = Math.min(after * 1000, 30_000);
		} catch (e) {
			if (last || init.signal.aborted || e instanceof RegistryAnswer) throw e;
		}
		await sleep(wait, init.signal);
	}
}

/** An error the registry answered with (not found, a bad range): asking again won't change it. */
class RegistryAnswer extends Error {}

/** Report a package this install couldn't install, once, and remember it. */
function warnFailed(state: InstallState, name: string, e: unknown): number {
	if (!state.failed.has(name)) {
		state.failed.add(name);
		state.stderr.write(`  warn: could not install ${name}: ${e instanceof Error ? e.message : String(e)}\n`);
	}
	return 0;
}

async function fetchPackageInfo(
	registry: string,
	name: string,
	version: string | null,
	signal: AbortSignal,
): Promise<RegistryVersionInfo> {
	// If version is a semver range, resolve it against all versions
	if (version && isVersionRange(version)) {
		return fetchWithRange(registry, name, version, signal);
	}

	// Exact version or dist-tag (or null → latest)
	const tag = version || 'latest';
	const url = `${registry}/${encodePackageName(name)}/${tag}`;

	return registryFetch(url, { signal }, async (response) => {
		if (!response.ok) {
			if (response.status === 404) {
				throw new RegistryAnswer(`Package '${name}${version ? '@' + version : ''}' not found in registry`);
			}
			throw new RegistryAnswer(`Registry returned ${response.status} ${response.statusText}`);
		}
		return await response.json();
	});
}

async function fetchWithRange(
	registry: string,
	name: string,
	range: string,
	signal: AbortSignal,
): Promise<RegistryVersionInfo> {
	const url = `${registry}/${encodePackageName(name)}`;
	const data = await registryFetch(url, { signal, headers: { Accept: 'application/json' } }, async (response) => {
		if (response.status === 404) throw new RegistryAnswer(`Package '${name}' not found in registry`);
		if (!response.ok) throw new RegistryAnswer(`Registry returned ${response.status} ${response.statusText} for '${name}'`);
		return await response.json();
	});
	const versions = Object.keys(data.versions || {});

	const matching = versions
		.filter((v) => satisfiesRange(v, range))
		.map((v) => ({ version: v, parsed: parseVersion(v)! }))
		.filter((v) => v.parsed !== null)
		.sort((a, b) => compareFull(b.version, a.version)); // highest first, prereleases in order

	if (matching.length === 0) {
		throw new Error(`No version of '${name}' satisfies '${range}'`);
	}

	return data.versions[matching[0].version];
}

async function downloadAndExtract(
	tarballUrl: string,
	targetDir: string,
	vfs: VFS,
	signal: AbortSignal,
): Promise<void> {
	const arrayBuffer = await registryFetch(tarballUrl, { signal }, async (response) => {
		if (!response.ok) throw new RegistryAnswer(`Failed to download tarball: ${response.status}`);
		return await response.arrayBuffer();
	});
	const compressed = new Uint8Array(arrayBuffer);

	// Decompress gzip → parse tar
	const decompressed = await decompressGzip(compressed);
	const entries = parseTar(decompressed);

	// Ensure target directory
	try { vfs.mkdir(targetDir, { recursive: true }); } catch { /* exists */ }

	// Extract, stripping the first path component (npm tarballs use "package/")
	for (const entry of entries) {
		const slashIdx = entry.path.indexOf('/');
		if (slashIdx === -1) continue;

		const relativePath = entry.path.slice(slashIdx + 1);
		if (!relativePath) continue;

		const fullPath = join(targetDir, relativePath);

		if (entry.type === 'directory') {
			try { vfs.mkdir(fullPath, { recursive: true }); } catch { /* exists */ }
		} else {
			// Ensure parent exists
			const parent = fullPath.slice(0, fullPath.lastIndexOf('/'));
			if (parent) {
				try { vfs.mkdir(parent, { recursive: true }); } catch { /* exists */ }
			}
			vfs.writeFile(fullPath, entry.data);
		}
	}
}

function readProjectPackageJson(vfs: VFS, cwd: string): PackageJson | null {
	const pkgPath = join(cwd, 'package.json');
	try {
		return JSON.parse(vfs.readFileString(pkgPath));
	} catch {
		return null;
	}
}

function writeProjectPackageJson(vfs: VFS, cwd: string, pkg: PackageJson): void {
	const pkgPath = join(cwd, 'package.json');
	vfs.writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
}

export function getBinEntries(pkg: PackageJson): Record<string, string> {
	if (!pkg.bin) return {};
	if (typeof pkg.bin === 'string') {
		return { [pkg.name || 'unknown']: pkg.bin };
	}
	return pkg.bin;
}

export function registerBinCommand(registry: CommandRegistry, binName: string, scriptPath: string, kernel?: Kernel): void {
	registry.registerLazy(binName, () =>
		import('./node.js').then((mod) => ({
			default: ((ctx: CommandContext) => {
				// Use kernel's portRegistry if available, otherwise fall back to default
				const nodeCommand = kernel ? mod.createNodeCommand(kernel) : mod.default;
				return nodeCommand({
					...ctx,
					args: [scriptPath, ...ctx.args],
				});
			}) as Command,
		})),
	);
}


// ─── Install logic ───

/** Bounded-concurrency runner — caps simultaneous network operations. */
type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

function createLimiter(max: number): Limiter {
	let active = 0;
	const queue: (() => void)[] = [];
	const release = () => {
		active--;
		const next = queue.shift();
		if (next) next();
	};
	return async function limit<T>(task: () => Promise<T>): Promise<T> {
		if (active >= max) await new Promise<void>((r) => queue.push(r));
		active++;
		try {
			return await task();
		} finally {
			release();
		}
	};
}

// ─── Installer with hoist-with-nesting (npm v3+ style) ───
//
// A flat, dedupe-by-name installer cannot represent trees where two packages
// need incompatible versions of the same dependency (e.g. Expo needs both
// glob@7 and glob@10). It would install whichever version won the race into a
// single `node_modules/<name>`, orphaning the loser's transitive deps and
// producing non-deterministic, partially-broken installs.
//
// This installer instead hoists each package to the top-level node_modules when
// that slot is free, and nests a conflicting version under the requiring
// package's own node_modules when the top-level already holds an incompatible
// version — the same strategy npm uses, and what Node's module resolution
// (walk-up node_modules) expects.

interface InstallState {
	topBase: string;
	vfs: VFS;
	npmRegistry: string;
	signal: AbortSignal;
	stdout: CommandOutputStream;
	stderr: CommandOutputStream;
	isGlobal: boolean;
	registry: CommandRegistry;
	limit: Limiter;
	kernel?: Kernel;
	/** Concrete version installed at the top-level node_modules, by name. */
	topVersions: Map<string, string>;
	/** In-flight top-level installs, by name → resolves to installed version (null on failure). */
	pendingTop: Map<string, Promise<string | null>>;
	/** In-flight installs keyed by absolute target dir → resolves to count. */
	inFlight: Map<string, Promise<number>>;
	/** Peer dependencies installed packages asked for, resolved once their own install is done. */
	peers: Array<{ name: string; range: string; from: string }>;
	/** Packages already in place whose dependencies this install has checked, by dir. */
	checked: Set<string>;
	/** Packages this install couldn't install (already reported), by name. */
	failed: Set<string>;
}

function createInstallState(
	topBase: string,
	vfs: VFS,
	npmRegistry: string,
	signal: AbortSignal,
	stdout: CommandOutputStream,
	stderr: CommandOutputStream,
	isGlobal: boolean,
	registry: CommandRegistry,
	limit: Limiter,
	kernel?: Kernel,
): InstallState {
	return {
		topBase, vfs, npmRegistry, signal, stdout, stderr, isGlobal, registry, limit, kernel,
		topVersions: new Map(),
		pendingTop: new Map(),
		inFlight: new Map(),
		peers: [],
		checked: new Set(),
		failed: new Set(),
	};
}

/**
 * npm 7+ installs a package's required (not optional) peer dependencies too, next to it, unless
 * a copy is already there: @napi-rs/wasm-runtime needs @emnapi/core and @emnapi/runtime this way
 * (oxc-parser's WebAssembly build, which TanStack's devtools load). They're resolved after the
 * install that asked for them, so a project's own versions (react) claim their places first; a
 * peer that conflicts with an installed copy is left to it, as npm does with --legacy-peer-deps.
 */
async function installPeers(state: InstallState): Promise<number> {
	let count = 0;
	while (state.peers.length > 0) {
		const batch = state.peers.splice(0);
		const results = await Promise.all(batch.map(async ({ name, range, from }) => {
			const res = findResolution(state, name, range, from);
			if (res.resolved || res.conflict) return 0;
			return installDep(state, name, range, from).catch((e) => {
				state.stderr.write(`  warn: could not install peer ${name}: ${e instanceof Error ? e.message : String(e)}\n`);
				return 0;
			});
		}));
		for (const n of results) count += n;
	}
	return count;
}

/** Given a `.../node_modules` dir, return the next node_modules up the chain, or null at the root. */
function parentNodeModules(modulesDir: string): string | null {
	const suffix = '/node_modules';
	if (!modulesDir.endsWith(suffix)) return null;
	const base = modulesDir.slice(0, -suffix.length); // dir that contains this node_modules
	const idx = base.lastIndexOf('/node_modules/');
	if (idx === -1) return null; // base is a project root; nothing higher
	return base.slice(0, idx + suffix.length);
}

/**
 * Walk up the node_modules chain from `fromModulesDir` to find how `name@range`
 * resolves. Returns whether it's already satisfied, and (when it isn't) whether
 * the nearest existing copy conflicts (so a satisfying version must shadow it at
 * the requester's own node_modules).
 */
function findResolution(
	state: InstallState,
	name: string,
	range: string,
	fromModulesDir: string,
): { resolved: boolean; conflict: boolean; at?: string } {
	let dir: string | null = fromModulesDir;
	while (dir) {
		const pj = join(dir, name, 'package.json');
		if (state.vfs.exists(pj)) {
			try {
				const v = JSON.parse(state.vfs.readFileString(pj)).version as string;
				// Nearest wins in Node resolution: if it satisfies, reuse; if not, we
				// must shadow it at the requester's own node_modules.
				return { resolved: satisfiesRange(v, range), conflict: !satisfiesRange(v, range), at: join(dir, name) };
			} catch {
				return { resolved: false, conflict: true };
			}
		}
		dir = parentNodeModules(dir);
	}
	return { resolved: false, conflict: false }; // nothing found → free to hoist
}

/** Fetch + extract a package into `targetDir` (removing a stale copy first), returning its metadata. */
/**
 * Resolve an npm alias spec: "npm:<realName>@<realRange>" → the real package to
 * fetch (e.g. Metro's "@babel/traverse--for-generate-function-map":
 * "npm:@babel/traverse@^7"). Returns the original name/range for non-aliases.
 * The install DIRECTORY still uses the alias name; only the fetch is redirected.
 */
function resolveFetchSpec(name: string, range: string): { name: string; range: string } {
	if (!range.startsWith('npm:')) return { name, range };
	const spec = range.slice(4);
	const at = spec.lastIndexOf('@');
	if (at > 0) return { name: spec.slice(0, at), range: spec.slice(at + 1) };
	return { name: spec, range: 'latest' };
}

async function fetchExtract(state: InstallState, name: string, range: string, targetDir: string): Promise<RegistryVersionInfo> {
	return state.limit(async () => {
		const f = resolveFetchSpec(name, range);
		const meta = await fetchPackageInfo(state.npmRegistry, f.name, f.range, state.signal);
		// If a different version already occupies this dir, remove it fully so we
		// don't mix files from two versions into one directory.
		if (state.vfs.exists(join(targetDir, 'package.json'))) {
			try { state.vfs.rmdirRecursive(targetDir); } catch { /* best effort */ }
		}
		await downloadAndExtract(meta.dist.tarball, targetDir, state.vfs, state.signal);
		return meta;
	});
}

function linkGlobalBins(state: InstallState, info: RegistryVersionInfo, targetDir: string): void {
	if (!state.isGlobal) return;
	const binEntries = getBinEntries(info);
	for (const [binName, binPath] of Object.entries(binEntries)) {
		const scriptPath = resolve(targetDir, binPath);
		registerBinCommand(state.registry, binName, scriptPath, state.kernel);
		try { state.vfs.mkdir(GLOBAL_BIN, { recursive: true }); } catch { /* exists */ }
		state.vfs.writeFile(
			join(GLOBAL_BIN, binName),
			`#!/usr/bin/env node\nrequire('${scriptPath}');\n`,
		);
	}
}

/**
 * A package's dependencies minus its optional ones. npm lets an optionalDependencies entry
 * override a dependencies entry of the same name, and some packages list their platform
 * binaries under both: TypeScript 7 names all twenty of its native compilers (about 550 MB)
 * in each. The optional ones a box can use come from boxOptionalDependencies.
 */
export function requiredDependencies(info: { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }): [string, string][] {
	const optional = info.optionalDependencies ?? {};
	return Object.entries(info.dependencies ?? {}).filter(([name]) => !Object.hasOwn(optional, name));
}

// Packages whose native addon Lifo already replaces with a JS shim (node.ts), so their
// wasm build would be downloaded and never loaded.
const SHIMMED_NATIVE_PACKAGES = new Set(['@tailwindcss/oxide']);

/**
 * The optional dependencies to install in a box. Native addons ship one optional package per
 * platform, and a box can load none of them, except the napi-rs WebAssembly build
 * (`<pkg>-wasm32-wasi`, e.g. `@rolldown/binding-wasm32-wasi`), which Lifo runs
 * (node-compat/napi-wasi). Every other optional dependency stays skipped, as before.
 */
export function boxOptionalDependencies(info: { name?: string; optionalDependencies?: Record<string, string> }): [string, string][] {
	if (!info.optionalDependencies || (info.name && SHIMMED_NATIVE_PACKAGES.has(info.name))) return [];
	return Object.entries(info.optionalDependencies).filter(([dn]) => dn.endsWith('-wasm32-wasi'));
}

// napi-rs names its per-platform packages `<prefix>-<platform>-<arch>[-<abi>]`.
const NAPI_PLATFORM_PACKAGE = /^(.+)-(?:darwin|linux|win32|android|freebsd|openharmony)-[a-z0-9]+(?:-[a-z0-9]+)?$/;

/**
 * The napi-rs WebAssembly build a package publishes without listing it. Some packages
 * (oxc-parser) list only the native platform packages, but their loader still falls back to
 * `<prefix>-wasm32-wasi`. Returns that name and the platform packages' version range when the
 * optional dependencies look like a napi-rs set without one, for the caller to look up.
 */
export function unlistedWasiBinding(info: { name?: string; optionalDependencies?: Record<string, string> }): [string, string] | null {
	if (!info.optionalDependencies || (info.name && SHIMMED_NATIVE_PACKAGES.has(info.name))) return null;
	const entries = Object.entries(info.optionalDependencies);
	if (entries.some(([dn]) => dn.endsWith('-wasm32-wasi'))) return null;
	let prefix: string | null = null;
	let range: string | null = null;
	for (const [dn, dr] of entries) {
		const m = NAPI_PLATFORM_PACKAGE.exec(dn);
		if (!m) continue;
		if (prefix !== null && m[1] !== prefix) return null; // more than one native package: don't guess
		prefix = m[1];
		range = dr;
	}
	return prefix && range ? [`${prefix}-wasm32-wasi`, range] : null;
}

/** Whether the registry has `name@range` (for optional packages Lifo infers). */
async function registryHas(state: InstallState, name: string, range: string): Promise<boolean> {
	try {
		await fetchPackageInfo(state.npmRegistry, name, range, state.signal);
		return true;
	} catch {
		return false;
	}
}

/** Extract into targetDir, link bins, and recurse into its dependencies. Deduped per target dir. */
async function installInto(state: InstallState, name: string, range: string, targetDir: string): Promise<number> {
	// Already present at a satisfying version → nothing to do.
	const pjPath = join(targetDir, 'package.json');
	if (state.vfs.exists(pjPath)) {
		try {
			const v = JSON.parse(state.vfs.readFileString(pjPath)).version as string;
			if (satisfiesRange(v, range)) return completeInstalled(state, targetDir);
		} catch { /* fall through and reinstall */ }
	}
	const existing = state.inFlight.get(targetDir);
	if (existing) return existing;

	const p = (async () => {
		state.stdout.write(`  ${name}@${range}...\n`);
		const info = await fetchExtract(state, name, range, targetDir);
		linkGlobalBins(state, info, targetDir);
		let count = 1;
		const optional = boxOptionalDependencies(info);
		const unlisted = optional.length === 0 ? unlistedWasiBinding(info) : null;
		if (unlisted && await registryHas(state, unlisted[0], unlisted[1])) optional.push(unlisted);
		const deps = [...requiredDependencies(info), ...optional];
		const containingModules = targetDir.slice(0, -(name.length + 1));
		for (const [pn, pr] of Object.entries(info.peerDependencies ?? {})) {
			if (info.peerDependenciesMeta?.[pn]?.optional || deps.some(([dn]) => dn === pn)) continue;
			state.peers.push({ name: pn, range: pr, from: containingModules });
		}
		if (deps.length > 0) {
			const childModules = join(targetDir, 'node_modules');
			const results = await Promise.all(
				deps.map(([dn, dr]) =>
					installDep(state, dn, dr, childModules).catch((e) => warnFailed(state, dn, e)),
				),
			);
			for (const n of results) count += n;
		}
		return count;
	})();
	state.inFlight.set(targetDir, p);
	return p;
}

/**
 * A package already in place: install whichever of its dependencies is missing, and check
 * theirs, as npm checks the whole tree on every install. A download that failed in an earlier
 * install, or a folder someone deleted, is put back by the next `npm install`, instead of
 * "added 0 packages" with the app still failing on a missing module. Each package is checked
 * once per install; one this install is extracting checks its own dependencies.
 */
async function completeInstalled(state: InstallState, dir: string): Promise<number> {
	if (state.checked.has(dir) || state.inFlight.has(dir)) return 0;
	state.checked.add(dir);
	let deps: [string, string][];
	try {
		const info = JSON.parse(state.vfs.readFileString(join(dir, 'package.json'))) as Parameters<typeof requiredDependencies>[0] & { name?: string };
		deps = [...requiredDependencies(info), ...boxOptionalDependencies(info)];
	} catch {
		return 0;
	}
	const childModules = join(dir, 'node_modules');
	const results = await Promise.all(
		deps
			.filter(([dn]) => !state.failed.has(dn))
			.map(([dn, dr]) => installDep(state, dn, dr, childModules).catch((e) => warnFailed(state, dn, e))),
	);
	return results.reduce((a, b) => a + b, 0);
}

/**
 * After an install, walk the tree it left from `deps` down and install whatever is missing,
 * so a package dropped along the way (a request that failed even after retries, two
 * requesters racing) is installed now rather than found missing when the app starts.
 */
async function completeTree(state: InstallState, deps: [string, string][], base: string): Promise<number> {
	state.checked.clear();
	const results = await Promise.all(
		deps.filter(([name]) => !state.failed.has(name)).map(([name, range]) => installDep(state, name, range, base).catch((e) => warnFailed(state, name, e))),
	);
	return results.reduce((a, b) => a + b, 0);
}

/** Ensure `name@range` is installed at the top-level, deduping concurrent claims. Returns installed version. */
async function ensureTop(state: InstallState, name: string, range: string): Promise<{ version: string | null; count: number }> {
	const known = state.topVersions.get(name);
	if (known !== undefined) return { version: known, count: 0 };
	const pending = state.pendingTop.get(name);
	if (pending) return { version: await pending, count: 0 };

	// Claim the top-level slot synchronously (before any await) so concurrent
	// requesters of the same dep await this install instead of racing it.
	let resolveCount = 0;
	const p = (async () => {
		try {
			const f = resolveFetchSpec(name, range);
			const meta = await fetchPackageInfo(state.npmRegistry, f.name, f.range, state.signal);
			resolveCount = await installInto(state, name, range, join(state.topBase, name));
			state.topVersions.set(name, meta.version);
			return meta.version;
		} catch (e) {
			warnFailed(state, name, e);
			return null;
		}
	})();
	state.pendingTop.set(name, p);
	const version = await p;
	return { version, count: resolveCount };
}

/**
 * Install `name@range` so that it resolves correctly from `requesterModulesDir`.
 * Hoists to the top-level when possible; nests under the requester when the
 * top-level holds an incompatible version.
 */
async function installDep(
	state: InstallState,
	name: string,
	range: string,
	requesterModulesDir: string,
): Promise<number> {
	const res = findResolution(state, name, range, requesterModulesDir);
	if (res.resolved) return res.at ? completeInstalled(state, res.at) : 0;

	if (res.conflict) {
		// The nearest existing copy is incompatible; shadow it at the requester.
		return installInto(state, name, range, join(requesterModulesDir, name));
	}

	// Nothing up the chain — try to hoist to the top-level.
	const top = await ensureTop(state, name, range);
	if (top.version && satisfiesRange(top.version, range)) return top.count;

	// Top-level holds an incompatible version (or failed) — nest at the requester.
	if (requesterModulesDir === state.topBase) return top.count; // already tried top; give up
	return top.count + await installInto(state, name, range, join(requesterModulesDir, name));
}

// ─── Subcommands ───

function printHelp(ctx: CommandContext): void {
	ctx.stdout.write('Usage: npm <command> [args]\n\n');
	ctx.stdout.write('Commands:\n');
	ctx.stdout.write('  init [-y]                  create package.json\n');
	ctx.stdout.write('  create <pkg> [args]        run create-<pkg> (e.g. npm create vite@latest my-app)\n');
	ctx.stdout.write('  exec <pkg> [-- args]       run a package\'s binary (like npx)\n');
	ctx.stdout.write('  install [pkg...] [-g] [-D] install packages\n');
	ctx.stdout.write('  uninstall <pkg> [-g]       remove a package\n');
	ctx.stdout.write('  list [-g]                  list installed packages\n');
	ctx.stdout.write('  run <script>               run a package.json script\n');
	ctx.stdout.write('  start                      run the "start" script\n');
	ctx.stdout.write('  test                       run the "test" script\n');
	ctx.stdout.write('  info <pkg>                 show package info from registry\n');
	ctx.stdout.write('  search <term>              search the npm registry\n');
	ctx.stdout.write('  -v, --version              print npm version\n');
}

async function npmInit(ctx: CommandContext): Promise<number> {
	const pkgPath = join(ctx.cwd, 'package.json');
	if (ctx.vfs.exists(pkgPath)) {
		ctx.stderr.write('package.json already exists\n');
		return 1;
	}

	const dirName = ctx.cwd.split('/').pop() || 'project';
	const pkg: PackageJson = {
		name: dirName,
		version: '1.0.0',
		description: '',
		main: 'index.js',
		scripts: {
			test: 'echo "Error: no test specified" && exit 1',
		},
		license: 'ISC',
	};

	writeProjectPackageJson(ctx.vfs, ctx.cwd, pkg);
	ctx.stdout.write(`Wrote to ${pkgPath}:\n\n`);
	ctx.stdout.write(JSON.stringify(pkg, null, 2) + '\n');
	return 0;
}

async function npmInstall(ctx: CommandContext, registry: CommandRegistry, kernel?: Kernel): Promise<number> {
	const args = ctx.args.slice(1);

	let isGlobal = false;
	let saveDev = false;
	const packages: string[] = [];

	for (const arg of args) {
		if (arg === '-g' || arg === '--global') {
			isGlobal = true;
		} else if (arg === '-D' || arg === '--save-dev') {
			saveDev = true;
		} else if (arg === '--save' || arg === '-S') {
			// default, ignore
		} else if (!arg.startsWith('-')) {
			packages.push(arg);
		}
	}

	// Nudge toward the Lifo way for packages Lifo can't run natively (e.g. the
	// `supabase` CLI → tinbase). Guarded so the legit `@supabase/supabase-js`
	// client library never trips it.
	for (const p of packages) {
		const hint = suggestForPackage(p);
		if (hint) { ctx.stderr.write(hint + '\n'); break; }
	}

	const npmRegistry = getRegistry(ctx.env);
	const startTime = Date.now();
	let installed = 0;

	const targetBase = isGlobal ? GLOBAL_MODULES : join(ctx.cwd, 'node_modules');

	// Ensure global dirs exist
	if (isGlobal) {
		try { ctx.vfs.mkdir(GLOBAL_MODULES, { recursive: true }); } catch { /* exists */ }
		try { ctx.vfs.mkdir(GLOBAL_BIN, { recursive: true }); } catch { /* exists */ }
	}

	if (packages.length === 0) {
		// Install from package.json
		if (isGlobal) {
			ctx.stderr.write('npm: install with no args cannot be used with -g\n');
			return 1;
		}

		const pkg = readProjectPackageJson(ctx.vfs, ctx.cwd);
		if (!pkg) {
			ctx.stderr.write('npm ERR! no package.json found in this directory\n');
			return 1;
		}

		const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
		const depNames = Object.keys(allDeps);

		if (depNames.length === 0) {
			ctx.stdout.write('up to date, audited 0 packages\n');
			return 0;
		}

		ctx.stdout.write('Installing dependencies...\n');
		const state = createInstallState(
			targetBase, ctx.vfs, npmRegistry, ctx.signal, ctx.stdout, ctx.stderr,
			false, registry, createLimiter(INSTALL_CONCURRENCY), kernel,
		);
		const results = await Promise.all(
			Object.entries(allDeps).map(([name, range]) =>
				installDep(state, name, range, targetBase).catch((e) => {
					state.failed.add(name);
					ctx.stderr.write(`npm ERR! ${name}: ${e instanceof Error ? e.message : String(e)}\n`);
					return 0;
				}),
			),
		);
		for (const n of results) installed += n;
		installed += await installPeers(state);
		installed += await completeTree(state, Object.entries(allDeps), targetBase);
	} else {
		// Install specified packages
		ctx.stdout.write('Installing packages...\n');
		const state = createInstallState(
			targetBase, ctx.vfs, npmRegistry, ctx.signal, ctx.stdout, ctx.stderr,
			isGlobal, registry, createLimiter(INSTALL_CONCURRENCY),
		);
		for (const spec of packages) {
			const { name, version } = parsePackageSpec(spec);
			try {
				installed += await installDep(state, name, version || 'latest', targetBase);
				installed += await installPeers(state);

				// Update package.json for local installs
				if (!isGlobal) {
					const pkg = readProjectPackageJson(ctx.vfs, ctx.cwd);
					if (pkg) {
						const installedPkgPath = join(targetBase, name, 'package.json');
						let versionStr = 'latest';
						try {
							const ipkg = JSON.parse(ctx.vfs.readFileString(installedPkgPath));
							versionStr = '^' + ipkg.version;
						} catch { /* ignore */ }

						if (saveDev) {
							pkg.devDependencies = pkg.devDependencies || {};
							pkg.devDependencies[name] = versionStr;
						} else {
							pkg.dependencies = pkg.dependencies || {};
							pkg.dependencies[name] = versionStr;
						}
						writeProjectPackageJson(ctx.vfs, ctx.cwd, pkg);
					}
				}
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('CORS')) {
					ctx.stderr.write(`npm ERR! network error fetching ${name}\n`);
					ctx.stderr.write(`This may be a CORS restriction. Try: export NPM_REGISTRY=<proxy-url>\n`);
				} else {
					ctx.stderr.write(`npm ERR! ${msg}\n`);
				}
				return 1;
			}
		}
		installed += await completeTree(state, packages.map((spec) => {
			const { name, version } = parsePackageSpec(spec);
			return [name, version || 'latest'] as [string, string];
		}), targetBase);
	}

	const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
	ctx.stdout.write(`\nadded ${installed} package${installed !== 1 ? 's' : ''} in ${elapsed}s\n`);
	return 0;
}

async function npmUninstall(ctx: CommandContext, _registry: CommandRegistry): Promise<number> {
	const args = ctx.args.slice(1);
	let isGlobal = false;
	const packages: string[] = [];

	for (const arg of args) {
		if (arg === '-g' || arg === '--global') {
			isGlobal = true;
		} else if (!arg.startsWith('-')) {
			packages.push(arg);
		}
	}

	if (packages.length === 0) {
		ctx.stderr.write('npm uninstall requires at least one package name\n');
		return 1;
	}

	const targetBase = isGlobal ? GLOBAL_MODULES : join(ctx.cwd, 'node_modules');

	for (const name of packages) {
		const targetDir = join(targetBase, name);

		if (!ctx.vfs.exists(targetDir)) {
			ctx.stderr.write(`npm warn: ${name} is not installed\n`);
			continue;
		}

		// Unlink global binaries
		if (isGlobal) {
			try {
				const pkg: PackageJson = JSON.parse(ctx.vfs.readFileString(join(targetDir, 'package.json')));
				for (const binName of Object.keys(getBinEntries(pkg))) {
					try { ctx.vfs.unlink(join(GLOBAL_BIN, binName)); } catch { /* ignore */ }
				}
			} catch { /* ignore */ }
		}

		// Remove the package
		try {
			ctx.vfs.rmdirRecursive(targetDir);
		} catch (e) {
			ctx.stderr.write(`npm ERR! could not remove ${name}: ${e instanceof Error ? e.message : String(e)}\n`);
			return 1;
		}

		// Update package.json for local uninstalls
		if (!isGlobal) {
			const pkg = readProjectPackageJson(ctx.vfs, ctx.cwd);
			if (pkg) {
				if (pkg.dependencies) delete pkg.dependencies[name];
				if (pkg.devDependencies) delete pkg.devDependencies[name];
				writeProjectPackageJson(ctx.vfs, ctx.cwd, pkg);
			}
		}

		ctx.stdout.write(`removed ${name}\n`);
	}

	return 0;
}

async function npmList(ctx: CommandContext): Promise<number> {
	const args = ctx.args.slice(1);
	const isGlobal = args.includes('-g') || args.includes('--global');

	const modulesDir = isGlobal ? GLOBAL_MODULES : join(ctx.cwd, 'node_modules');
	const header = isGlobal
		? '/usr/lib'
		: (readProjectPackageJson(ctx.vfs, ctx.cwd)?.name || ctx.cwd);

	ctx.stdout.write(`${header}\n`);

	if (!ctx.vfs.exists(modulesDir)) {
		ctx.stdout.write('└── (empty)\n');
		return 0;
	}

	const entries = ctx.vfs.readdir(modulesDir);
	const packages: { name: string; version: string }[] = [];

	for (const entry of entries) {
		if (entry.type !== 'directory') continue;

		if (entry.name.startsWith('@')) {
			// Scoped packages
			try {
				const scopeEntries = ctx.vfs.readdir(join(modulesDir, entry.name));
				for (const se of scopeEntries) {
					if (se.type !== 'directory') continue;
					const v = readPkgVersion(ctx.vfs, join(modulesDir, entry.name, se.name));
					packages.push({ name: `${entry.name}/${se.name}`, version: v });
				}
			} catch { /* ignore */ }
		} else {
			const v = readPkgVersion(ctx.vfs, join(modulesDir, entry.name));
			packages.push({ name: entry.name, version: v });
		}
	}

	if (packages.length === 0) {
		ctx.stdout.write('└── (empty)\n');
	} else {
		for (let i = 0; i < packages.length; i++) {
			const p = packages[i];
			const last = i === packages.length - 1;
			ctx.stdout.write(`${last ? '└── ' : '├── '}${p.name}@${p.version}\n`);
		}
	}

	return 0;
}

function readPkgVersion(vfs: VFS, pkgDir: string): string {
	try {
		const pkg = JSON.parse(vfs.readFileString(join(pkgDir, 'package.json')));
		return pkg.version || '?';
	} catch {
		return '?';
	}
}

/**
 * `npm run [flags] <script> [-- args]`. npm reads its own flags and gives the script the rest
 * (npm 7+): -s/--silent leaves out the `> pkg@version script` lines, --if-present makes a
 * missing script a success, and --ignore-scripts runs the script without its pre and post
 * scripts. Other flags in front of the script name are npm config, which a box doesn't use.
 */
export function parseRunArgs(args: string[]): { scriptName?: string; extra: string[]; silent: boolean; ifPresent: boolean; ignoreScripts: boolean } {
	const out = { scriptName: undefined as string | undefined, extra: [] as string[], silent: false, ifPresent: false, ignoreScripts: false };
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === '--') {
			out.extra.push(...args.slice(i + 1));
			break;
		}
		if (a === '-s' || a === '--silent' || a === '--loglevel=silent') out.silent = true;
		else if (a === '--loglevel' && args[i + 1] === 'silent') { out.silent = true; i++; }
		else if (a === '--if-present') out.ifPresent = true;
		else if (a === '--ignore-scripts') out.ignoreScripts = true;
		else if (out.scriptName !== undefined) out.extra.push(a);
		else if (!a.startsWith('-')) out.scriptName = a;
	}
	return out;
}

async function npmRun(ctx: CommandContext, shellExecute?: ShellExecuteFn, registry?: CommandRegistry, kernel?: Kernel): Promise<number> {
	const { scriptName, extra, silent, ifPresent, ignoreScripts } = parseRunArgs(ctx.args.slice(1));

	const pkg = readProjectPackageJson(ctx.vfs, ctx.cwd);
	if (!pkg) {
		ctx.stderr.write('npm ERR! no package.json found\n');
		return 1;
	}

	if (!scriptName) {
		// List available scripts
		if (!pkg.scripts || Object.keys(pkg.scripts).length === 0) {
			ctx.stdout.write('No scripts defined in package.json\n');
			return 0;
		}
		ctx.stdout.write('Available scripts:\n');
		for (const [name, cmd] of Object.entries(pkg.scripts)) {
			ctx.stdout.write(`  ${name}\n    ${cmd}\n`);
		}
		return 0;
	}

	if (!pkg.scripts || !pkg.scripts[scriptName]) {
		if (ifPresent) return 0;
		ctx.stderr.write(`npm ERR! Missing script: "${scriptName}"\n`);
		if (pkg.scripts) {
			ctx.stderr.write('\nAvailable scripts:\n');
			for (const name of Object.keys(pkg.scripts)) {
				ctx.stderr.write(`  - ${name}\n`);
			}
		}
		return 1;
	}

	// Register local bin scripts from node_modules so they're available in scripts
	if (registry) {
		registerLocalBins(ctx.vfs, ctx.cwd, registry, kernel);
	}

	const quoted = extra.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`));

	// Like npm, `pre<name>` runs first and `post<name>` after, each only if the one before succeeded.
	const scripts = pkg.scripts;
	const pre = scripts[`pre${scriptName}`];
	if (pre !== undefined && !ignoreScripts && !scriptName.startsWith('pre')) {
		const code = await runPackageScript(ctx, pkg, `pre${scriptName}`, pre, [], shellExecute, registry, silent);
		if (code !== 0) return code;
	}
	const code = await runPackageScript(ctx, pkg, scriptName, scripts[scriptName], quoted, shellExecute, registry, silent);
	if (code !== 0) return code;
	const post = scripts[`post${scriptName}`];
	if (post !== undefined && !ignoreScripts && !scriptName.startsWith('post')) {
		return runPackageScript(ctx, pkg, `post${scriptName}`, post, [], shellExecute, registry, silent);
	}
	return 0;
}

async function runPackageScript(
	ctx: CommandContext,
	pkg: PackageJson,
	name: string,
	body: string,
	extraArgs: string[],
	shellExecute?: ShellExecuteFn,
	registry?: CommandRegistry,
	silent = false,
): Promise<number> {
	const script = extraArgs.length > 0 ? `${body} ${extraArgs.join(' ')}` : body;
	if (!silent) {
		ctx.stdout.write(`\n> ${pkg.name || ''}@${pkg.version || '1.0.0'} ${name}\n`);
		ctx.stdout.write(`> ${script}\n\n`);
	}

	// For simple scripts (single command, no shell operators), invoke directly
	// to avoid extra stack frames from shell.execute → interpreter chain
	if (registry) {
		const trimmed = script.trim();
		const hasShellSyntax = /[;&|`$(){}'"\\<>*?]/.test(trimmed);
		if (!hasShellSyntax) {
			const parts = trimmed.split(/\s+/);
			const cmdName = parts[0];
			const cmdArgs = parts.slice(1);
			const cmd = await registry.resolve(cmdName);
			if (cmd) {
				return cmd({ ...ctx, args: cmdArgs });
			}
		}
	}

	if (shellExecute) {
		return shellExecute(script, ctx);
	}

	// No shell access - print the command for the user
	ctx.stderr.write('(shell integration unavailable, run the command directly)\n');
	return 1;
}

/** Scan node_modules for packages with bin entries and register them as commands */
function registerLocalBins(vfs: VFS, cwd: string, registry: CommandRegistry, kernel?: Kernel): number {
	const nmDir = join(cwd, 'node_modules');
	if (!vfs.exists(nmDir)) return 0;

	let count = 0;
	try {
		const entries = vfs.readdir(nmDir);
		for (const dirent of entries) {
			const name = dirent.name;
			if (name.startsWith('.')) continue;

			if (name.startsWith('@')) {
				// Scoped packages: read @scope/pkg
				const scopeDir = join(nmDir, name);
				try {
					const scopeEntries = vfs.readdir(scopeDir);
					for (const scopeEntry of scopeEntries) {
						count += registerPkgBins(vfs, join(scopeDir, scopeEntry.name), registry, kernel);
					}
				} catch { /* ignore */ }
			} else {
				count += registerPkgBins(vfs, join(nmDir, name), registry, kernel);
			}
		}
	} catch { /* ignore */ }
	return count;
}

function registerPkgBins(vfs: VFS, pkgDir: string, registry: CommandRegistry, kernel?: Kernel): number {
	const pkgJsonPath = join(pkgDir, 'package.json');
	if (!vfs.exists(pkgJsonPath)) return 0;
	let count = 0;
	try {
		const pkg: PackageJson = JSON.parse(vfs.readFileString(pkgJsonPath));
		const bins = getBinEntries(pkg);
		for (const [binName, binPath] of Object.entries(bins)) {
			// Only register if not already in registry
			if (!registry.has(binName)) {
				const scriptPath = resolve(pkgDir, binPath);
				registerBinCommand(registry, binName, scriptPath, kernel);
				count++;
			}
		}
	} catch { /* ignore */ }
	return count;
}

/** npm's tarball filename convention: @scope/pkg → scope-pkg-version.tgz. */
function tarballFilename(name: string, version: string): string {
	return `${name.replace(/^@/, '').replace(/\//g, '-')}-${version}.tgz`;
}

/**
 * `npm pack <spec> [--dry-run] [--json] [--pack-destination <dir>]`.
 *
 * Resolves the package from the registry; with --dry-run just reports the info,
 * otherwise downloads the raw .tgz to the (destination or cwd). create-expo-app
 * uses --dry-run --json to resolve a template, then a real pack to fetch the
 * tarball (which it extracts itself), all via child_process → executeCapture.
 */
async function npmPack(ctx: CommandContext): Promise<number> {
	const args = ctx.args.slice(1);
	const dryRun = args.includes('--dry-run');
	const asJson = args.includes('--json');
	const destIdx = args.indexOf('--pack-destination');
	const destArg = destIdx !== -1 ? args[destIdx + 1] : undefined;
	const destination = destArg ? (destArg.startsWith('/') ? destArg : join(ctx.cwd, destArg)) : ctx.cwd;

	const spec = args.find((a, i) => !a.startsWith('-') && (destIdx === -1 || i !== destIdx + 1));
	if (!spec) {
		ctx.stderr.write('npm pack: missing package spec\n');
		return 1;
	}

	// Split name@version (handles scoped @scope/pkg@version — lastIndexOf('@')).
	const at = spec.lastIndexOf('@');
	const name = at > 0 ? spec.slice(0, at) : spec;
	const version = at > 0 ? spec.slice(at + 1) : null;

	const registry = ctx.env.NPM_REGISTRY || DEFAULT_REGISTRY;
	let meta: RegistryVersionInfo;
	try {
		meta = await fetchPackageInfo(registry, name, version, ctx.signal);
	} catch (e) {
		ctx.stderr.write(`npm pack: ${e instanceof Error ? e.message : String(e)}\n`);
		return 1;
	}

	const filename = tarballFilename(meta.name, meta.version);
	const info = {
		id: `${meta.name}@${meta.version}`,
		name: meta.name,
		version: meta.version,
		size: 0,
		unpackedSize: 0,
		shasum: meta.dist.shasum || '',
		integrity: meta.dist.integrity || '',
		filename,
		files: [] as unknown[],
		entryCount: 0,
		bundled: [] as unknown[],
	};

	if (!dryRun) {
		try {
			const response = await fetch(meta.dist.tarball, { signal: ctx.signal });
			if (!response.ok) throw new Error(`download failed: ${response.status}`);
			const buf = new Uint8Array(await response.arrayBuffer());
			try { ctx.vfs.mkdir(destination, { recursive: true }); } catch { /* exists */ }
			ctx.vfs.writeFile(join(destination, filename), buf);
		} catch (e) {
			ctx.stderr.write(`npm pack: ${e instanceof Error ? e.message : String(e)}\n`);
			return 1;
		}
	}

	ctx.stdout.write(asJson ? JSON.stringify([info]) + '\n' : filename + '\n');
	return 0;
}

async function npmInfo(ctx: CommandContext): Promise<number> {
	const args = ctx.args.slice(1);
	const spec = args[0];

	if (!spec) {
		ctx.stderr.write('Usage: npm info <package>\n');
		return 1;
	}

	const { name, version } = parsePackageSpec(spec);
	const npmRegistry = getRegistry(ctx.env);

	try {
		const info = await fetchPackageInfo(npmRegistry, name, version, ctx.signal);
		ctx.stdout.write(`\n${info.name}@${info.version}\n`);
		if (info.description) ctx.stdout.write(`${info.description}\n`);
		ctx.stdout.write('\n');
		if (info.main) ctx.stdout.write(`main: ${info.main}\n`);

		const binEntries = getBinEntries(info);
		if (Object.keys(binEntries).length > 0) {
			ctx.stdout.write(`bin: ${Object.keys(binEntries).join(', ')}\n`);
		}

		if (info.dependencies) {
			const deps = Object.keys(info.dependencies);
			ctx.stdout.write(`\ndependencies (${deps.length}):\n`);
			for (const dep of deps) {
				ctx.stdout.write(`  ${dep}: ${info.dependencies[dep]}\n`);
			}
		}

		ctx.stdout.write(`\ntarball: ${info.dist.tarball}\n`);
		if (info.dist.shasum) ctx.stdout.write(`shasum: ${info.dist.shasum}\n`);
		if (info.dist.integrity) ctx.stdout.write(`integrity: ${info.dist.integrity}\n`);
	} catch (e) {
		ctx.stderr.write(`npm ERR! ${e instanceof Error ? e.message : String(e)}\n`);
		return 1;
	}

	return 0;
}

async function npmSearch(ctx: CommandContext): Promise<number> {
	const args = ctx.args.slice(1);
	const term = args.join(' ');

	if (!term) {
		ctx.stderr.write('Usage: npm search <term>\n');
		return 1;
	}

	const npmRegistry = getRegistry(ctx.env);
	const url = `${npmRegistry}/-/v1/search?text=${encodeURIComponent(term)}&size=10`;

	try {
		const response = await fetch(url, { signal: ctx.signal });
		if (!response.ok) {
			throw new Error(`Registry returned ${response.status}`);
		}

		const data = await response.json();
		const results = data.objects as Array<{
			package: { name: string; version: string; description?: string };
		}>;

		if (!results || results.length === 0) {
			ctx.stdout.write('No results found\n');
			return 0;
		}

		// Header
		ctx.stdout.write('NAME'.padEnd(30) + 'VERSION'.padEnd(12) + 'DESCRIPTION\n');
		ctx.stdout.write('-'.repeat(70) + '\n');

		for (const r of results) {
			const p = r.package;
			const name = p.name.length > 28 ? p.name.slice(0, 28) + '..' : p.name;
			const desc = (p.description || '').slice(0, 40);
			ctx.stdout.write(`${name.padEnd(30)}${p.version.padEnd(12)}${desc}\n`);
		}
	} catch (e) {
		ctx.stderr.write(`npm ERR! ${e instanceof Error ? e.message : String(e)}\n`);
		return 1;
	}

	return 0;
}

// ─── npm create / npm init <initializer> / npm exec ───

/**
 * The package `npm init <initializer>` (and its alias `npm create`) runs, by npm's rules:
 * `vite@latest` → `create-vite@latest`, `@scope/foo` → `@scope/create-foo`, `@scope` → `@scope/create`.
 */
export function initializerPackage(initializer: string): string {
	const { name, version } = parsePackageSpec(initializer);
	const ver = version ? `@${version}` : '';
	if (name.startsWith('@')) {
		const slash = name.indexOf('/');
		if (slash === -1) return `${name}/create${ver}`;
		return `${name.slice(0, slash)}/create-${name.slice(slash + 1)}${ver}`;
	}
	return `create-${name}${ver}`;
}

/**
 * `npm create <initializer> [args]` / `npm init <initializer> [args]`: run `create-<initializer>`
 * through npx, as npm does (`npm exec create-…`). Arguments after the initializer go to it; a
 * lone `--` between them (`npm create vite@latest app -- --template react`) is dropped.
 * Returns null when there's no initializer (plain `npm init` writes a package.json instead).
 */
function npmCreateArgs(args: string[]): string[] | null {
	const rest = args.slice(1);
	const at = rest.findIndex((a) => !a.startsWith('-'));
	if (at === -1) return null;
	const after = rest.slice(at + 1);
	const dash = after.indexOf('--');
	if (dash !== -1) after.splice(dash, 1);
	return [initializerPackage(rest[at]), ...after];
}

// ─── Factory ───

export function createNpmCommand(registry: CommandRegistry, shellExecute?: ShellExecuteFn, kernel?: Kernel): Command {
	const npx = (ctx: CommandContext, args: string[]) => createNpxCommand(registry, shellExecute)({ ...ctx, args });
	return async (ctx) => {
		const subcommand = ctx.args[0];

		if (!subcommand || subcommand === '--help' || subcommand === '-h') {
			printHelp(ctx);
			return subcommand ? 0 : 1;
		}

		switch (subcommand) {
			case 'init':
			case 'create':
			case 'innit': {
				const createArgs = npmCreateArgs(ctx.args);
				if (createArgs) return npx(ctx, createArgs);
				if (subcommand !== 'init') {
					ctx.stderr.write('Usage: npm create <initializer> [args...]   (e.g. npm create vite@latest my-app)\n');
					return 1;
				}
				return npmInit(ctx);
			}
			case 'exec':
			case 'x': {
				// npm exec <pkg> [-- args]: npx without the separator.
				const args = ctx.args.slice(1);
				const dash = args.indexOf('--');
				if (dash !== -1) args.splice(dash, 1);
				return npx(ctx, args);
			}
			case 'install':
			case 'i':
			case 'add':
				return npmInstall(ctx, registry, kernel);
			case 'uninstall':
			case 'remove':
			case 'rm':
			case 'un':
				return npmUninstall(ctx, registry);
			case 'list':
			case 'ls':
				return npmList(ctx);
			case 'run':
			case 'run-script':
				return npmRun(ctx, shellExecute, registry, kernel);
			case 'start':
				return npmRun({ ...ctx, args: ['run', 'start', ...ctx.args.slice(1)] }, shellExecute, registry);
			case 'test':
				return npmRun({ ...ctx, args: ['run', 'test', ...ctx.args.slice(1)] }, shellExecute, registry);
			case 'pack':
				return npmPack(ctx);
			case 'info':
			case 'view':
			case 'show':
				return npmInfo(ctx);
			case 'search':
				return npmSearch(ctx);
			case '-v':
			case '--version':
				ctx.stdout.write(NPM_VERSION + '\n');
				return 0;
			default:
				ctx.stderr.write(`npm: unknown command '${subcommand}'\n`);
				ctx.stderr.write('Run npm --help for usage\n');
				return 1;
		}
	};
}

/**
 * Install a single npm package globally into the VFS.
 *
 * Called directly by `lifo install` to avoid the shell.execute()
 * round-trip which can silently swallow output and errors.
 */
// ─── npx ───

const NPX_CACHE = '/tmp/.npx-cache/node_modules';
// Optional dependencies a tool needs to run in a box, installed next to it in the npx cache.
// tinbase (what `supabase start` runs here) can't use native Postgres, and its PGlite engine
// fails on Lifo's filesystem, so the box uses its pg-mem engine (TINBASE_ENGINE=pgmem).
// pg-mem here is tinbase's fork, under the name tinbase imports (as its docs install it).
const NPX_COMPANIONS: Record<string, [name: string, spec: string][]> = { tinbase: [['pg-mem', 'npm:@tinbase/pg-mem@^3.2.0']] };

function findBinScript(
	vfs: VFS,
	pkgDir: string,
	binName: string | null,
): string | null {
	const pkgJsonPath = join(pkgDir, 'package.json');
	if (!vfs.exists(pkgJsonPath)) return null;
	try {
		const pkg: PackageJson = JSON.parse(vfs.readFileString(pkgJsonPath));
		const bins = getBinEntries(pkg);
		if (Object.keys(bins).length === 0) return null;
		// If a specific bin name is requested, look for it
		if (binName && bins[binName]) return resolve(pkgDir, bins[binName]);
		// Otherwise return the first entry
		const first = Object.values(bins)[0];
		return first ? resolve(pkgDir, first) : null;
	} catch {
		return null;
	}
}

/** The script of a command named `binName` from any package in `cwd`'s node_modules (npm's .bin). */
function findLocalBinByName(vfs: VFS, cwd: string, binName: string): string | null {
	const nmDir = join(cwd, 'node_modules');
	if (!vfs.exists(nmDir)) return null;
	const dirs: string[] = [];
	try {
		for (const entry of vfs.readdir(nmDir)) {
			if (entry.name.startsWith('.')) continue;
			if (!entry.name.startsWith('@')) { dirs.push(join(nmDir, entry.name)); continue; }
			try {
				for (const scoped of vfs.readdir(join(nmDir, entry.name))) dirs.push(join(nmDir, entry.name, scoped.name));
			} catch { /* not a directory */ }
		}
	} catch {
		return null;
	}
	for (const dir of dirs) {
		try {
			const bin = getBinEntries(JSON.parse(vfs.readFileString(join(dir, 'package.json'))))[binName];
			if (bin) return resolve(dir, bin);
		} catch { /* no package.json */ }
	}
	return null;
}

export function createNpxCommand(
	registry: CommandRegistry,
	shellExecute?: ShellExecuteFn,
): Command {
	return async (ctx) => {
		const rawArgs = ctx.args.slice();
		let explicitPkg: string | null = null;

		// Parse flags
		const passthrough: string[] = [];
		let i = 0;
		while (i < rawArgs.length) {
			const a = rawArgs[i];
			if (a === '-y' || a === '--yes') {
				i++;
				continue;
			}
			if (a === '--package' && i + 1 < rawArgs.length) {
				explicitPkg = rawArgs[i + 1];
				i += 2;
				continue;
			}
			if (a.startsWith('--package=')) {
				explicitPkg = a.slice('--package='.length);
				i++;
				continue;
			}
			if (a === '--version' || a === '-v') {
				ctx.stdout.write(NPM_VERSION + '\n');
				return 0;
			}
			if (a === '--help' || a === '-h') {
				ctx.stdout.write('Usage: npx [options] <package[@version]> [args...]\n\n');
				ctx.stdout.write('Options:\n');
				ctx.stdout.write('  -y, --yes              skip prompts\n');
				ctx.stdout.write('  --package=<pkg>        explicit package name\n');
				ctx.stdout.write('  -v, --version          print version\n');
				ctx.stdout.write('  -h, --help             show this help\n');
				return 0;
			}
			// First non-flag is the package spec (or bin name if --package was set)
			break;
		}

		const spec = rawArgs[i];
		if (!spec) {
			ctx.stderr.write('npx: missing package or command\n');
			ctx.stderr.write('Usage: npx <package[@version]> [args...]\n');
			return 1;
		}
		// Everything after the spec is passthrough args
		passthrough.push(...rawArgs.slice(i + 1));

		let { name: parsedName, version } = parsePackageSpec(explicitPkg || spec);
		// npx <tool Lifo can't run> → the in-VM equivalent (e.g. supabase → tinbase).
		// npx <tool Lifo has a built-in for> → that command (e.g. npx expo start → expo start).
		const builtin = !explicitPkg ? npxCommand(parsedName) : null;
		if (builtin && registry.has(builtin)) {
			const cmd = await registry.resolve(builtin);
			if (cmd) return cmd({ ...ctx, args: passthrough });
		}
		const nr = npxRedirect(parsedName);
		if (nr) { ctx.stderr.write(nr.message + '\n'); parsedName = nr.to; version = null; }
		// The bin name to look for: if --package was used, spec is the bin name; otherwise derive from package name
		const binName = explicitPkg ? spec : parsedName.split('/').pop()!;

		// 1. Check local node_modules: the package itself, then (for a bare name) a command of
		// that name from any installed package, as npm finds it in node_modules/.bin
		// (`npx tsc` runs the project's typescript, not the registry's "tsc" package).
		const localPkgDir = join(ctx.cwd, 'node_modules', parsedName);
		let scriptPath = findBinScript(ctx.vfs, localPkgDir, binName);
		if (!scriptPath && !explicitPkg && !version) scriptPath = findLocalBinByName(ctx.vfs, ctx.cwd, spec);

		// 2. Check global modules
		if (!scriptPath) {
			const globalPkgDir = join(GLOBAL_MODULES, parsedName);
			scriptPath = findBinScript(ctx.vfs, globalPkgDir, binName);
		}

		// 3. Install to cache
		if (!scriptPath) {
			const cacheDir = join(NPX_CACHE, parsedName);
			if (!ctx.vfs.exists(join(cacheDir, 'package.json'))) {
				const npmRegistry = getRegistry(ctx.env);
				try {
					const state = createInstallState(
						NPX_CACHE, ctx.vfs, npmRegistry, ctx.signal, ctx.stdout, ctx.stderr,
						false, registry, createLimiter(INSTALL_CONCURRENCY),
					);
					await installDep(state, parsedName, version || 'latest', NPX_CACHE);
					await installPeers(state);
				} catch (e) {
					ctx.stderr.write(`npx: could not install ${parsedName}: ${e instanceof Error ? e.message : String(e)}\n`);
					return 1;
				}
			}
			// Packages a tool needs in a box beyond its own dependencies (see NPX_COMPANIONS).
			for (const [companion, spec] of NPX_COMPANIONS[parsedName] ?? []) {
				if (ctx.vfs.exists(join(NPX_CACHE, companion, 'package.json'))) continue;
				try {
					const state = createInstallState(
						NPX_CACHE, ctx.vfs, getRegistry(ctx.env), ctx.signal, ctx.stdout, ctx.stderr,
						false, registry, createLimiter(INSTALL_CONCURRENCY),
					);
					await installDep(state, companion, spec, NPX_CACHE);
				} catch (e) {
					ctx.stderr.write(`npx: could not install ${companion} for ${parsedName}: ${e instanceof Error ? e.message : String(e)}\n`);
				}
			}
			scriptPath = findBinScript(ctx.vfs, cacheDir, binName);
		}

		if (!scriptPath) {
			ctx.stderr.write(`npx: could not find executable for '${binName}'\n`);
			return 1;
		}

		// 4. Execute via node (prefer direct invocation to avoid shell reentrance)
		const nodeCmd = await registry.resolve('node');
		if (nodeCmd) {
			return nodeCmd({ ...ctx, args: [scriptPath, ...passthrough] });
		}

		// Fallback: shellExecute
		if (shellExecute) {
			const cmd = ['node', scriptPath, ...passthrough]
				.map((s) => (s.includes(' ') ? `"${s}"` : s))
				.join(' ');
			return shellExecute(cmd, ctx);
		}

		ctx.stderr.write('npx: node command not available\n');
		return 1;
	};
}

export async function npmInstallGlobal(
	packageName: string,
	ctx: CommandContext,
	registry: CommandRegistry,
	kernel?: Kernel,
): Promise<number> {
	const npmRegistry = getRegistry(ctx.env);
	const startTime = Date.now();

	try { ctx.vfs.mkdir(GLOBAL_MODULES, { recursive: true }); } catch { /* exists */ }
	try { ctx.vfs.mkdir(GLOBAL_BIN, { recursive: true }); } catch { /* exists */ }

	try {
		const state = createInstallState(
			GLOBAL_MODULES, ctx.vfs, npmRegistry, ctx.signal, ctx.stdout, ctx.stderr,
			true, registry, createLimiter(INSTALL_CONCURRENCY), kernel,
		);
		const installed = await installDep(state, packageName, 'latest', GLOBAL_MODULES) + await installPeers(state);

		const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
		ctx.stdout.write(`\nadded ${installed} package${installed !== 1 ? 's' : ''} in ${elapsed}s\n`);
		return 0;
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('CORS')) {
			ctx.stderr.write(`npm ERR! network error fetching ${packageName}\n`);
			ctx.stderr.write('This may be a CORS restriction. Try: export NPM_REGISTRY=<proxy-url>\n');
		} else {
			ctx.stderr.write(`npm ERR! ${msg}\n`);
		}
		return 1;
	}
}
