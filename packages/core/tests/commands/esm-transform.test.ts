import { describe, it, expect } from 'vitest';
import { transformEsmToCjs } from '../../src/commands/system/node.js';

// Ensure the transformed output has no ESM `import`/`export` statement syntax
// left (which would throw "Cannot use import statement outside a module" when
// run in the CJS wrapper).
function noEsmSyntax(out: string): boolean {
  return !out.split('\n').some(
    (l) => /^\s*import\s+[\w${*{]/.test(l) && /from\s*['"]/.test(l),
  ) && !/(^|\n)\s*export\s+(default|const|let|var|function|class|\{)/.test(out);
}

describe('transformEsmToCjs', () => {
  it('re-exports a namespace under one name (export * as X from)', () => {
    // yoctocolors' index.js, which execa loads.
    const out = transformEsmToCjs(`export * from './base.js';\nexport * as default from './base.js';\nexport * as 'odd name' from "./x.js";`);
    expect(out).not.toMatch(/export\s*\*/);
    const exports: Record<string, unknown> = {};
    const base = { red: () => 'r' };
    const x = { y: 1 };
    new Function('exports', 'require', out)(exports, (m: string) => (m === './base.js' ? base : x));
    expect(exports.red).toBe(base.red);
    expect(exports.default).toBe(base);
    expect(exports['odd name']).toBe(x);
  });

  it('transforms a plain default + named imports', () => {
    const out = transformEsmToCjs(`import fs from "fs/promises";\nimport { a, b as c } from "m";\nexport const x = 1;`);
    expect(out).toContain('require("fs/promises")');
    expect(out).toContain('require("m")');
    expect(noEsmSyntax(out)).toBe(true);
  });

  it('does not desync on a regex that follows a // comment (prettier repro)', () => {
    // The regex is on its own line after a comment whose last char is a digit.
    // Previously isRegexStart saw the comment text, misread the regex as
    // division, left it unmasked, and its inner quotes swallowed later code —
    // so the trailing import survived untransformed.
    const src = [
      'const f = (message) => message.replace(',
      '  // TODO[engine:node@>=20]: quoted after Node.js 20',
      "  /(?<=^Unexpected token )(['\"])/,",
      '  "$1",',
      ');',
      'import fs3 from "fs/promises";',
      'export { f };',
    ].join('\n');
    const out = transformEsmToCjs(src);
    expect(out).toContain('require("fs/promises")');
    expect(noEsmSyntax(out)).toBe(true);
  });

  it('validates regex flags — /[\\p{L}]/u is masked, not treated as code', () => {
    const src = [
      'const re = /[\\p{L}"\']/u;',
      'import x from "y";',
    ].join('\n');
    const out = transformEsmToCjs(src);
    expect(out).toContain('require("y")');
    expect(noEsmSyntax(out)).toBe(true);
  });

  it('treats division after a value as division, not a regex', () => {
    // `a) / b / c` must not be masked as a regex (which would swallow later code).
    const src = [
      'function g(a, b, c){ return (a) / b / c }',
      'import z from "w";',
      'export default g;',
    ].join('\n');
    const out = transformEsmToCjs(src);
    expect(out).toContain('require("w")');
    expect(noEsmSyntax(out)).toBe(true);
  });

  // A regex literal inside a ${...} expression used to throw
  // "Cannot read properties of undefined (reading 'slice')" — scanBracedExpr
  // called isRegexStart() with the wrong arguments. This is the exact shape in
  // tinbase's pgmem engine and pg-mem, so `npx tinbase --engine pgmem` died.
  it('handles a regex literal inside a ${...} template expression', () => {
    const src = [
      'export function q(labels) {',
      "  return `enum (${labels.map((l) => `'${l.replace(/'/g, \"''\")}'`).join(', ')})`;",
      '}',
      'import x from "y";',
    ].join('\n');
    const out = transformEsmToCjs(src);
    expect(out).toContain('require("y")');
    expect(noEsmSyntax(out)).toBe(true);
  });

  it('handles division inside a ${...} template expression', () => {
    const src = [
      'const s = `${a / b} and ${c / d}`;',
      'import x from "y";',
      'export { s };',
    ].join('\n');
    const out = transformEsmToCjs(src);
    expect(out).toContain('require("y")');
    expect(noEsmSyntax(out)).toBe(true);
  });

  describe('import attributes', () => {
    // Runs transformed code with a require that serves `mods`, returning module.exports.
    function run(src: string, mods: Record<string, unknown>): Record<string, unknown> {
      const out = transformEsmToCjs(src);
      const module = { exports: {} as Record<string, unknown> };
      new Function('exports', 'require', 'module', out)(module.exports, (m: string) => {
        if (!(m in mods)) throw new Error(`unexpected require(${m})`);
        return mods[m];
      }, module);
      return module.exports;
    }

    it('imports a JSON file whole (nitro runtime/meta.mjs)', () => {
      const pkg = { name: 'nitro', version: '3.0.0' };
      const exports = run(
        `import { fileURLToPath } from "node:url";\nimport packageJson from "../../package.json" with { type: "json" };\nexport const version = packageJson.version;\n`,
        { 'node:url': { fileURLToPath: () => '' }, '../../package.json': pkg },
      );
      expect(exports.version).toBe('3.0.0');
    });

    it('gives a JSON default import the file itself, even with a "default" key', () => {
      const json = { default: 'not me', other: 1 };
      expect(run(`import data from './data.json' with { type: 'json' };\nexport default data;`, { './data.json': json })).toBe(json);
      expect(run(`import * as ns from "./data.json" with { "type": "json" };\nexport default ns;`, { './data.json': json })).toEqual({ default: json });
    });

    it('accepts the older assert form and minified spacing', () => {
      const json = { v: 2 };
      expect(run(`import a from "./a.json" assert { type: "json" };\nexport default a;`, { './a.json': json })).toBe(json);
      expect(run(`import a from"./a.json"with{type:"json"};export default a;`, { './a.json': json })).toBe(json);
    });

    it('drops attributes from other imports and re-exports', () => {
      const exports = run(
        `import "./side.js" with { type: "x" };\nimport { a } from "./m.js" with { type: "x" };\nexport { b } from "./m.js" with { type: "x" };\nexport * from "./n.js" with { type: "x" };\nexport const c = a;`,
        { './side.js': {}, './m.js': { a: 1, b: 2 }, './n.js': { d: 4 } },
      );
      expect(exports).toMatchObject({ b: 2, c: 1, d: 4 });
    });

    it('leaves import-like text inside strings alone', () => {
      const out = transformEsmToCjs(`const s = 'import x from "y" with { type: "json" }';\nexport { s };`);
      expect(out).toContain(`'import x from "y" with { type: "json" }'`);
    });
  });
});

describe('transformEsmToCjs: wrapper-parameter names (Vite 8, oxc-parser)', () => {
	it('leaves a nested `let exports` alone instead of hoisting it as var', () => {
		// Vite 8's module-runner: a block-scoped `exports` inside an `if`, and another one in
		// the enclosing method. As `var` the inner one clashed with the outer `let`.
		const src = [
			'export class Runner {',
			'\tasync run(r) {',
			'\t\tif (r.ext) {',
			'\t\t\tlet exports = await r.load();',
			'\t\t\treturn exports;',
			'\t\t}',
			'\t\tlet meta = 1, exports = Object.create(null);',
			'\t\treturn exports;',
			'\t}',
			'}',
		].join('\n');
		const out = transformEsmToCjs(src);
		expect(out).toContain('let exports = await r.load();');
		expect(() => new Function('exports', 'require', 'module', out)).not.toThrow();
	});

	it('still turns a module-level declaration of a wrapper name into var', () => {
		const out = transformEsmToCjs('const __dirname = "/x";\nexport const a = __dirname;');
		expect(out).toContain('var __dirname = "/x"');
		expect(() => new Function('exports', 'require', 'module', '__filename', '__dirname', out)).not.toThrow();
	});

	it('handles a trailing comma in `export { … } from`', () => {
		const out = transformEsmToCjs('export {\n  ParseResult,\n  Severity,\n} from "./bindings.js";');
		expect(out).not.toContain("exports, ''");
		expect(out).toContain("'Severity'");
		expect(() => new Function('exports', 'require', 'module', out)).not.toThrow();
	});

  it('reads a slash after a call as division, not a regex (Claude Code cli.js)', () => {
    // `getTime()/1000` and, a kilobyte later on the same line, "https://…": scanned as a regex
    // from the first slash to the second, the candidate compiled and the masker lost sync, so
    // later imports stayed as import statements.
    const filler = 'x'.repeat(1200);
    const src = `var W=new Date().getTime()/1000;var F="${filler}";var U="https://example.com/x";\nimport{randomUUID as R}from"crypto";export const v=W>0&&typeof R;`;
    const out = transformEsmToCjs(src);
    expect(out).toContain('require("crypto")');
    expect(noEsmSyntax(out)).toBe(true);
    // After a control statement's condition, a slash still starts a regex.
    const re = transformEsmToCjs(`if(a)/["']/.test(b);\nimport x from "y";`);
    expect(re).toContain('require("y")');
    expect(re).toContain(`/["']/.test(b)`);
  });
});

describe('transformEsmToCjs: generator function exports (#185)', () => {
	// Runs the transformed module body and returns what it exported.
	function run(src: string): Record<string, unknown> {
		const out = transformEsmToCjs(src);
		const module = { exports: {} as Record<string, unknown> };
		new Function('exports', 'require', 'module', out)(module.exports, () => {
			throw new Error('unexpected require');
		}, module);
		return module.exports;
	}

	it('transforms export function* into a named CJS export', () => {
		const src = 'export function* a() { yield 1; yield 2; }';
		const out = transformEsmToCjs(src);
		expect(noEsmSyntax(out)).toBe(true);
		expect(out).toContain('exports.a = a;');
		const exports = run(src);
		expect(typeof exports.a).toBe('function');
		const it = (exports.a as () => Generator<number>)();
		expect(it.next().value).toBe(1);
		expect(it.next().value).toBe(2);
		expect(it.next().done).toBe(true);
	});

	it('transforms export async function* into a named CJS export', async () => {
		const src = 'export async function* b() { yield 1; yield 2; }';
		const out = transformEsmToCjs(src);
		expect(noEsmSyntax(out)).toBe(true);
		expect(out).toContain('exports.b = b;');
		const exports = run(src);
		const gen = (exports.b as () => AsyncGenerator<number>)();
		expect(typeof gen[Symbol.asyncIterator]).toBe('function');
		const got: number[] = [];
		for await (const v of gen) got.push(v);
		expect(got).toEqual([1, 2]);
	});

	it('transforms the "function *name" spacing too', () => {
		const src = 'export function *c() { yield 3; }';
		const out = transformEsmToCjs(src);
		expect(noEsmSyntax(out)).toBe(true);
		expect(out).toContain('exports.c = c;');
		const exports = run(src);
		expect([...(exports.c as () => Generator<number>)()]).toEqual([3]);
	});

	it('leaves `export function*` inside a template literal alone', () => {
		// The masker replaces the whole literal before the decl regex runs, so
		// the `${fn}` can never be mistaken for an export declaration.
		const src = 'const fn = "g";\nconst s = `export function* ${fn}`;\nexport { s };';
		const out = transformEsmToCjs(src);
		expect(out).toContain('`export function* ${fn}`');
		expect(noEsmSyntax(out)).toBe(true);
		expect(run(src).s).toBe('export function* g');
	});

	it('keeps export default function* working (module.exports = function*)', () => {
		const src = 'export default function* g() { yield 7; }';
		const out = transformEsmToCjs(src);
		expect(noEsmSyntax(out)).toBe(true);
		expect(out).toContain('module.exports = function* g()');
		const exports = run(src);
		expect([...(exports as unknown as () => Generator<number>)()]).toEqual([7]);
	});
});
