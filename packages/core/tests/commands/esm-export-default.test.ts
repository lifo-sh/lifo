import { describe, it, expect, beforeEach } from 'vitest';
import { VFS } from '../../src/kernel/vfs/index.js';
import { transformEsmToCjs } from '../../src/commands/system/node.js';
import type { CommandContext, CommandOutputStream } from '../../src/commands/types.js';

// lifo-sh/lifo#182: `export default` became `module.exports = ...`, losing the
// `default` binding and any named exports for every import shape:
// `export { default } from`, `import { default as x } from`, `import * as ns`,
// `export { default as y } from`, and default + `export async function` together.
function createContext(vfs: VFS, args: string[]): CommandContext & { stdout: CommandOutputStream & { text: string }; stderr: CommandOutputStream & { text: string } } {
  const stdout = { text: '', write(t: string) { this.text += t; } };
  const stderr = { text: '', write(t: string) { this.text += t; } };
  return {
    args,
    env: { HOME: '/home/user', USER: 'user', HOSTNAME: 'lifo' },
    cwd: '/',
    vfs,
    stdout,
    stderr,
    signal: new AbortController().signal,
  };
}

describe('ESM export default interop (#182)', () => {
  let vfs: VFS;

  beforeEach(() => {
    vfs = new VFS();
    vfs.mkdir('/home');
    vfs.mkdir('/home/user');
    vfs.mkdir('/tmp');
    // The issue's dep.mjs: a default-only module.
    vfs.writeFile('/tmp/dep.mjs', `export default function init() { return 'init'; }\n`);
  });

  async function run(script: string, file = '/tmp/test.mjs'): Promise<{ code: number; stdout: string; stderr: string }> {
    vfs.writeFile(file, script);
    const ctx = createContext(vfs, [file]);
    const { default: node } = await import('../../src/commands/system/node.js');
    const code = await node(ctx);
    return { code, stdout: ctx.stdout.text, stderr: ctx.stderr.text };
  }

  it('the verbatim issue repro: export { default } from, then dynamic import', async () => {
    vfs.writeFile('/tmp/mid.mjs', `export { default } from './dep.mjs';\n`);
    const { code, stdout } = await run(`import('./mid.mjs').then((m) => console.log(typeof m.default));\n`, '/tmp/main.mjs');
    expect(code).toBe(0);
    expect(stdout).toBe('function\n');
  });

  it('static default import through a re-export gets the function, not the namespace', async () => {
    vfs.writeFile('/tmp/mid.mjs', `export { default } from './dep.mjs';\n`);
    const { code, stdout } = await run(`
import f from './mid.mjs';
console.log(typeof f, f());
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('function init\n');
  });

  it('import { default as x } from resolves the default of a default-only module', async () => {
    const { code, stdout } = await run(`
import { default as x } from './dep.mjs';
console.log(typeof x, x());
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('function init\n');
  });

  it('import * as ns exposes .default for a default-only module', async () => {
    const { code, stdout } = await run(`
import * as ns from './dep.mjs';
console.log(typeof ns.default, ns.default());
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('function init\n');
  });

  it('export { default as y } from re-exports the default under another name', async () => {
    vfs.writeFile('/tmp/mid.mjs', `export { default as y } from './dep.mjs';\n`);
    const { code, stdout } = await run(`
import { y } from './mid.mjs';
console.log(typeof y, y());
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('function init\n');
  });

  it('import { default as x } then export default x does not throw', async () => {
    vfs.writeFile('/tmp/mid.mjs', `
import { default as x } from './dep.mjs';
export default x;
    `);
    const { code, stdout } = await run(`
const m = await import('./mid.mjs');
console.log(typeof m.default, m.default());
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('function init\n');
  });

  it('a primitive default (42, 0, null) is reachable through import * as and import()', async () => {
    vfs.writeFile('/tmp/n.mjs', `export default 42;\n`);
    vfs.writeFile('/tmp/z.mjs', `export default 0;\n`);
    vfs.writeFile('/tmp/nil.mjs', `export default null;\n`);
    const { code, stdout, stderr } = await run(`
import * as ns from './n.mjs';
import * as nil from './nil.mjs';
import d, * as zs from './z.mjs';
const m = await import('./n.mjs');
const z = await import('./z.mjs');
console.log(ns.default, nil.default, d, zs.default, m.default, z.default);
    `);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout).toBe('42 null 0 0 42 0\n');
  });

  it('export default keeps named exports (export async function)', async () => {
    vfs.writeFile('/tmp/dep2.mjs', `
export default function init() {}
export async function a() { return 'a'; }
    `);
    const { code, stdout } = await run(`
import('./dep2.mjs').then((m) => console.log(typeof m.default, typeof m.a));
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('function function\n');
  });

  it('export default keeps named exports (static named import)', async () => {
    vfs.writeFile('/tmp/dep2.mjs', `
export default function init() {}
export const version = '2.0';
export async function a() { return 'a'; }
    `);
    const { code, stdout } = await run(`
import def, { version, a } from './dep2.mjs';
console.log(typeof def, version, typeof a);
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('function 2.0 function\n');
  });

  it('export default keeps named exports written without a space (minified)', async () => {
    vfs.writeFile('/tmp/min.mjs', `export default function init() {}\nconst one = 1;\nexport{one};\n`);
    const { code, stdout } = await run(`
import def, { one } from './min.mjs';
console.log(typeof def, one);
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('function 1\n');
  });

  it('export default keeps a star re-export written without spaces (minified)', async () => {
    vfs.writeFile('/tmp/base.mjs', `export const red = 'r';\n`);
    vfs.writeFile('/tmp/star.mjs', `export default 'main';\nexport*from'./base.mjs';\n`);
    const { code, stdout } = await run(`
import def, { red } from './star.mjs';
console.log(def, red);
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('main r\n');
  });

  it('export default + export * as ns from keeps both', async () => {
    vfs.writeFile('/tmp/base.mjs', `export const red = 'r';\n`);
    vfs.writeFile('/tmp/dep4.mjs', `
export default 'main';
export * as colors from './base.mjs';
    `);
    const { code, stdout } = await run(`
import def, { colors } from './dep4.mjs';
console.log(def, colors.red);
    `);
    expect(code).toBe(0);
    expect(stdout).toBe('main r\n');
  });

  it('CJS requiring a default-only ESM module still gets the default directly', async () => {
    // The `module.exports =` strategy for default-only modules must stay: plain
    // require() interop (and the JSON default-import unit tests) depend on it.
    const { code, stdout } = await run(`
const init = require('./dep.mjs');
console.log(typeof init, init());
    `, '/tmp/test.cjs');
    expect(code).toBe(0);
    expect(stdout).toBe('function init\n');
  });
});

// lifo-sh/lifo#182: `export default` must not clobber named exports, and every
// import/re-export shape of `default` must resolve CJS-style modules (whose
// exports IS the default: `module.exports = fn`, no `.default` property).
describe('transformEsmToCjs: export default interop (#182)', () => {
  function run(src: string, mods: Record<string, unknown> = {}): Record<string, unknown> {
    const out = transformEsmToCjs(src);
    const module = { exports: {} as Record<string, unknown> };
    new Function('exports', 'require', 'module', out)(module.exports, (m: string) => {
      if (!(m in mods)) throw new Error(`unexpected require(${m})`);
      return mods[m];
    }, module);
    return module.exports;
  }

  it('export default + export async function keeps both', () => {
    const exports = run(`export default function init() {}\nexport async function a() {}\n`);
    expect(typeof exports.default).toBe('function');
    expect(typeof exports.a).toBe('function');
  });

  it('export * as counts as a named export: default is not clobbered', () => {
    const out = transformEsmToCjs(`export default 'main';\nexport * as colors from './base.js';`);
    expect(out).toContain('exports.default = ');
    expect(out).not.toContain('module.exports = ');
    const exports = run(`export default 'main';\nexport * as colors from './base.js';`, { './base.js': { red: 'r' } });
    expect(exports.default).toBe('main');
    expect(exports.colors).toEqual({ red: 'r' });
  });

  it('export { default } from resolves a CJS-style (module.exports = fn) source', () => {
    const fn = () => 'x';
    const exports = run(`export { default } from './dep.js';`, { './dep.js': fn });
    expect(exports.default).toBe(fn);
  });

  it('export { default } from prefers .default when the source has one', () => {
    const fn = () => 'x';
    const exports = run(`export { default } from './dep.js';`, { './dep.js': { default: fn, a: 1 } });
    expect(exports.default).toBe(fn);
  });

  it('export { default as y } from re-exports the default under another name', () => {
    const fn = () => 'x';
    const exports = run(`export { default as y } from './dep.js';`, { './dep.js': fn });
    expect(exports.y).toBe(fn);
  });

  it('import { default as x } from resolves a CJS-style source', () => {
    const fn = () => 'x';
    const exports = run(
      `import { default as x } from './dep.js';\nexport default x;\n`,
      { './dep.js': fn },
    );
    expect(exports).toBe(fn);
  });

  it('import { default as x } from keeps non-default named imports working', () => {
    const exports = run(
      `import { a, default as x } from './dep.js';\nexport { a, x };\n`,
      { './dep.js': { default: 'd', a: 1 } },
    );
    expect(exports.a).toBe(1);
    expect(exports.x).toBe('d');
  });

  it('import-then-export { x } of a default import re-exports the resolved default', () => {
    const fn = () => 'x';
    const exports = run(
      `import { default as x } from './dep.js';\nexport { x };\n`,
      { './dep.js': fn },
    );
    expect(exports.x).toBe(fn);
  });

  it('import * as ns exposes .default for a CJS-style source', () => {
    const fn = () => 'x';
    const exports = run(
      `import * as ns from './dep.js';\nexport const d = ns.default;\n`,
      { './dep.js': fn },
    );
    expect(exports.d).toBe(fn);
  });

  it('import * as ns leaves real namespaces (with .default) untouched', () => {
    const mod = { default: 'd', a: 1 };
    const exports = run(
      `import * as ns from './dep.js';\nexport const d = ns.default;\nexport const same = ns === require("./dep.js");\n`,
      { './dep.js': mod },
    );
    expect(exports.d).toBe('d');
    expect(exports.same).toBe(true);
  });

  it('default-only modules still assign module.exports (require() interop)', () => {
    // Guard: the JSON default-import tests and plain-CJS consumers rely on
    // `module.exports =` when there are no named exports.
    const out = transformEsmToCjs(`export default 42;`);
    expect(out).toContain('module.exports = ');
  });
});
