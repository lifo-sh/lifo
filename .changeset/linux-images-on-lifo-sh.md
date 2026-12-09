---
"lifo-pkg-nix": patch
---

Browsers read the Alpine and Debian images from lifo.sh (`https://lifo.sh/linux/v<unkernel version>/`) instead of mirror.unkernel.dev, which refuses requests from origins other than unkernel's own (lifo.sh got 403 for `alpine.erofs`). `LIFO_LINUX_IMAGES` still names another copy.
