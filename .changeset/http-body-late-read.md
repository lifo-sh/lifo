---
'@lifo-sh/core': patch
---

node:http request bodies now survive a late reader: the body is held and delivered when a consumer actually starts the flow — a `data` listener, `resume()`, `pipe()`, `for await…of`, or `read()` — instead of being emitted in a microtask right after the `request` event, which lost it to any handler that awaited first (empty body, a hang, or an `on('readable')` that never fired). Paused-mode `read()`/`'readable'` semantics and `pipe()` replay behave as in Node. Fixes #181.

`req.complete` is true once the body has arrived, `setEncoding()` applies to a late read, and a body nobody read is discarded (firing `end`) when the response finishes, as in Node.
