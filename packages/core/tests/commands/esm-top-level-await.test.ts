/**
 * ESM top-level await in imported modules (lifo-sh/lifo#183).
 *
 * A module that imports a file with top-level await used to throw
 * `SyntaxError: … missing ) after argument list` because every imported module
 * is wrapped in a non-async `new Function`. Entry files already worked. These
 * tests pin: the verbatim repro, dynamic import(), transitive graphs, default +
 * named exports, downstream use of the awaited value, CJS require() staying a
 * clear error (never a silent promise), and the entry-file regression guard.
 * Review round 2 pinned the scanner regressions: exported declarations with TLA,
 * for-await nested in async functions, import(await ...), and orphaned rejections
 * from caught CJS requires.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { VFS } from '../../src/kernel/vfs/index.js';
import type { CommandContext, CommandOutputStream } from '../../src/commands/types.js';
import { scanEsmTla, mayAwaitAtTopLevel } from '../../src/node-compat/await-context.js';

function createContext(vfs: VFS, args: string[], cwd = '/'): CommandContext & { stdout: CommandOutputStream & { text: string }; stderr: CommandOutputStream & { text: string } } {
  const stdout = { text: '', write(t: string) { this.text += t; } };
  const stderr = { text: '', write(t: string) { this.text += t; } };
  return {
    args,
    env: { HOME: '/home/user', USER: 'user', HOSTNAME: 'lifo' },
    cwd,
    vfs,
    stdout,
    stderr,
    signal: new AbortController().signal,
  };
}

async function runNode(vfs: VFS, args: string[], cwd = '/'): Promise<{ code: number; ctx: ReturnType<typeof createContext> }> {
  const { default: node } = await import('../../src/commands/system/node.js');
  const ctx = createContext(vfs, args, cwd);
  const code = await node(ctx);
  return { code, ctx };
}

describe('ESM top-level await in imported modules', () => {
  let vfs: VFS;

  beforeEach(() => {
    vfs = new VFS();
    vfs.mkdir('/home');
    vfs.mkdir('/home/user');
    vfs.mkdir('/tmp');
    vfs.mkdir('/usr', { recursive: true });
    vfs.mkdir('/usr/share/pkg/node_modules', { recursive: true });
  });

  it('imports a module with top-level await (verbatim repro of #183)', async () => {
    vfs.writeFile('/tmp/mod.mjs', 'const x = await Promise.resolve(1);\nexport default x;\n');
    vfs.writeFile('/tmp/main.mjs', "import x from './mod.mjs';\nconsole.log(x);\n");
    const { code, ctx } = await runNode(vfs, ['/tmp/main.mjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('1\n');
    expect(ctx.stderr.text).toBe('');
  });

  it("dynamic import() of a top-level-await module resolves and does not reject", async () => {
    // Named export: module.exports stays an object the resolved namespace can
    // carry (a bare \`module.exports = 7\` default has no .default to read —
    // the pre-existing interop only synthesizes .default for objects).
    vfs.writeFile('/tmp/mod.mjs', 'const v = await Promise.resolve(7);\nexport const value = v;\n');
    vfs.writeFile('/tmp/main.mjs', [
      "import('./mod.mjs').then((m) => { console.log('ok', m.value); }).catch((e) => { console.log('caught', String(e)); });",
    ].join('\n'));
    const { code, ctx } = await runNode(vfs, ['/tmp/main.mjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('ok 7\n');
    expect(ctx.stderr.text).toBe('');
  });

  it('transitive graph: main -> mid -> mod with top-level await', async () => {
    // mid has no TLA of its own but is tainted through mod; the re-export
    // getter reads mod's exports only after mod's await settled.
    vfs.writeFile('/tmp/mod.mjs', 'const v = await Promise.resolve("deep");\nexport const value = v;\n');
    vfs.writeFile('/tmp/mid.mjs', "export { value } from './mod.mjs';\n");
    vfs.writeFile('/tmp/main.mjs', "import { value } from './mid.mjs';\nconsole.log(value);\n");
    const { code, ctx } = await runNode(vfs, ['/tmp/main.mjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('deep\n');
  });

  it('module with top-level await and both default and named exports', async () => {
    vfs.writeFile('/tmp/mod.mjs', [
      'const a = await Promise.resolve(1);',
      'export default a + 10;',
      'export const named = a + 100;',
    ].join('\n'));
    vfs.writeFile('/tmp/main.mjs', "import d, { named } from './mod.mjs';\nconsole.log(d, named);\n");
    const { code, ctx } = await runNode(vfs, ['/tmp/main.mjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('11 101\n');
  });

  it('awaited value feeds a downstream import (chained TLA modules)', async () => {
    vfs.writeFile('/tmp/a.mjs', 'await Promise.resolve();\nexport const base = 5;\n');
    vfs.writeFile('/tmp/b.mjs', "import { base } from './a.mjs';\nexport const derived = await Promise.resolve(base * 2);\n");
    vfs.writeFile('/tmp/main.mjs', "import { derived } from './b.mjs';\nconsole.log(derived);\n");
    const { code, ctx } = await runNode(vfs, ['/tmp/main.mjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('10\n');
  });

  it('CJS require() of a top-level-await module fails loudly, never with a promise', async () => {
    vfs.writeFile('/tmp/mod.mjs', 'await Promise.resolve();\nexport default 1;\n');
    vfs.writeFile('/tmp/main.cjs', "try {\n  const m = require('./mod.mjs');\n  console.log('REQUIRE_RETURNED', typeof m, m && typeof m.then === 'function' ? 'thenable' : 'not-thenable');\n} catch (e) {\n  console.log('THREW', e && e.code ? e.code : String(e));\n}\n");
    const { code, ctx } = await runNode(vfs, ['/tmp/main.cjs']);
    expect(code).toBe(0);
    // The point of the test: never a silent promise. Loud failure is fine.
    expect(ctx.stdout.text).not.toContain('REQUIRE_RETURNED thenable');
    expect(ctx.stdout.text).toContain('THREW');
    expect(ctx.stderr.text).toBe('');
  });

  it('entry-file top-level await still works (regression guard)', async () => {
    vfs.writeFile('/tmp/main.mjs', 'const result = await Promise.resolve(42);\nconsole.log(result);\n');
    const { code, ctx } = await runNode(vfs, ['/tmp/main.mjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('42\n');
  });

  it('top-level await with side effects runs before the importer continues', async () => {
    vfs.writeFile('/tmp/mod.mjs', 'console.log("mod: start");\nawait Promise.resolve();\nconsole.log("mod: end");\nexport const ok = true;\n');
    vfs.writeFile('/tmp/main.mjs', "import { ok } from './mod.mjs';\nconsole.log('main:', ok);\n");
    const { code, ctx } = await runNode(vfs, ['/tmp/main.mjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('mod: start\nmod: end\nmain: true\n');
  });

  it('exported declarations with top-level await are scanned (export const/let x = await ...)', async () => {
    // `export <declaration>` carries no source; the declaration still evaluates at
    // the top level, so the scanner must walk it (review round 2, defect A).
    // (The destructuring form, `export const { a } = await ...`, is blocked by a
    // pre-existing transformEsmToCjs gap — it fails without TLA too — not the scan.)
    vfs.writeFile('/tmp/mod.mjs', 'export const x = await Promise.resolve(1);\nexport let z = await Promise.resolve(3);\n');
    vfs.writeFile('/tmp/main.mjs', "import { x, z } from './mod.mjs';\nconsole.log(x, z);\n");
    const { code, ctx } = await runNode(vfs, ['/tmp/main.mjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('1 3\n');
    expect(ctx.stderr.text).toBe('');
  });

  it('for await inside an async function is not top-level await (CJS require works)', async () => {
    // `for await` at function depth > 0 is ordinary code: flagging it tainted the
    // module and broke CJS require() of stream-consuming code (defect B).
    vfs.writeFile('/tmp/mod.mjs', 'async function consume(xs) { let n = 0; for await (const x of xs) { n += x; } return n; }\nexport { consume };\n');
    vfs.writeFile('/tmp/main.cjs', "const m = require('./mod.mjs');\nconsole.log('typeof', typeof m.consume);\nconsole.log('callable', m.consume([1, 2, 3]) instanceof Promise);\n");
    const { code, ctx } = await runNode(vfs, ['/tmp/main.cjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('typeof function\ncallable true\n');
    expect(ctx.stderr.text).toBe('');
  });

  it('scans await inside a dynamic import() argument (import(await ...))', () => {
    // End-to-end this shape is unreachable — the dynamic-import rewrite wraps the
    // argument in a non-async callback — so the scanner itself is pinned here
    // (defect C): `import(await ...)` is top-level await even though the specifier
    // is not a static edge, while a plain import() is not.
    expect(scanEsmTla('const m = import(await Promise.resolve("./mod.mjs"));\n')?.hasTla).toBe(true);
    expect(scanEsmTla('const m = import("./mod.mjs");\n')?.hasTla).toBe(false);
  });

  it('caught CJS require() of a rejecting top-level-await module leaves no orphaned rejection', async () => {
    // require() throws ERR_REQUIRE_ASYNC_MODULE; a caught throw must not leave the
    // module's evaluation promise rejecting unobserved once the entry has carried
    // on — no [unhandledRejection] noise, clean exit (defect D).
    vfs.writeFile('/tmp/mod.mjs', 'await Promise.reject(new Error("boom-d"));\nexport const v = 1;\n');
    vfs.writeFile('/tmp/main.cjs', "try { require('./mod.mjs'); } catch (e) { console.log('caught', e.code); }\nconsole.log('entry-continued');\n");
    const { code, ctx } = await runNode(vfs, ['/tmp/main.cjs']);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('caught ERR_REQUIRE_ASYNC_MODULE\nentry-continued\n');
    expect(ctx.stderr.text).toBe('');
  });

  const SLOW = 'await new Promise((r) => setTimeout(r, 20));\nexport const v = "done";\n';

  async function run(main: string, files: Record<string, string>) {
    for (const [name, source] of Object.entries(files)) vfs.writeFile('/tmp/' + name, source);
    vfs.writeFile('/tmp/main.mjs', main);
    const { code, ctx } = await runNode(vfs, ['/tmp/main.mjs']);
    return { code, stdout: ctx.stdout.text, stderr: ctx.stderr.text };
  }

  it("import() of the issue's repro module (a primitive default) gives the value", async () => {
    const { stdout } = await run("console.log((await import('./mod.mjs')).default);\n", {
      'mod.mjs': 'const x = await Promise.resolve(1);\nexport default x;\n',
    });
    expect(stdout).toBe('1\n');
  });

  it('a second import() of a module still evaluating waits for it', async () => {
    const { stdout } = await run(
      "const p = import('./slow.mjs');\nconst q = await import('./slow.mjs');\nconsole.log(q.v, (await p).v);\n",
      { 'slow.mjs': SLOW },
    );
    expect(stdout).toBe('done done\n');
  });

  it('parallel imports sharing a top-level-await dependency both wait for it', async () => {
    const { stdout } = await run(
      "const [a, b] = await Promise.all([import('./a.mjs'), import('./b.mjs')]);\nconsole.log(a.x, b.x);\n",
      {
        'slow.mjs': SLOW,
        'a.mjs': "import { v } from './slow.mjs';\nexport const x = 'a:' + v;\n",
        'b.mjs': "import { v } from './slow.mjs';\nexport const x = 'b:' + v;\n",
      },
    );
    expect(stdout).toBe('a:done b:done\n');
  });

  it('importing a module that rejected rejects again', async () => {
    const { stdout } = await run(
      "for (let i = 0; i < 2; i++) {\n  try { await import('./bad.mjs'); console.log('resolved'); } catch { console.log('rejected'); }\n}\n",
      { 'bad.mjs': "export const early = 1;\nawait null;\nthrow new Error('boom');\n" },
    );
    expect(stdout).toBe('rejected\nrejected\n');
  });

  it('evaluates earlier synchronous imports before a top-level-await one', async () => {
    const { stdout } = await run(
      "import './env.mjs';\nimport { url } from './db.mjs';\nconsole.log(url);\n",
      {
        'env.mjs': "globalThis.LIFO_183_URL = 'sqlite://x';\n",
        'db.mjs': 'const u = globalThis.LIFO_183_URL;\nawait null;\nexport const url = String(u);\n',
      },
    );
    expect(stdout).toBe('sqlite://x\n');
  });

  it('an unhandled rejection in a top-level-await dependency fails the run, not the host', async () => {
    const { code, stderr } = await run("import './x.mjs';\nsetTimeout(() => console.log('survived'), 50);\n", {
      'x.mjs': "await null;\nPromise.reject(new Error('loose'));\n",
    });
    expect(code).toBe(1);
    expect(stderr).toContain('loose');
  });

  const REQUIRE = [
    "import { createRequire } from 'node:module';",
    "const require = createRequire(import.meta.url);",
    "const attempt = () => { try { console.log('returned', typeof require('./m.mjs').then); } catch (e) { console.log(e.code); } };",
    '',
  ].join('\n');

  it('createRequire() in the entry never hands back the evaluation promise', async () => {
    const { stdout } = await run(REQUIRE + 'attempt();\n', { 'm.mjs': SLOW });
    expect(stdout).toBe('ERR_REQUIRE_ASYNC_MODULE\n');
  });

  it('require() of a module an import() is still evaluating throws, not partial exports', async () => {
    const { stdout } = await run(REQUIRE + "const p = import('./m.mjs');\nattempt();\nawait p;\n", { 'm.mjs': SLOW });
    expect(stdout).toBe('ERR_REQUIRE_ASYNC_MODULE\n');
  });

  it('require() of a module that failed to evaluate throws, not partial exports', async () => {
    const { stdout } = await run(REQUIRE + "await import('./m.mjs').catch(() => {});\nattempt();\n", {
      'm.mjs': "export const early = 1;\nawait null;\nthrow new Error('boom');\n",
    });
    expect(stdout).toBe('ERR_REQUIRE_ASYNC_MODULE\n');
  });

  // The cheap check that decides whether a module has to be parsed at all. A false
  // `false` would load a top-level-await module synchronously, so it must see every form.
  it('mayAwaitAtTopLevel sees every form of top-level await', () => {
    const forms = [
      'await x;', 'await(x);', 'await [1];', 'await -1;', 'const a = await x;', 'for await (const v of x) {}',
      'if (a) { await x }', 'class A extends (await x) {}', 'class A { [await x]() {} }', 'x(await y);',
      '`${await x}`;', 'try { await x } catch {}', 'label: await x;', 'module.exports = await x;',
    ];
    expect(forms.filter((source) => !mayAwaitAtTopLevel(source))).toEqual([]);
  });

  it('mayAwaitAtTopLevel rules out modules that only await inside functions', () => {
    const forms = [
      'async function f() { await x; }', 'const g = async () => await x;', 'class C { async m() { for await (const v of x) {} } }',
      'function f() { return arguments.length; }', 'const s = "await x"; // await y', 'const r = /await x/;',
    ];
    expect(forms.filter((source) => mayAwaitAtTopLevel(source))).toEqual([]);
  });

  it('a parenthesised top-level await is still awaited', async () => {
    const { stdout, stderr } = await run("import { v } from './p.mjs';\nconsole.log(v);\n", {
      'p.mjs': 'export const v = await(Promise.resolve("paren"));\n',
    });
    expect(stderr).toBe('');
    expect(stdout).toBe('paren\n');
  });
});
