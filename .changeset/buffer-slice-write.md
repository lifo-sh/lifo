---
'@lifo-sh/core': patch
---

Add the legacy, undocumented `Buffer` methods `latin1Slice`, `utf8Slice`, `asciiSlice`, `hexSlice`, `base64Slice`, `ucs2Slice`, `latin1Write`, and `utf8Write`, as thin delegations to the shim's existing `toString`/`write`. Busboy 1.x and similar multipart parsers call them, so multipart form parsing in the Sandbox previously threw `chunk.latin1Slice is not a function`.
