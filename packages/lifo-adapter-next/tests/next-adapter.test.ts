// lifo-adapter-next in a box: the next CLI gets webpack, and turbopack.rules reach webpack.
import { describe, it, expect, afterEach } from 'vitest';
import { Sandbox, registerPackageAdapter } from '@lifo-sh/core';
import nextAdapter from '../src/index.js';

const APP = '/home/user/app';
const NEXT = `${APP}/node_modules/next`;

// The shape of next/dist/build/webpack-config.js that the adapter wraps.
const WEBPACK_CONFIG = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = getBaseWebpackConfig;
async function getBaseWebpackConfig(dir, opts) {
  return { module: { rules: [{ test: /\\.css$/, use: ['css-loader'] }] } };
}
`;

let remove: (() => void) | undefined;
afterEach(() => remove?.());

describe('lifo-adapter-next', () => {
	it('gives the next CLI webpack unless Turbopack is asked for', () => {
		const cli = `${NEXT}/dist/bin/next`;
		expect(nextAdapter.env!(cli, ['dev'], {})).toEqual({ IS_WEBPACK_TEST: '1' });
		expect(nextAdapter.env!(cli, ['dev', '--turbopack'], {})).toBeUndefined();
		expect(nextAdapter.env!(cli, ['build'], { TURBOPACK: '1' })).toBeUndefined();
		expect(nextAdapter.env!(`${APP}/node_modules/vite/bin/vite.js`, ['dev'], {})).toBeUndefined();
	});

	it("leaves a webpack-config.js it doesn't recognise as it is", () => {
		const other = 'exports.default = function build() {};\n';
		expect(nextAdapter.adapt!(other, `${NEXT}/dist/build/webpack-config.js`)).toBe(other);
	});

	it('runs in a box: IS_WEBPACK_TEST for the CLI, turbopack.rules as webpack pre-loaders', async () => {
		remove = registerPackageAdapter(nextAdapter);
		const b = await Sandbox.create({ persist: false });
		await b.fs.mkdir(`${NEXT}/dist/build`, { recursive: true });
		await b.fs.mkdir(`${NEXT}/dist/bin`, { recursive: true });
		await b.fs.writeFile(`${NEXT}/dist/build/webpack-config.js`, WEBPACK_CONFIG);
		await b.fs.writeFile(`${NEXT}/dist/bin/next`, `console.log('webpack test:', process.env.IS_WEBPACK_TEST ?? 'unset');\n`);
		await b.fs.writeFile(`${APP}/check.js`, `
const getConfig = require('next/dist/build/webpack-config.js').default;
const rules = {
  '*.css': { loaders: ['@tailwindcss/turbopack'], as: '*.css' },
  '*.svg': { loaders: ['@svgr/webpack'], as: '*.js' },
  'icons/**/*.txt': ['raw-loader'],
  '*.md': { condition: 'foreign', loaders: ['md-loader'] },
};
(async () => {
  const client = await getConfig('${APP}', { compilerType: 'client', config: { turbopack: { rules } } });
  const server = await getConfig('${APP}', { compilerType: 'server', config: { turbopack: { rules } } });
  const added = client.module.rules.slice(1);
  console.log(added.length, server.module.rules.length);
  for (const r of added) console.log(r.enforce, r.use.map((u) => u.loader).join(','));
  console.log(added[0].test('${APP}/app/globals.css'), added[0].test('${APP}/a.svg'));
  console.log(added[1].test('${APP}/icons/x/a.txt'), added[1].test('${APP}/other/a.txt'));
})();
`);
		const cli = await b.commands.run(`cd ${APP} && node node_modules/next/dist/bin/next dev && node node_modules/next/dist/bin/next dev --turbopack`);
		expect(cli.stdout).toBe('webpack test: 1\nwebpack test: unset\n');
		const r = await b.commands.run(`cd ${APP} && node check.js`);
		expect(r.stderr).toBe('');
		expect(r.stdout).toBe('2 1\npre @tailwindcss/turbopack\npre raw-loader\ntrue false\ntrue false\n');
	});
});
