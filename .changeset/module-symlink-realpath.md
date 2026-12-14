---
'@lifo-sh/core': patch
---

Module resolution now follows symlinks to their real path, like Node's default behavior. A package symlinked into another directory (Next.js standalone output links packages under `.next/node_modules`) resolves its own relative requires from the real location, and requiring the same file via a link and via the real path now shares one module instance. `require.resolve()` reports realpaths.

This covers packages required by bare name that only have an `index.js`, and a symlinked entry script.
