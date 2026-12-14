---
'@lifo-sh/core': patch
---

Fix ESM interop in the `node` command so `export default` no longer clobbers named exports or the `default` binding: modules with both forms now keep every export, and `export { default } from`, `import { default as x } from`, `import * as ns`, and `export { default as y } from` all resolve default-only (CJS-shaped) modules the same way Node does. Plain CJS `require()` of a default-only module still returns the default itself.

Minified `export{…}` and `export*from` also count as named exports, and a primitive default (`export default 42`, `null`) is reachable through `import * as` and `import()`.
