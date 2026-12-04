---
'@lifo-sh/core': patch
---

`importSnapshot()` (and anything else that gunzips) with a corrupt archive rejects once, without also leaving an unhandled promise rejection behind.
