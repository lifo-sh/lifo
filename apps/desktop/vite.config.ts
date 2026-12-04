import { defineConfig } from 'vite';
import path from 'path';
// Shared with the playground (its "Browser agent" example): serves Firefox-in-WebAssembly at
// /firefox/ (from LIFO_FIREFOX_DIR or ../website/public/firefox), a local WISP relay at
// /wisp-local/ with /api/wisp-token, and Document-Isolation-Policy on the page so Chrome
// isolates it (Firefox needs SharedArrayBuffer). Dev server only; lifo.sh serves these itself.
import { firefoxPlugin } from '../playground/src/vite-plugin-firefox';
import { bareQueryFlagsPlugin } from '../playground/src/vite-plugin-bare-query-flags';

// LIFO_EMBED=1: served by the lifo.sh website's dev server under /desktop/ (see
// apps/playground/vite.config.ts), on port 5274.
const embedded = process.env.LIFO_EMBED === '1';

export default defineConfig(({ command }) => ({
	base: command === 'build' || embedded ? '/desktop/' : '/',
	plugins: [bareQueryFlagsPlugin(), firefoxPlugin()],
	server: {
		port: embedded ? 5274 : 3001,
		...(embedded && { strictPort: true, hmr: { host: 'localhost', clientPort: 5274 } }),
	},
	resolve: {
		alias: {
			'@lifo-sh/core': path.resolve(__dirname, '../../packages/core/src/index.ts'),
		},
	},
}));
