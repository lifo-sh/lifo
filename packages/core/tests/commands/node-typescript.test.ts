// TypeScript and JSX files in node, as Node 22.18+ runs `node file.ts` (node-compat/typescript.ts).
import { describe, it, expect } from 'vitest';
import { Sandbox } from '../../src/sandbox/Sandbox.js';
import { stripJsonComments, jsxOptionsFromTsconfig } from '../../src/node-compat/typescript.js';

const APP = '/home/user/app';

async function box(files: Record<string, string>) {
	const b = await Sandbox.create({ persist: false });
	for (const [path, content] of Object.entries(files)) {
		const full = `${APP}/${path}`;
		await b.fs.mkdir(full.slice(0, full.lastIndexOf('/')), { recursive: true });
		await b.fs.writeFile(full, content);
	}
	return b;
}

describe('TypeScript files in node', () => {
	it('strips types, compiles enums, and resolves imports TypeScript-style', async () => {
		const b = await box({
			'main.ts': [
				`import { greet, type Greeting } from './greet';`,
				`import { add } from './math.js';`,
				`enum Color { Red, Green }`,
				`interface Point { x: number; y: number }`,
				`const p: Point = { x: 1, y: 2 };`,
				`const g: Greeting = greet('box');`,
				`console.log(g, add(p.x, p.y), Color.Green, Color[0], (p as Point).x satisfies number);`,
			].join('\n'),
			'greet.ts': `export type Greeting = string;\nexport function greet(name: string): Greeting { return \`hi \${name}\`; }\n`,
			'math.ts': `export const add = (a: number, b: number): number => a + b;\n`,
		});
		const r = await b.commands.run(`cd ${APP} && node main.ts`);
		expect(r.stderr).toBe('');
		expect(r.stdout).toBe('hi box 3 1 Red 1\n');
	});

	it('runs .mts as an ES module and .tsx with the JSX factory from tsconfig.json', async () => {
		const b = await box({
			'esm.mts': `const n: number = await Promise.resolve(42);\nconsole.log(typeof require, n);\n`,
			'tsconfig.json': `{\n  // comments and trailing commas, as tsconfig allows\n  "compilerOptions": { "jsx": "react", "jsxFactory": "h", },\n}\n`,
			'view.tsx': `const h = (tag: string, props: object | null, ...kids: unknown[]) => \`<\${tag}>\${kids.join('')}</\${tag}>\`;\nconst name: string = 'box';\nconsole.log(<b>hi {name}</b>);\n`,
		});
		const esm = await b.commands.run(`cd ${APP} && node esm.mts`);
		expect(esm.stdout).toBe('function 42\n');
		const tsx = await b.commands.run(`cd ${APP} && node view.tsx`);
		expect(tsx.stderr).toBe('');
		expect(tsx.stdout).toBe('<b>hi box</b>\n');
	});

	it('reads tsconfig JSX options from JSONC', () => {
		expect(stripJsonComments('{"a": "x // not a comment", /* c */ "b": [1, 2,], }')).toBe('{"a": "x // not a comment",  "b": [1, 2] }');
		expect(jsxOptionsFromTsconfig('{"compilerOptions": {"jsx": "react-jsx", "jsxImportSource": "preact"}}')).toEqual({ importSource: 'preact' });
	});
});
