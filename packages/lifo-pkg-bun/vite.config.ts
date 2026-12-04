import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';

// Each command is one self-contained file: `lifo install` loads a command's entry on its own
// (core's lifo-runtime), so an entry can't import a chunk next to it. `vite build` makes
// dist/index.js (bun) and the types; `vite build --mode bunx` adds dist/bunx.js.
export default defineConfig(({ mode }) => {
  const bunx = mode === 'bunx';
  return {
    plugins: bunx ? [] : [dts({ tsconfigPath: './tsconfig.build.json' })],
    build: {
      lib: { entry: bunx ? 'src/bunx.ts' : 'src/index.ts', formats: ['es'], fileName: bunx ? 'bunx' : 'index' },
      emptyOutDir: !bunx,
      rollupOptions: { external: ['@lifo-sh/core'] },
    },
    test: { globals: true, environment: 'node', testTimeout: 30_000 },
  };
});
