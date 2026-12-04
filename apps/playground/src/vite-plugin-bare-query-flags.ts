import type { Plugin } from 'vite';

/**
 * Behind the lifo.sh website's dev proxy (website/scripts/dev.mjs), Vite's query flags arrive with
 * an `=`: Next.js forwards `?raw` as `?raw=`, and Vite matches only the bare flag, so core's
 * `wasm-util.min.js?raw` came back as plain JS ("does not provide an export named 'default'").
 * Put the bare form back before Vite looks at the URL. Dev only.
 */
export function bareQueryFlagsPlugin(): Plugin {
  const FLAG = /([?&])(raw|url|inline|worker|sharedworker|worker_file|import|direct|init)=(?=&|$)/g;
  return {
    name: 'lifo-bare-query-flags',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url && req.url.includes('=')) req.url = req.url.replace(FLAG, '$1$2');
        next();
      });
    },
  };
}
