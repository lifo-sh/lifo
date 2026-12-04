import { defineConfig } from 'vitest/config';

// Unit tests for the parts that don't need a page: the desktop API over a fake window manager,
// and the `desktop` command's parsing and output. The rest is checked in a real browser.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
