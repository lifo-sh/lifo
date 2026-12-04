// An installed Lifo package (pkg/lifo-runtime.ts) loads its own files from the box, one module
// per file, and gets the running core for `@lifo-sh/core` instead of a copy from the CDN.
import { describe, it, expect } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';
import { createLifoCommand } from '../../src/index.js';

const PKG = '/usr/lib/node_modules/lifo-pkg-demo';

async function install(box: Sandbox, files: Record<string, string>) {
	for (const [rel, text] of Object.entries(files)) {
		const path = `${PKG}/${rel}`;
		await box.fs.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
		await box.fs.writeFile(path, text);
	}
}

describe('installed Lifo packages', () => {
	it('ES modules: relative imports (static, minified, re-exported, dynamic) and @lifo-sh/core', async () => {
		const box = await Sandbox.create({ persist: false });
		await install(box, {
			'package.json': JSON.stringify({ name: 'lifo-pkg-demo', type: 'module', lifo: { commands: { demo: './dist/demo.js' } } }),
			// A shared chunk, imported from two files: one module, so its state is shared.
			'dist/shared-Ab12.js': 'let n = 0;\nexport function bump() { return ++n; }\nexport const greeting = "hello";\n',
			'dist/helper.js': 'import{bump as b}from"./shared-Ab12.js";export const twice=()=>{b();return b()};\n',
			'dist/reexport.js': 'export { greeting } from "./shared-Ab12.js";\nexport * from "./helper.js";\n',
			'dist/lazy/index.js': 'export default "lazy loaded";\n',
			'dist/demo.js': [
				'#!/usr/bin/env node',
				'import { bump } from "./shared-Ab12.js";',
				'import { greeting, twice } from "./reexport.js";',
				'import { VFSError, resolve } from "@lifo-sh/core";',
				'import core from "@lifo-sh/core";',
				'export default async function (ctx) {',
				'  const lazy = (await import("./lazy")).default;',
				'  let sameCore = false;',
				'  try { ctx.vfs.readFileString("/missing"); } catch (e) { sameCore = e instanceof VFSError; }',
				'  ctx.stdout.write([greeting, bump(), twice(), lazy, sameCore, resolve("/a", "b"), typeof core.Sandbox].join(" ") + "\\n");',
				'  return 0;',
				'}',
			].join('\n'),
		});
		box.commands.register('demo', createLifoCommand(`${PKG}/dist/demo.js`, box.kernel.vfs));
		const r = await box.commands.run('demo');
		expect(r.stderr).toBe('');
		expect(r.stdout).toBe('hello 1 3 lazy loaded true /a/b function\n');
	});

	it('says which import is missing', async () => {
		const box = await Sandbox.create({ persist: false });
		await install(box, {
			'package.json': JSON.stringify({ name: 'lifo-pkg-demo', lifo: { commands: { demo: './dist/demo.js' } } }),
			'dist/demo.js': 'import { x } from "./gone.js";\nexport default async () => 0;\n',
		});
		box.commands.register('demo', createLifoCommand(`${PKG}/dist/demo.js`, box.kernel.vfs));
		const r = await box.commands.run('demo');
		expect(r.exitCode).toBe(1);
		expect(r.stderr).toContain(`cannot find './gone.js' imported from ${PKG}/dist/demo.js`);
	});

	it('CommonJS: require("@lifo-sh/core") is the running core', async () => {
		const box = await Sandbox.create({ persist: false });
		await install(box, {
			'package.json': JSON.stringify({ name: 'lifo-pkg-demo', lifo: { commands: { demo: './dist/demo.cjs' } } }),
			'dist/util.js': 'exports.label = "cjs";\n',
			'dist/demo.cjs': [
				'const { VFSError } = require("@lifo-sh/core");',
				'const { label } = require("./util");',
				'module.exports = async function (ctx) {',
				'  let same = false;',
				'  try { ctx.vfs.readFileString("/missing"); } catch (e) { same = e instanceof VFSError; }',
				'  ctx.stdout.write(label + " " + same + "\\n");',
				'  return 0;',
				'};',
			].join('\n'),
		});
		box.commands.register('demo', createLifoCommand(`${PKG}/dist/demo.cjs`, box.kernel.vfs));
		const r = await box.commands.run('demo');
		expect(r.stderr).toBe('');
		expect(r.stdout).toBe('cjs true\n');
	});
});
