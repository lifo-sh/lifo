# lifo-pkg-nix

Real Nix packages in a [Lifo](https://lifo.sh) box: `nix run`, `nix shell` and `nix-shell -p`
with prebuilt nixpkgs binaries from cache.nixos.org. Opt-in: nothing loads or downloads until
someone types `nix`.

```sh
nix run nixpkgs#hello
nix run nixpkgs#ripgrep -- -n TODO .
nix shell nixpkgs#jq -c jq .name package.json
nix shell nixpkgs#python3 nixpkgs#git          # an interactive shell, on a terminal
nix-shell -p jq --run 'jq -r .version package.json'
nix path-info nixpkgs#hello
```

Register it when embedding (the playground does this lazily):

```ts
import nix, { nixShell } from 'lifo-pkg-nix';
box.commands.register('nix', nix);
box.commands.register('nix-shell', nixShell);
```

## How it works

There is no Nix evaluator in the box and no kernel to run Linux binaries, so the package brings
both halves itself:

- **Names to store paths.** `nixpkgs#<attr>` resolves through the
  [nixpkgs-multiverse](https://nixmultiverse.com) index (the one trynix.dev uses): static JSON that
  maps every attribute and version to the store path Hydra built, per system. The newest
  aarch64-linux build is taken, and a package's `bin` output when it has one.
  `nixpkgs#jq@1.7.1` picks a version (not Nix syntax); `/nix/store/...` paths work too.
- **Store paths to files.** The closure is walked from narinfos on cache.nixos.org, each one's
  signature checked against `cache.nixos.org-1`'s key. NARs (zstd, or xz for older paths) are
  checked against the signed NarSize and NarHash and served to the guest straight from memory.
- **Running them.** A Linux kernel compiled to WebAssembly,
  [unkernel](https://github.com/pithings/unkernel), runs the aarch64 programs. One guest per
  thread boots on first use (about 0.1 s) with the store at `/nix`. Each run mounts the box's
  files over 9p and starts the program in a mount namespace whose root is the box, so the working
  directory, absolute paths, HOME and /tmp are the box's. The guest adds `/bin/sh` and
  `/usr/bin/env` (busybox) and, with a network, nixpkgs' CA bundle.

Downloads are kept: in Node under `~/.cache/lifo-nix` (NARs decompressed, about 5 to 6 times the
download), in browsers in the Cache API (compressed).

**Native path.** In Node on Linux, when `nix` or `nix-portable` is on the host's PATH, `nix` and
`nix-shell` run the host's Nix with the same arguments instead, on the host's own system (an
x86_64 host runs x86_64 packages). An embedder whose box files live in a host directory says
where with `setNativeHost({ hostPath })`; otherwise the working directory (without
`node_modules`) is copied to a temporary directory and back, so paths outside it are the host's.
On a host with no nixpkgs channel, `<nixpkgs>` (which `nix-shell -p` needs) falls back to the
flake registry's nixpkgs. Programs get pipes, not a terminal: typed lines reach them as entered.

## Where it runs

- **Node 24+.** Node 24 ships JSPI (which the kernel needs) behind a flag; the package turns it on
  at run time. The kernel runs in a worker thread. The guest's network uses host sockets.
- **Browsers with JSPI** (Chrome and Edge 137+, Firefox 153+, Safari 27+). The SDK and kernel
  (about 12 MB) load from jsDelivr on first use. The guest has no network unless
  `LIFO_NIX_WISP=wss://...` names a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) relay.

## Settings (environment variables)

| Variable | Does |
| --- | --- |
| `LIFO_NIX_BACKEND` | `auto` (default), `guest`, or `native` |
| `LIFO_NIX_FETCH` | `all` (default: the whole closure before the program starts) or `lazy` (a path downloads when the guest first opens it) |
| `LIFO_NIX_TIMING=1` | print where the time went |
| `LIFO_NIX_NET=0` | no network in the guest |
| `LIFO_NIX_WISP` | a Wisp relay for the guest's network in a browser |
| `LIFO_NIX_CACHE` | the cache directory (Node) |
| `LIFO_NIX_SUBSTITUTER`, `LIFO_NIX_TRUSTED_KEYS` | another binary cache and its keys |
| `LIFO_NIX_INDEX_URL` | another copy of the multiverse index |

## Limits

- Prebuilt packages only: no evaluation, so no `nix build`, `nix develop`, flakes other than
  nixpkgs, or `shell.nix`. A package Hydra didn't build for aarch64-linux can't run.
- aarch64 only (unkernel emulates an aarch64 CPU); x86_64-only packages don't run.
- Programs run as root in the guest and see every box file as root's.
- `nix shell -c` runs only the selected packages' programs and busybox's commands, not Lifo's.
- Lifo's streams are text, so binary data on stdout is decoded as UTF-8; write binary output to
  a file instead.
- CPU-heavy work is several times slower than native (an emulated CPU with a JIT).

## Licenses

This package is MIT. It depends on `unkernel` (`MIT AND GPL-2.0-only`: the SDK is MIT, the kernel
it ships is GPL-2.0) and loads it at run time; the packages it runs come from nixpkgs under their
own licenses.
