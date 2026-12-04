// npm in a box against a registry that drops requests and rate-limits, and an install whose
// dependency went missing: retried like npm, and put back by the next `npm install`.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { Sandbox } from '../../src/sandbox/Sandbox.js';

const R = 'https://registry.test';
const APP = '/home/user/app';

/** A .tgz with package/package.json and package/index.js, as npm publishes. */
function tarball(pkg: Record<string, unknown>): Uint8Array {
	const enc = new TextEncoder();
	const files: [string, Uint8Array][] = [
		['package/package.json', enc.encode(JSON.stringify(pkg))],
		['package/index.js', enc.encode(`module.exports = ${JSON.stringify(pkg.name)};\n`)],
	];
	const blocks: Uint8Array[] = [];
	for (const [name, data] of files) {
		const h = new Uint8Array(512);
		const put = (s: string, at: number) => h.set(enc.encode(s), at);
		put(name, 0);
		put('0000644\0', 100);
		put('0000000\0', 108);
		put('0000000\0', 116);
		put(data.length.toString(8).padStart(11, '0') + '\0', 124);
		put('00000000000\0', 136);
		put('        ', 148);
		put('0', 156);
		put('ustar\0' + '00', 257);
		put(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
		blocks.push(h, data, new Uint8Array((512 - (data.length % 512)) % 512));
	}
	blocks.push(new Uint8Array(1024));
	const tar = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0));
	let at = 0;
	for (const b of blocks) { tar.set(b, at); at += b.length; }
	return gzipSync(tar);
}

const PACKAGES: Record<string, Record<string, unknown>> = {
	'lifo-test-a': { name: 'lifo-test-a', version: '1.0.0', dependencies: { 'lifo-test-b': '^1.0.0' } },
	'lifo-test-b': { name: 'lifo-test-b', version: '1.0.0' },
};

/**
 * A fake registry. `faults[url]` lists what its first requests get before a real answer:
 * 'network' (fetch rejects), or an HTTP status.
 */
function fakeRegistry(faults: Record<string, Array<'network' | number>> = {}) {
	const requests: string[] = [];
	vi.stubGlobal('fetch', async (input: string | URL | Request) => {
		const url = String(input instanceof Request ? input.url : input);
		requests.push(url);
		const fault = faults[url]?.shift();
		if (fault === 'network') throw new TypeError('fetch failed');
		if (typeof fault === 'number') return new Response('busy', { status: fault, headers: fault === 429 ? { 'retry-after': '0' } : {} });
		const m = /^https:\/\/registry\.test\/([^/]+)(\/-\/.*\.tgz)?$/.exec(url);
		const pkg = m && PACKAGES[decodeURIComponent(m[1])];
		if (!pkg) return new Response('{}', { status: 404 });
		if (m[2]) return new Response(tarball(pkg) as unknown as BodyInit);
		const tgz = `${R}/${pkg.name}/-/${pkg.name}-${pkg.version}.tgz`;
		return Response.json({ name: pkg.name, 'dist-tags': { latest: pkg.version }, versions: { [pkg.version as string]: { ...pkg, dist: { tarball: tgz } } } });
	});
	return requests;
}

async function app() {
	const box = await Sandbox.create({ persist: false });
	await box.fs.mkdir(APP, { recursive: true });
	await box.fs.writeFile(`${APP}/package.json`, JSON.stringify({ name: 'app', dependencies: { 'lifo-test-a': '^1.0.0' } }));
	const run = (cmd: string) => box.commands.run(`cd ${APP} && NPM_REGISTRY=${R} ${cmd}`);
	return { box, run };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('npm install', () => {
	it('retries a dropped request, a 503 and a 429, as npm does', async () => {
		const requests = fakeRegistry({
			[`${R}/lifo-test-a`]: [429],
			[`${R}/lifo-test-b/-/lifo-test-b-1.0.0.tgz`]: ['network', 503],
		});
		const { run } = await app();
		const r = await run('npm install');
		expect(r.stderr).toBe('');
		expect((await run(`node -e "console.log(require('lifo-test-a'), require('lifo-test-b'))"`)).stdout).toBe('lifo-test-a lifo-test-b\n');
		expect(requests.filter((u) => u.endsWith('lifo-test-b-1.0.0.tgz'))).toHaveLength(3);
	});

	it('says what the registry answered, and stops retrying after two', async () => {
		// Down for good: every lookup gets three tries, with waits between them (npm then
		// also tries the package nested, after the top-level install failed).
		const requests = fakeRegistry({ [`${R}/lifo-test-b`]: Array(12).fill(502) });
		const { run } = await app();
		const t0 = performance.now();
		const r = await run('npm install');
		expect(requests.filter((u) => u === `${R}/lifo-test-b`).length % 3).toBe(0);
		expect(performance.now() - t0).toBeGreaterThan(1500);
		expect(r.stderr).toContain('could not install lifo-test-b: Registry returned 502');
		expect(r.stderr).not.toContain('not found');
	});

	it('puts back a dependency that went missing', async () => {
		fakeRegistry();
		const { box, run } = await app();
		await run('npm install');
		await box.commands.run(`rm -rf ${APP}/node_modules/lifo-test-b`);
		const again = await run('npm install');
		expect(again.stdout).toContain('lifo-test-b@^1.0.0');
		expect((await run(`node -e "console.log(require('lifo-test-b'))"`)).stdout).toBe('lifo-test-b\n');
		// Nothing missing: nothing fetched.
		const quiet = await run('npm install');
		expect(quiet.stdout).not.toContain('lifo-test-');
	});
});
