// Package adapters (commands/system/package-adapters.ts): code outside core fits a package to a
// box by rewriting a module's source as node loads it, or giving a program env defaults.
import { describe, it, expect } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';
import { registerPackageAdapter } from '../../src/index.js';

const APP = '/home/user/app';

describe('package adapters', () => {
	it('rewrite matching modules and give programs env defaults, until removed', async () => {
		const b = await Sandbox.create({ persist: false });
		await b.fs.mkdir(`${APP}/node_modules/tool/bin`, { recursive: true });
		await b.fs.writeFile(`${APP}/node_modules/tool/lib.js`, `module.exports = () => 'native path';\n`);
		await b.fs.writeFile(`${APP}/node_modules/tool/bin/tool`, `console.log(require('../lib.js')(), process.env.TOOL_MODE ?? 'unset');\n`);
		const remove = registerPackageAdapter({
			name: 'tool',
			files: /\/node_modules\/tool\/lib\.js$/,
			adapt: (source) => source.replace("'native path'", "'box path'"),
			env: (entry, args) => (entry.endsWith('/tool/bin/tool') && !args.includes('--native') ? { TOOL_MODE: 'wasm' } : undefined),
		});
		try {
			const run = (cmd: string) => b.commands.run(`cd ${APP} && ${cmd}`).then((r) => r.stdout);
			expect(await run('node node_modules/tool/bin/tool')).toBe('box path wasm\n');
			expect(await run('node node_modules/tool/bin/tool --native')).toBe('box path unset\n');
			expect(await run('TOOL_MODE=mine node node_modules/tool/bin/tool')).toBe('box path mine\n');
		} finally {
			remove();
		}
		const after = await b.commands.run(`cd ${APP} && node node_modules/tool/bin/tool`);
		expect(after.stdout).toBe('native path unset\n');
	});
});
