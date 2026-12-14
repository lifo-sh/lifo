import { describe, it, expect, beforeEach } from 'vitest';
import { VFS } from '../../src/kernel/vfs/index.js';
import type { CommandContext } from '../../src/commands/types.js';

// lifo-sh/lifo#185: `export function*` (and `export async function*`) survived
// the ESM→CJS transform, so loading such a module threw
// "SyntaxError: Unexpected token 'export'". Each case puts a generator export
// in dep.mjs and reaches it through `import()` from main.mjs, the way the
// issue reproduces it.
describe('node: ESM generator function exports (#185)', () => {
  let vfs: VFS;

  beforeEach(() => {
    vfs = new VFS();
    vfs.mkdir('/app');
  });

  async function run(mainSrc: string): Promise<{ code: number; stdout: string; stderr: string }> {
    vfs.writeFile('/app/main.mjs', mainSrc);
    const out = { text: '', write(t: string) { this.text += t; } };
    const err = { text: '', write(t: string) { this.text += t; } };
    const ctx: CommandContext = {
      args: ['/app/main.mjs'],
      env: { HOME: '/home/user' },
      cwd: '/app',
      vfs,
      stdout: out,
      stderr: err,
      signal: new AbortController().signal,
    };
    const { default: node } = await import('../../src/commands/system/node.js');
    const code = await node(ctx);
    return { code, stdout: out.text, stderr: err.text };
  }

  it('import() of `export function* a` exposes the function (issue repro)', async () => {
    vfs.writeFile('/app/dep.mjs', 'export function* a() {}\n');
    const { code, stdout, stderr } = await run("import('./dep.mjs').then((m) => console.log(typeof m.a));\n");
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout.trim()).toBe('function');
  });

  it('generator values flow through import()', async () => {
    vfs.writeFile('/app/dep.mjs', 'export function* nums() { yield 1; yield 2; yield 3; }\n');
    const { code, stdout, stderr } = await run([
      "const m = await import('./dep.mjs');",
      'const got = [];',
      'for (const v of m.nums()) got.push(v);',
      "console.log(got.join(','));",
    ].join('\n'));
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout.trim()).toBe('1,2,3');
  });

  it('async generator export works with for await through import()', async () => {
    vfs.writeFile('/app/dep.mjs', 'export async function* nums() { yield 1; yield 2; }\n');
    const { code, stdout, stderr } = await run([
      "const m = await import('./dep.mjs');",
      'const got = [];',
      'for await (const v of m.nums()) got.push(v);',
      "console.log(got.join(','));",
    ].join('\n'));
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout.trim()).toBe('1,2');
  });

  it('export default function* still works', async () => {
    vfs.writeFile('/app/dep.mjs', 'export default function* g() { yield 7; }\n');
    const { code, stdout, stderr } = await run([
      "const m = await import('./dep.mjs');",
      'const got = [];',
      'for (const v of m.default()) got.push(v);',
      "console.log(got.join(','));",
    ].join('\n'));
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout.trim()).toBe('7');
  });

  it('plain export function still works (regression guard)', async () => {
    vfs.writeFile('/app/dep.mjs', 'export function plain() { return 42; }\n');
    const { code, stdout, stderr } = await run("const m = await import('./dep.mjs');\nconsole.log(typeof m.plain + ':' + m.plain());\n");
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout.trim()).toBe('function:42');
  });
});
