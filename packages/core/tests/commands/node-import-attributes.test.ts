import { describe, it, expect } from 'vitest';
import { VFS } from '../../src/kernel/vfs/index.js';
import type { CommandContext } from '../../src/commands/types.js';

// A package's ESM file importing its own package.json with an import attribute, the way
// nitro's dist/runtime/meta.mjs does (loaded by TanStack Start's vite.config.ts).
describe('node: import attributes', () => {
  it('runs a module that imports JSON with { type: "json" }', async () => {
    const vfs = new VFS();
    vfs.mkdir('/app/node_modules/nitro/dist/runtime', { recursive: true });
    vfs.writeFile('/app/node_modules/nitro/package.json', JSON.stringify({ name: 'nitro', version: '3.0.1', type: 'module' }));
    vfs.writeFile(
      '/app/node_modules/nitro/dist/runtime/meta.mjs',
      [
        'import { fileURLToPath } from "node:url";',
        'import packageJson from "../../package.json" with { type: "json" };',
        'const version = packageJson.version;',
        'const resolve = (path) => fileURLToPath(new URL(path, import.meta.url));',
        'const runtimeDir = /* @__PURE__ */ resolve("./");',
        'export { runtimeDir, version };',
      ].join('\n'),
    );
    vfs.writeFile(
      '/app/main.mjs',
      'import { version, runtimeDir } from "./node_modules/nitro/dist/runtime/meta.mjs";\n'
        + 'const mod = await import("./node_modules/nitro/package.json", { with: { type: "json" } });\n'
        + 'console.log(version, runtimeDir, mod.default.name);\n',
    );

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
    expect(err.text).toBe('');
    expect(code).toBe(0);
    expect(out.text.trim()).toBe('3.0.1 /app/node_modules/nitro/dist/runtime/ nitro');
  });
});
