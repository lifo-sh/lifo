import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';

export default defineConfig({
  plugins: [dts({ tsconfigPath: './tsconfig.build.json' })],
  build: {
    lib: {
      entry: {
        index: 'src/index.ts',
        'nix-shell': 'src/nix-shell.ts',
        linux: 'src/linux.ts',
        'bin/alpine': 'src/bin/alpine.ts',
        'bin/debian': 'src/bin/debian.ts',
        'bin/apk': 'src/bin/apk.ts',
        'bin/apt': 'src/bin/apt.ts',
        'bin/apt-get': 'src/bin/apt-get.ts',
      },
      formats: ['es'],
    },
    // unkernel is loaded at run time (the npm package in Node, the CDN in a browser), never bundled.
    rollupOptions: { external: ['@lifo-sh/core', 'unkernel', 'xz-decompress'] },
  },
  test: { globals: true, environment: 'node', testTimeout: 300_000, hookTimeout: 300_000 },
});
