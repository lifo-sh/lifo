/**
 * lifo-adapter-next: Next.js in a Lifo box, unmodified on disk. Register it once per page,
 * worker or process that runs boxes:
 *
 *   import { registerPackageAdapter } from '@lifo-sh/core';
 *   import nextAdapter from 'lifo-adapter-next';
 *   registerPackageAdapter(nextAdapter);
 *
 * Next.js 16 bundles with Turbopack, which is native only (no WebAssembly build), so a box runs
 * `next dev` and `next build` with webpack, which Next.js still ships. Two things make that the
 * default without changing a project:
 *
 * 1. The `next` CLI gets IS_WEBPACK_TEST=1, Next.js's own switch to webpack, unless Turbopack is
 *    asked for (--turbopack, TURBOPACK or NEXT_RSPACK in the environment).
 * 2. Projects set up for Turbopack keep their loaders in `turbopack.rules`, which webpack never
 *    reads (create-next-app puts Tailwind there). On a real machine `next dev --webpack` would
 *    serve such a project unstyled. This carries those rules over as webpack loaders, by wrapping
 *    getBaseWebpackConfig in next/dist/build/webpack-config.js as the box loads it.
 */
import type { PackageAdapter } from '@lifo-sh/core';

/**
 * Appended to next/dist/build/webpack-config.js, whose getBaseWebpackConfig is renamed so this
 * one wraps it. Turbopack's rule loaders are webpack loaders, so the rules that keep a file's
 * type carry over as webpack pre-loaders on the client compiler (the one that emits CSS and
 * client code). Rules with conditions, or that turn a file into another type (`as: '*.js'`), are
 * left out: Next's own webpack rules already handle those files differently.
 */
const NEXT_TURBOPACK_RULES = String.raw`
;async function getBaseWebpackConfig(dir, opts) {
	const webpackConfig = await __lifoBaseWebpackConfig(dir, opts);
	try {
		__lifoTurbopackRules(webpackConfig, opts, dir);
	} catch (err) {
		console.warn('[lifo] turbopack.rules were not applied to webpack: ' + (err && err.message));
	}
	return webpackConfig;
}
function __lifoGlobRegExp(glob) {
	let s = glob.replace(/^\.\//, '').replace(/[.+^$()|[\]\\]/g, '\\$&');
	s = s.replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0002').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
	s = s.replace(/\{([^{}]*)\}/g, (_, alts) => '(?:' + alts.split(',').join('|') + ')');
	s = s.replace(/\u0001/g, '(?:.*/)?').replace(/\u0002/g, '.*');
	return new RegExp('^' + s + '$');
}
function __lifoTurbopackRules(webpackConfig, opts, dir) {
	const rules = opts && opts.config && opts.config.turbopack && opts.config.turbopack.rules;
	if (!rules || typeof rules !== 'object' || opts.compilerType !== 'client') return;
	if (!webpackConfig.module) webpackConfig.module = {};
	if (!Array.isArray(webpackConfig.module.rules)) webpackConfig.module.rules = [];
	const path = require('path');
	const isLoader = (l) => typeof l === 'string' || (!!l && typeof l === 'object' && typeof l.loader === 'string');
	for (const glob of Object.keys(rules)) {
		const value = rules[glob];
		const list = Array.isArray(value) && value.every(isLoader) ? [{ loaders: value }] : Array.isArray(value) ? value : [value];
		const ext = (glob.match(/\.[^./*{}]+$/) || [''])[0];
		const byPath = glob.includes('/');
		const re = __lifoGlobRegExp(glob);
		for (const rule of list) {
			if (!rule || typeof rule !== 'object' || rule.condition) continue;
			const loaders = rule.loaders;
			if (!Array.isArray(loaders) || loaders.length === 0 || !loaders.every(isLoader)) continue;
			if (rule.as && (!ext || !String(rule.as).endsWith(ext))) continue;
			webpackConfig.module.rules.push({
				enforce: 'pre',
				test: (file) => re.test(byPath ? path.relative(dir, file).split(path.sep).join('/') : path.basename(file)),
				use: loaders.map((l) => (typeof l === 'string' ? { loader: l } : l)),
			});
		}
	}
}
`;

const WEBPACK_CONFIG = /\/node_modules\/next\/dist\/build\/webpack-config\.js$/;
const NEXT_CLI = /\/next\/dist\/bin\/next$/;

export const nextAdapter: PackageAdapter = {
	name: 'next',
	files: WEBPACK_CONFIG,
	adapt(source) {
		const declaration = /\basync function getBaseWebpackConfig\(/;
		// Another Next.js version without this function: leave it as it is.
		if (!declaration.test(source)) return source;
		return source.replace(declaration, 'async function __lifoBaseWebpackConfig(') + NEXT_TURBOPACK_RULES;
	},
	env(entry, args, env) {
		if (!NEXT_CLI.test(entry)) return undefined;
		const wantsTurbopack = !!env.TURBOPACK || !!env.NEXT_RSPACK || args.some((a) => a === '--turbopack' || a === '--turbo');
		return wantsTurbopack ? undefined : { IS_WEBPACK_TEST: '1' };
	},
};

export default nextAdapter;
