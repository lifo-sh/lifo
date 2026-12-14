---
'@lifo-sh/core': patch
---

Fix `export function*` (and `export async function*`) throwing "Unexpected token 'export'" when a module was loaded through the ESM-to-CJS transform: the declaration regex now matches generator functions, so they are exported like plain functions.
