import { describe, it, expect, beforeEach } from 'vitest';
import { VFS } from '../../src/kernel/vfs/index.js';
import type { CommandContext, CommandOutputStream } from '../../src/commands/types.js';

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

describe('module resolution follows symlinks (issue #184)', () => {
  let vfs: VFS;

  beforeEach(async () => {
    vfs = new VFS();
    vfs.mkdir('/app', { recursive: true });
    vfs.mkdir('/app/node_modules/pkg', { recursive: true });
    vfs.mkdir('/app/node_modules/sibling', { recursive: true });
    // The verbatim scenario from the issue:
    //   node_modules/pkg/index.js requires ../sibling/x.js
    //   .next/node_modules/pkg-abc123 -> ../../node_modules/pkg
    vfs.writeFile('/app/node_modules/pkg/index.js', 'module.exports = require("../sibling/x.js")');
    vfs.writeFile('/app/node_modules/sibling/x.js', 'module.exports = "found"');
    vfs.mkdir('/app/.next/node_modules', { recursive: true });
    vfs.symlink('../../node_modules/pkg', '/app/.next/node_modules/pkg-abc123');
  });

  it('resolves a symlinked package and its internal relative requires from the real path', async () => {
    const { default: node } = await import('../../src/commands/system/node.js');
    vfs.writeFile('/app/main.js', 'console.log(require("./.next/node_modules/pkg-abc123"));');
    const ctx = createContext(vfs, ['/app/main.js']);
    const code = await node(ctx);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('found\n');
    expect(ctx.stderr.text).toBe('');
  });

  it('loads the module once: link path and real path share one instance', async () => {
    const { default: node } = await import('../../src/commands/system/node.js');
    vfs.writeFile('/app/node_modules/sibling/counter.js', 'let n = 0;\nmodule.exports = { next: () => ++n };');
    vfs.writeFile('/app/node_modules/pkg/index.js', 'module.exports = require("../sibling/counter");');
    vfs.writeFile('/app/main.js', [
      'const byLink = require("./.next/node_modules/pkg-abc123");',
      'const byReal = require("./node_modules/pkg");',
      'console.log(byLink === byReal, byLink.next(), byReal.next());',
    ].join('\n'));
    const ctx = createContext(vfs, ['/app/main.js']);
    const code = await node(ctx);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('true 1 2\n');
  });

  it('resolves package.json main inside a symlinked package directory', async () => {
    const { default: node } = await import('../../src/commands/system/node.js');
    vfs.mkdir('/app/node_modules/withmain/lib', { recursive: true });
    vfs.writeFile('/app/node_modules/withmain/package.json', JSON.stringify({ main: 'lib/entry.js' }));
    vfs.writeFile('/app/node_modules/withmain/lib/entry.js', 'module.exports = require("./util").v');
    vfs.writeFile('/app/node_modules/withmain/lib/util.js', 'module.exports = { v: "via-main" }');
    vfs.symlink('../../node_modules/withmain', '/app/.next/node_modules/withmain-link');
    vfs.writeFile('/app/main.js', 'console.log(require("./.next/node_modules/withmain-link"));');
    const ctx = createContext(vfs, ['/app/main.js']);
    const code = await node(ctx);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('via-main\n');
  });

  it('require.resolve reports the realpath, like node', async () => {
    const { default: node } = await import('../../src/commands/system/node.js');
    vfs.writeFile('/app/main.js', 'console.log(require.resolve("./.next/node_modules/pkg-abc123"));');
    const ctx = createContext(vfs, ['/app/main.js']);
    const code = await node(ctx);
    expect(code).toBe(0);
    expect(ctx.stdout.text.trim()).toBe('/app/node_modules/pkg/index.js');
  });

  it('plain requires without symlinks are unaffected', async () => {
    const { default: node } = await import('../../src/commands/system/node.js');
    vfs.writeFile('/app/lib.js', 'module.exports = { hi: "hi" }');
    vfs.writeFile('/app/main.js', 'console.log(require("./lib").hi)');
    const ctx = createContext(vfs, ['/app/main.js']);
    const code = await node(ctx);
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('hi\n');
  });
});
