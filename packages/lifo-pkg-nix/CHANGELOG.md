# lifo-pkg-nix

## 0.1.0

- `nix run`, `nix shell` (`-c`, or an interactive shell on a terminal), `nix path-info` and
  `nix-shell -p` (`--run`), with prebuilt aarch64-linux nixpkgs binaries from cache.nixos.org
  running in unkernel, a Linux kernel compiled to WebAssembly, against the box's files.
- Names resolve through the nixpkgs-multiverse index; narinfo signatures and NAR hashes are
  checked; downloads are cached (Node: ~/.cache/lifo-nix, browsers: the Cache API).
- The native path: the host's `nix` or `nix-portable` in Node on Linux.
