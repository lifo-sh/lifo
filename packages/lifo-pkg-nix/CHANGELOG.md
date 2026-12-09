# lifo-pkg-nix

## 0.1.1

### Patch Changes

- d5a1af3: Browsers read the Alpine and Debian images from lifo.sh (`https://lifo.sh/linux/v<unkernel version>/`) instead of mirror.unkernel.dev, which refuses requests from origins other than unkernel's own (lifo.sh got 403 for `alpine.erofs`). `LIFO_LINUX_IMAGES` still names another copy.

## 0.1.0

First release on npm.

- `nix run`, `nix shell` (`-c`, or an interactive shell on a terminal), `nix path-info` and
  `nix-shell -p` (`--run`), with prebuilt aarch64-linux nixpkgs binaries from cache.nixos.org
  running in unkernel, a Linux kernel compiled to WebAssembly, against the box's files.
- Names resolve through the nixpkgs-multiverse index; narinfo signatures and NAR hashes are
  checked; downloads are cached (Node: ~/.cache/lifo-nix, browsers: the Cache API).
- The native path: the host's `nix` or `nix-portable` in Node on Linux.
- Alpine 3.24 and Debian 13: `alpine`, `debian`, `apk`, `apt`, `apt-get`, with unkernel's
  distro images attached to the running guest (the same one as Nix) and a writable layer kept
  per machine (Node: `~/.cache/lifo-linux`) or per site (browsers: IndexedDB). Programs see the
  box's `/home`, `/tmp` and other top-level folders and start in its working directory.
- `linuxFallback`, for core's command fallback: with `LIFO_LINUX=alpine|debian`, commands Lifo
  doesn't have run from that distro, installed on first use.
- On a Debian host (Lifo Cloud's containers), `debian`, `apt` and `apt-get` run natively.
