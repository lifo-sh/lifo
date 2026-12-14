---
'@lifo-sh/core': patch
---

Top-level await in imported ESM modules now works: a module that awaits at its top level — or transitively imports one that does — evaluates asynchronously, and `import()` resolves with its exports once its awaits settle. `require()` of such a module now fails loudly with `ERR_REQUIRE_ASYNC_MODULE` (as Node does for async modules) instead of the old `SyntaxError`, and the `[ESM-FAIL]` diagnostic prints whole lines so the culprit is no longer cut off at 200 characters.

Earlier synchronous imports still evaluate first, `import()` waits for a module that is still evaluating and rejects again for one that failed, and `require()` of an unfinished one throws.
