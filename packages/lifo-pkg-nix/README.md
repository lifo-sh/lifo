# lifo-pkg-nix

Real Linux packages in a [Lifo](https://lifo.sh) box, in a Linux guest on WebAssembly
([unkernel](https://github.com/pithings/unkernel)) or natively where the host has them:

- **Alpine 3.24 with `apk`** and **Debian 13 with `apt`**: `alpine`, `debian`, `apk`, `apt`,
  `apt-get`, the distro images unkernel boots, with what you install kept between runs.
- **Nix**: `nix run`, `nix shell` and `nix-shell -p` with prebuilt nixpkgs binaries from
  cache.nixos.org.

Opt-in: nothing loads or downloads until someone types one of these commands. (The package will
be renamed; it started as Nix only.)

```sh
apk add jq && alpine jq .name package.json
alpine -c 'apk add ffmpeg && ffmpeg -i in.wav out.mp3'
alpine                                          # an interactive shell, on a terminal
apt install sqlite3 && debian sqlite3 app.db < schema.sql
debian -c 'cat /etc/debian_version'
LIFO_LINUX=alpine figlet hi                     # commands Lifo lacks, from Alpine
alpine --info                                   # where the image and the layer are
alpine --reset                                  # throw away what was installed

nix run nixpkgs#hello
nix run nixpkgs#ripgrep -- -n TODO .
nix shell nixpkgs#jq -c jq .name package.json
nix shell nixpkgs#python3 nixpkgs#git          # an interactive shell, on a terminal
nix-shell -p jq --run 'jq -r .version package.json'
nix path-info nixpkgs#hello
```

Register them when embedding (the playground does this lazily):

```ts
import nix, { nixShell, linuxCommands, linuxFallback } from 'lifo-pkg-nix';
box.commands.register('nix', nix);
box.commands.register('nix-shell', nixShell);
for (const [name, command] of Object.entries(linuxCommands)) box.commands.register(name, command);
box.commands.fallback(linuxFallback); // LIFO_LINUX=alpine|debian: commands Lifo lacks
```

`lifo install nix` registers all seven commands (package.json's `lifo.commands`).

## Alpine and Debian

| Command | Does |
| --- | --- |
| `alpine`, `debian` | An interactive shell in the distro on a terminal (a pty), else a script from stdin |
| `alpine -c '<line>' [arg0 args]` | The line with the distro's shell (`/bin/sh` on Alpine, `/bin/bash` on Debian) |
| `alpine <program> [args]` | One program |
| `apk ...` | apk in Alpine; `apk add` adds the community repository and retries when main lacks a package |
| `apt ...`, `apt-get ...` | In Debian; `-y` without a terminal; an install that can't find or fetch a package runs `apt-get update` and retries |
| `--info`, `--reset`, `--help` | Where things are; delete the writable layer; usage |

**How.** The guest boots once per thread with no disks (that's what Nix needs), and unkernel
attaches disks only at boot, so a distro joins the running guest through 9p: its read-only
image (`alpine.erofs`, `debian.erofs` from unkernel's release) is served as one file and mounted
as erofs, and its writable layer, an ext4 image made from the data disk template the kernel
carries, is served the same way and loop-mounted. An overlay of unkernel's kw layer and the
image under the layer is the distro's root, as unkernel's own init builds it. Each run mounts the
box's files over 9p and, in a mount namespace of its own, binds the box's top-level directories
that aren't the distro's (`/home`, `/tmp`, `/workspace`, ...) over that root, adds `/dev`,
`/proc`, `/sys` and a fresh `/run`, and starts the program in the box's working directory, as
root, with `HOME` the box's. After each run the guest syncs, so the layer is saved when the
command returns.

**One guest.** Nix programs and distro programs run in the same guest at the same time: each run
is a namespace with its own root (the box for Nix, the distro for these), so nothing is booted
twice and the 12 MB kernel loads once.

**Persistence.** A layer belongs to the machine or the site, not to one box: what `apk add`
installs is there for every box. Box files are never in it.

- Node: `~/.cache/lifo-linux/<distro>/layer.img` (`$LIFO_LINUX_CACHE`), 4 GiB sparse, with a lock
  file (`layer.img.lock`, "pid:thread"); images in `~/.cache/lifo-linux/images`, downloaded once
  by unkernel's `fetchDistro` and checked against the release's SHA-256.
- Browsers: IndexedDB through unkernel's `openDataDisk` (`kwdisk:lifo-linux-<distro>-v1`), held
  with a Web Lock; images read lazily over HTTP from lifo.sh (`https://lifo.sh/linux/v<unkernel version>/`), which
  serves unkernel's GitHub release with CORS and Range (GitHub's own release URLs have no CORS).
- A second process or tab gets a layer in memory for its session, with a note. `--reset` deletes
  the layer (it fails while a program runs in the distro, or while another process owns it).

**Commands Lifo doesn't have.** `linuxFallback` is a resolver for core's command fallback
(`box.commands.fallback`, `CommandRegistry.addFallback`). With `LIFO_LINUX=alpine` (or `debian`)
in the environment, a name Lifo has no command for runs from that distro; when the distro has no
such program, the image's own command-not-found helper (`/etc/kw-apk-install`,
`kw-apt-install`) installs the package that provides it first, as unkernel's shells do.

**Native.** In Node on Linux, when `/etc/os-release` says `ID=debian` and `apt-get` is there (Lifo
Cloud's container boxes, from `node:24-bookworm-slim`), `debian`, `apt` and `apt-get` run the
host's own programs as child processes, in the working directory that `setNativeHost({ hostPath })`
names, else in a copy of it that is copied back. `LIFO_LINUX_BACKEND=guest` turns this off,
`native` requires it. There is no terminal on this path, so `debian` without arguments reads a
script from stdin. `tests/native-distro.mjs` checks it in a container.

## Nix: how it works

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
| `LIFO_LINUX` | `alpine` or `debian`: commands Lifo doesn't have run from that distro (with `linuxFallback`) |
| `LIFO_LINUX_AUTO_INSTALL=0` | the fallback doesn't install a missing command's package |
| `LIFO_LINUX_PERSIST=0` | the distros' changes stay in memory |
| `LIFO_LINUX_CACHE` | the images' and layers' directory (Node) |
| `LIFO_LINUX_IMAGES` | another copy of unkernel's release directory (with `distros.json` for Node) |
| `LIFO_LINUX_DISK_GIB` | the layer's size (default 4; growing it writes about 16 MiB per extra GiB once) |
| `LIFO_LINUX_BACKEND` | `auto` (default), `guest`, or `native` |
| `LIFO_LINUX_TIMING=1`, `LIFO_LINUX_VERBOSE=1` | print where the time went; report downloads without a terminal |

The guest's network settings (`LIFO_NIX_NET`, `LIFO_NIX_WISP`) apply to the distros too: the
guest is shared, and whichever command boots it first decides.

## Limits

- Prebuilt packages only: no evaluation, so no `nix build`, `nix develop`, flakes other than
  nixpkgs, or `shell.nix`. A package Hydra didn't build for aarch64-linux can't run.
- aarch64 only (unkernel emulates an aarch64 CPU); x86_64-only packages don't run.
- Programs run as root in the guest and see every box file as root's.
- `nix shell -c` runs only the selected packages' programs and busybox's commands, not Lifo's.
- Lifo's streams are text, so binary data on stdout is decoded as UTF-8; write binary output to
  a file instead.
- CPU-heavy work is several times slower than native (an emulated CPU with a JIT).
- Alpine and Debian: programs run as root; a server a distro program starts can't be reached from
  the box yet; the box's `/tmp` can't hold Unix sockets; the browser reads the images from
  lifo.sh unless `LIFO_LINUX_IMAGES` says otherwise.

## Licenses

This package is MIT. It depends on `unkernel` (`MIT AND GPL-2.0-only`: the SDK is MIT, the kernel
it ships is GPL-2.0) and loads it at run time; the packages it runs come from nixpkgs under their
own licenses, and so do the Alpine and Debian images it reads from unkernel's release.
