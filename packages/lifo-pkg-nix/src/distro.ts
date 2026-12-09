/**
 * Alpine and Debian in the Linux guest: the distro images unkernel boots (its release's
 * alpine.erofs and debian.erofs, with apk and apt), attached to the guest the first time a
 * command needs one, next to Nix.
 *
 * The guest boots once per thread with no distro (guest.ts), and unkernel attaches disks only at
 * boot, so a distro comes in through 9p instead (diskfs.ts), the way its own init builds a root,
 * minus the boot:
 *
 *   /lifo/disk/<name>-image/image   the read-only image, mounted as erofs at /lifo/distro/<name>/image
 *   /lifo/disk/<name>-layer/layer   an ext4 image (the writable layer), loop-mounted at .../layer
 *   /lifo/distro/<name>/root        overlay: unkernel's kw layer and the image under layer/upper
 *
 * The writable layer is unkernel's data disk template, kept per distro and shared by every box
 * on the machine (Node: a sparse file under ~/.cache/lifo-linux/<name>) or origin (browsers:
 * IndexedDB, through unkernel's openDataDisk). It holds only the distro's own files (/usr,
 * /etc, /var, /root, ...): the box's files are bound in for each run, never copied. One process
 * (or tab) owns a layer at a time; another one gets a layer in memory for its session.
 *
 * Each run (runInDistro) mounts the box's files over 9p, then, in a mount namespace of its own,
 * binds the box's top-level directories that aren't the distro's (/home, /tmp and any others the
 * box has, such as /workspace) over the distro root, adds /dev, /proc, /sys and a fresh /run, and
 * starts the program with that root and the box's working directory. Nix runs in the same guest at
 * the same time, each run in its own namespace, with the box itself as its root.
 */

import type { BlockDevice, Mount } from 'unkernel';
import type { CommandContext } from '@lifo-sh/core';
import { BoxFs } from './boxfs.js';
import { DiskFs } from './diskfs.js';
import { Guest, GUEST_DNS, loadSdk, UNKERNEL_VERSION, type GuestIo } from './guest.js';
import { isNode, nodeImport } from './platform.js';

export type DistroName = 'alpine' | 'debian';

export interface DistroSpec {
  name: DistroName;
  title: string;
  /** The shell for `-c` and the interactive shell. */
  shell: string;
  /** The image's own command-not-found installer (its shells call it the same way). */
  installer: string;
  /** Color of the prompt's name (an SGR code). */
  color: string;
}

export const DISTROS: Record<DistroName, DistroSpec> = {
  alpine: { name: 'alpine', title: 'Alpine Linux', shell: '/bin/sh', installer: '/etc/kw-apk-install', color: '1;34' },
  debian: { name: 'debian', title: 'Debian', shell: '/bin/bash', installer: '/usr/local/sbin/kw-apt-install', color: '1;31' },
};

export function isDistro(name: string | undefined): name is DistroName {
  return name === 'alpine' || name === 'debian';
}

/** Top-level directories that are the distro's own; any other directory the box has is bound in. */
const DISTRO_OWNED = new Set(['bin', 'boot', 'dev', 'etc', 'lib', 'lib32', 'lib64', 'libx32', 'nix', 'opt', 'proc', 'root', 'run', 'sbin', 'sys', 'usr', 'var', 'kw', 'lifo']);

/**
 * Where browsers read the images: lifo.sh's copy of unkernel's release directory (CORS for every
 * origin, Range, immutable; lifo-sh/website scripts/fetch-linux-images.sh). GitHub's release URLs
 * have no CORS, and mirror.unkernel.dev serves only unkernel's own origins. LIFO_LINUX_IMAGES
 * names another copy.
 */
export const DEFAULT_IMAGE_BASE = `https://lifo.sh/linux/v${UNKERNEL_VERSION}/`;

/**
 * The layer's size: unkernel's template is 4 GiB (ext4, sparse). Growing it costs a one-time
 * write of the new block groups' inode tables (about 64 MiB for 8 GiB), so it stays at the
 * template's size unless LIFO_LINUX_DISK_GIB asks for more.
 */
const DEFAULT_LAYER_GIB = 4;
const MiB = 1024 * 1024;
const fmtMiB = (n: number) => `${(n / MiB).toFixed(1)} MiB`;

type Sdk = Guest['sdk'];
/** The SDK's Node entry (fetchDistro, FileDisk, createImageFromKwsparse), which is what Node loads. */
type NodeSdk = typeof import('unkernel/node');
type Env = Record<string, string>;
type Say = (msg: string) => void;

// ─── Node: the cache directory, images, layers and their locks ───

type NodeFs = typeof import('node:fs/promises');

async function nodeEnv(env: Env): Promise<Record<string, string | undefined>> {
  const proc = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process;
  return { ...proc.env, ...env };
}

/** $LIFO_LINUX_CACHE, else $XDG_CACHE_HOME/lifo-linux, else ~/.cache/lifo-linux. */
export async function cacheDir(env: Env): Promise<string> {
  const e = await nodeEnv(env);
  if (e.LIFO_LINUX_CACHE) return e.LIFO_LINUX_CACHE;
  const os = await nodeImport<typeof import('node:os')>('node:os');
  return `${e.XDG_CACHE_HOME ?? `${os.homedir()}/.cache`}/lifo-linux`;
}

/**
 * The image file, downloaded once by unkernel's fetchDistro (from the GitHub release of the SDK's
 * version, checked against its size and SHA-256). A stamp file lets later processes skip
 * fetchDistro's own check (a request for distros.json and a hash of the whole image).
 */
async function nodeImage(spec: DistroSpec, env: Env, sdk: NodeSdk, say: Say): Promise<string> {
  const fs = await nodeImport<NodeFs>('node:fs/promises');
  const dir = `${await cacheDir(env)}/images`;
  const releaseUrl = env.LIFO_LINUX_IMAGES || '';
  const stampFile = `${dir}/${spec.name}.json`;
  try {
    const s = JSON.parse(await fs.readFile(stampFile, 'utf8')) as { version: string; releaseUrl: string; path: string; size: number; mtimeMs: number };
    const st = await fs.stat(s.path);
    if (s.version === UNKERNEL_VERSION && s.releaseUrl === releaseUrl && st.size === s.size && st.mtimeMs === s.mtimeMs) return s.path;
  } catch {
    // No stamp yet, or the file changed: let fetchDistro check it.
  }
  const t0 = Date.now();
  let told = false;
  const path = await sdk.fetchDistro(spec.name, {
    cacheDir: dir,
    releaseUrl: releaseUrl || undefined,
    local: false,
    onProgress: (p) => {
      if (p.stage === 'download' && !told) {
        told = true;
        say(`downloading the ${spec.title} image${p.total ? ` (${fmtMiB(p.total)})` : ''} from ${p.url ?? 'the unkernel release'}`);
      }
    },
  });
  const st = await fs.stat(path);
  if (told) say(`${spec.name}.erofs: ${fmtMiB(st.size)} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await fs.writeFile(stampFile, JSON.stringify({ version: UNKERNEL_VERSION, releaseUrl, path, size: st.size, mtimeMs: st.mtimeMs }));
  return path;
}

function alive(pid: number): boolean {
  try {
    (globalThis as unknown as { process: { kill(pid: number, sig: number): void } }).process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === 'EPERM';
  }
}

/**
 * Take `<file>` as this thread's lock (it holds "pid:thread"). A lock whose process is gone is
 * taken over. Resolves with the release function, or with who holds it.
 */
async function lockFile(file: string): Promise<{ release: () => Promise<void> } | { holder: string }> {
  const fs = await nodeImport<NodeFs>('node:fs/promises');
  const syncFs = await nodeImport<typeof import('node:fs')>('node:fs');
  const proc = (globalThis as unknown as { process: { pid: number; once(ev: 'exit', fn: () => void): void; removeListener(ev: 'exit', fn: () => void): void } }).process;
  // Two threads of one process (vitest's thread pool, say) each boot a guest of their own.
  const wt = await nodeImport<typeof import('node:worker_threads')>('node:worker_threads');
  const me = `${proc.pid}:${wt.threadId}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await fs.writeFile(file, me, { flag: 'wx' });
      const onExit = () => {
        try {
          if (syncFs.readFileSync(file, 'utf8') === me) syncFs.unlinkSync(file);
        } catch {
          // Already gone.
        }
      };
      proc.once('exit', onExit);
      return {
        release: async () => {
          proc.removeListener('exit', onExit);
          onExit();
        },
      };
    } catch (e) {
      if ((e as { code?: string }).code !== 'EEXIST') throw e;
      const holder = (await fs.readFile(file, 'utf8').catch(() => '')).trim();
      const pid = Number(holder.split(':')[0]);
      if (pid && alive(pid) && holder !== me) return { holder };
      await fs.rm(file, { force: true });
    }
  }
  return { holder: 'unknown' };
}

/** The data disk template carried by the kernel (custom section "unkernel.datadisk", a gzipped kwsparse ext4 image labelled kwdata). */
async function layerTemplate(sdk: { bundledKernelUrl: URL }): Promise<Uint8Array> {
  const url = sdk.bundledKernelUrl;
  let bytes: Uint8Array;
  if (isNode()) {
    const fs = await nodeImport<NodeFs>('node:fs/promises');
    const { fileURLToPath } = await nodeImport<typeof import('node:url')>('node:url');
    bytes = new Uint8Array(await fs.readFile(fileURLToPath(url)));
  } else {
    bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  }
  const section = customSection(bytes, 'unkernel.datadisk');
  if (!section) throw new Error(`the unkernel kernel at ${url} carries no data disk template`);
  return section.slice();
}

/** A custom section of a WebAssembly binary, read from its section headers (nothing is compiled). */
export function customSection(bytes: Uint8Array, want: string): Uint8Array | null {
  let p = 8;
  const leb = () => {
    let r = 0;
    let shift = 0;
    let b: number;
    do {
      b = bytes[p++];
      r += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    return r;
  };
  const decoder = new TextDecoder();
  while (p < bytes.length) {
    const id = bytes[p++];
    const size = leb();
    const end = p + size;
    if (id === 0) {
      const n = leb();
      const name = decoder.decode(bytes.subarray(p, p + n));
      if (name === want) return bytes.subarray(p + n, end);
    }
    p = end;
  }
  return null;
}

function layerBytes(env: Env): number {
  const gib = Number(env.LIFO_LINUX_DISK_GIB) || DEFAULT_LAYER_GIB;
  return Math.floor((gib * 1024 * MiB) / 4096) * 4096;
}

interface Layer {
  dev: BlockDevice | null;
  /** Where it is kept, for messages. */
  where: string;
  /** Why this session's changes aren't kept, when they aren't. */
  notice?: string;
  release(): Promise<void>;
}

const none = async () => {};

async function nodeLayer(spec: DistroSpec, env: Env, sdk: NodeSdk): Promise<Layer> {
  const fs = await nodeImport<NodeFs>('node:fs/promises');
  const dir = `${await cacheDir(env)}/${spec.name}`;
  const path = `${dir}/layer.img`;
  await fs.mkdir(dir, { recursive: true });
  const lock = await lockFile(`${path}.lock`);
  if ('holder' in lock) {
    return { dev: null, where: 'memory', notice: `${path} is in use by process ${lock.holder.split(':')[0]}, so this session's changes stay in memory`, release: none };
  }
  try {
    const size = layerBytes(env);
    const st = await fs.stat(path).catch(() => null);
    if (!st) {
      const tmp = `${path}.${Math.random().toString(36).slice(2)}.new`;
      await sdk.createImageFromKwsparse(tmp, await layerTemplate(sdk));
      await fs.truncate(tmp, Math.max(size, (await fs.stat(tmp)).size));
      await fs.rename(tmp, path);
    } else if (st.size < size) {
      // A larger LIFO_LINUX_DISK_GIB: the file grows, and the file system with it at attach.
      await fs.truncate(path, size);
    }
    const dev = new sdk.FileDisk(path);
    return {
      dev,
      where: path,
      release: async () => {
        try {
          dev.close();
        } finally {
          await lock.release();
        }
      },
    };
  } catch (e) {
    await lock.release();
    throw e;
  }
}

// ─── Browsers: the image over HTTP, the layer in IndexedDB ───

/** Hold a Web Lock named `name` for as long as this page wants it: the release function, or null when another tab has it. */
async function webLock(name: string): Promise<(() => void) | null> {
  const locks = (globalThis as { navigator?: { locks?: { request(n: string, o: object, cb: (l: unknown) => Promise<void>): Promise<void> } } }).navigator?.locks;
  if (!locks) return () => {};
  return new Promise((resolve) => {
    void locks.request(name, { ifAvailable: true }, async (lock) => {
      if (!lock) return resolve(null);
      await new Promise<void>((done) => resolve(done));
    });
  });
}

function storeName(spec: DistroSpec): string {
  return `lifo-linux-${spec.name}`;
}

async function browserLayer(spec: DistroSpec, env: Env, sdk: Sdk, say: Say): Promise<Layer> {
  const name = storeName(spec);
  const unlock = await webLock(name);
  if (!unlock) return { dev: null, where: 'memory', notice: `another tab is using this site's ${spec.name} layer, so this session's changes stay in memory`, release: none };
  try {
    const dev = await sdk.openDataDisk({ name, template: await layerTemplate(sdk), size: layerBytes(env), log: (m) => env.LIFO_NIX_DEBUG && console.error(m), onError: (e) => say(`saving the ${spec.name} layer failed: ${(e as Error)?.message ?? e}`) });
    return {
      dev,
      where: `IndexedDB (kwdisk:${name}-v1)`,
      notice: dev.notice,
      release: async () => {
        try {
          await dev.flush?.();
          await dev.store?.close?.();
        } finally {
          unlock();
        }
      },
    };
  } catch (e) {
    unlock();
    // No IndexedDB (a private window, an insecure origin): the session still runs.
    return { dev: null, where: 'memory', notice: `the ${spec.name} layer can't be kept in this browser (${(e as Error).message}), so this session's changes stay in memory`, release: none };
  }
}

// ─── Attaching a distro to the guest ───

export interface Attached {
  guest: Guest;
  spec: DistroSpec;
  /** The distro root in the guest. */
  root: string;
  persistent: boolean;
  /** Where the image and the layer come from. */
  image: string;
  imageSize: number;
  layer: string;
  /** The image's id (/usr/lib/kw-image). */
  imageId: string;
  notice?: string;
  /** How long the attach took, by step. */
  marks: string[];
  /** What the guest read from the image and wrote to the layer so far. */
  io(): string;
  detach(): Promise<void>;
}

const ATTACH = `set -e
N=$1 P=$2 NET=$3 DNS=$4
D=/lifo/distro/$N
mkdir -p "$D/image" "$D/layer" "$D/root"
mount -t erofs -o ro "/lifo/disk/$N-image/image" "$D/image"
if [ "$P" = 1 ]; then
	mount -t ext4 -o loop,noatime,commit=1 "/lifo/disk/$N-layer/layer" "$D/layer"
	dev=$(awk -v m="$D/layer" '$2 == m { print $1 }' /proc/mounts)
	/usr/bin/kwbox growfs "$dev" "$D/layer" >/dev/null 2>&1 || :
	sysctl -q -w vm.dirty_expire_centisecs=100 vm.dirty_writeback_centisecs=100 || :
else
	mount -t tmpfs -o mode=755 tmpfs "$D/layer"
fi
mkdir -p "$D/layer/upper" "$D/layer/work"
img=$(cat "$D/image/usr/lib/kw-image" 2>/dev/null || echo unknown)
was=$(cat "$D/layer/image" 2>/dev/null || :)
if [ "$was" != "$img" ]; then
	[ -z "$was" ] || echo "$(date -Iseconds) $was -> $img" >> "$D/layer/history"
	echo "$img" > "$D/layer/image"
fi
mount -t overlay overlay -o "lowerdir=/kw/layer:$D/image,upperdir=$D/layer/upper,workdir=$D/layer/work,redirect_dir=off,index=off,xino=off,metacopy=off" "$D/root"
if [ "$NET" = 1 ]; then
	rm -f "$D/root/etc/resolv.conf"
	echo "nameserver $DNS" > "$D/root/etc/resolv.conf"
fi
echo "$img"
`;

const DETACH = `N=$1 D=/lifo/distro/$1
sync
dev=$(awk -v m="$D/layer" '$2 == m { print $1 }' /proc/mounts)
for m in root layer image; do
	if mountpoint -q "$D/$m" && ! umount "$D/$m" 2>/tmp/lifo-umount.err; then
		echo "$N is in use (a program is still running in it): $(cat /tmp/lifo-umount.err)" >&2
		exit 1
	fi
done
case $dev in /dev/loop*) losetup -d "$dev" 2>/dev/null || : ;; esac
exit 0
`;

/** The distros attached to this thread's guest. */
const attached = new Map<DistroName, { guest: Promise<Guest>; ready: Promise<Attached> }>();

export function isPersistent(env: Env): boolean {
  return env.LIFO_LINUX_PERSIST !== '0';
}

/**
 * Attach `spec` to the guest (once per guest; later calls get the same one). Its image and layer
 * open while the guest boots. `say` reports downloads.
 */
export function attach(guest: Promise<Guest>, spec: DistroSpec, env: Env, say: Say): Promise<Attached> {
  const have = attached.get(spec.name);
  if (have?.guest === guest) return have.ready;
  const ready = doAttach(guest, spec, env, say);
  attached.set(spec.name, { guest, ready });
  ready.catch(() => {
    if (attached.get(spec.name)?.ready === ready) attached.delete(spec.name);
  });
  return ready;
}

/** The image (Node: a file; browsers: a URL read lazily) and the layer, before or while the guest boots. */
export async function openDisks(spec: DistroSpec, env: Env, sdk: Sdk, say: Say) {
  const t0 = Date.now();
  const persist = isPersistent(env);
  const [imageP, layerP] = await Promise.allSettled([
    (async () => {
      const src = isNode() ? await nodeImage(spec, env, sdk as unknown as NodeSdk, say) : `${(env.LIFO_LINUX_IMAGES || DEFAULT_IMAGE_BASE).replace(/\/?$/, '/')}${spec.name}.erofs`;
      return { src, dev: (await sdk.openDistroDisk(src, { log: (m: string) => env.LIFO_NIX_DEBUG && console.error(m) })) as BlockDevice };
    })(),
    persist
      ? isNode()
        ? nodeLayer(spec, env, sdk as unknown as NodeSdk)
        : browserLayer(spec, env, sdk, say)
      : Promise.resolve<Layer>({ dev: null, where: 'memory', release: none }),
  ]);
  if (imageP.status === 'rejected') {
    if (layerP.status === 'fulfilled') await layerP.value.release();
    throw imageP.reason;
  }
  if (layerP.status === 'rejected') throw layerP.reason;
  const image = imageP.value;
  const layer = layerP.value;
  return { image, layer, ms: Date.now() - t0 };
}

async function doAttach(booting: Promise<Guest>, spec: DistroSpec, env: Env, say: Say): Promise<Attached> {
  const marks: string[] = [];
  const t0 = Date.now();
  const disks = (async () => openDisks(spec, env, await loadSdk(env), say))();
  disks.catch(() => {});
  const guest = await booting.catch(async (e) => {
    // The layer's lock is released even when the guest can't boot.
    await disks.then((d) => d.layer.release()).catch(() => {});
    throw e;
  });
  marks.push(`guest ${Date.now() - t0} ms (boot ${guest.bootMs} ms)`);
  const { image, layer, ms } = await disks;
  marks.push(`image and layer ${ms} ms`);
  const mounts: Mount[] = [];
  const t1 = Date.now();
  try {
    const opts = { requestTimeout: 0, timeout: 120_000 };
    const imageFs = new DiskFs('image', image.dev, true);
    const layerFs = layer.dev ? new DiskFs('layer', layer.dev, false) : null;
    mounts.push(await guest.kernel.mount(`/lifo/disk/${spec.name}-image`, imageFs, { ...opts, readOnly: true }));
    if (layerFs) mounts.push(await guest.kernel.mount(`/lifo/disk/${spec.name}-layer`, layerFs, opts));
    const r = await guest.kernel.exec('/bin/sh', ['-c', ATTACH, 'sh', spec.name, layer.dev ? '1' : '0', guest.net ? '1' : '0', GUEST_DNS]);
    if (r.exitCode !== 0) throw new Error(`attaching ${spec.name} failed: ${(r.stderr || r.stdout).trim()}`);
    marks.push(`attach ${Date.now() - t1} ms`);
    const detach = async () => {
      const d = await guest.kernel.exec('/bin/sh', ['-c', DETACH, 'sh', spec.name]);
      if (d.exitCode !== 0) throw new Error(d.stderr.trim() || `detaching ${spec.name} failed`);
      for (const m of mounts.reverse()) await m.unmount().catch(() => {});
      await layer.release();
      if (attached.get(spec.name)?.guest === booting) attached.delete(spec.name);
    };
    guest.onShutdown(async () => {
      if (attached.get(spec.name)?.guest !== booting) return;
      await guest.kernel.exec('/bin/sync', []).catch(() => {});
      await layer.release();
      attached.delete(spec.name);
    });
    return {
      guest,
      spec,
      root: `/lifo/distro/${spec.name}/root`,
      persistent: !!layer.dev,
      image: image.src,
      imageSize: image.dev.size,
      layer: layer.where,
      imageId: r.stdout.trim(),
      notice: layer.notice,
      marks,
      io: () => {
        const i = imageFs.stats;
        const l = layerFs?.stats;
        return `image ${fmtMiB(i.readBytes)} read in ${i.reads} requests` + (l ? `; layer ${fmtMiB(l.readBytes)} read, ${fmtMiB(l.writeBytes)} written in ${l.writes} requests, ${l.flushes} flushes` : '');
      },
      detach,
    };
  } catch (e) {
    await guest.kernel.exec('/bin/sh', ['-c', DETACH, 'sh', spec.name]).catch(() => {});
    for (const m of mounts.reverse()) await m.unmount().catch(() => {});
    await layer.release();
    throw e;
  }
}

/**
 * Throw a distro's writable layer away: what was installed, and every change to its files. The
 * next run starts from the image. Fails while a program runs in it, or while another process
 * (or tab) owns the layer.
 */
export async function resetLayer(spec: DistroSpec, env: Env): Promise<string> {
  const have = attached.get(spec.name);
  if (have) {
    const a = await have.ready.catch(() => null);
    if (a) await a.detach();
  }
  if (isNode()) {
    const fs = await nodeImport<NodeFs>('node:fs/promises');
    const dir = `${await cacheDir(env)}/${spec.name}`;
    const path = `${dir}/layer.img`;
    await fs.mkdir(dir, { recursive: true });
    const lock = await lockFile(`${path}.lock`);
    if ('holder' in lock) throw new Error(`${path} is in use by process ${lock.holder.split(':')[0]}`);
    try {
      const existed = await fs.stat(path).then(() => true, () => false);
      await fs.rm(path, { force: true });
      return existed ? `removed ${path}` : `nothing to remove (${path} doesn't exist)`;
    } finally {
      await lock.release();
    }
  }
  const unlock = await webLock(storeName(spec));
  if (!unlock) throw new Error(`another tab is using this site's ${spec.name} layer`);
  try {
    const sdk = await loadSdk(env);
    await sdk.resetDataDisk({ name: storeName(spec) });
    return `cleared IndexedDB kwdisk:${storeName(spec)}-v1`;
  } finally {
    unlock();
  }
}

/** What `alpine --info` prints. */
export async function describe(spec: DistroSpec, env: Env): Promise<string> {
  const lines: string[] = [];
  const have = attached.get(spec.name);
  const a = have ? await have.ready.catch(() => null) : null;
  if (a) {
    lines.push(`${spec.name}: ${spec.title}, image ${a.imageId} (${fmtMiB(a.imageSize)})`);
    lines.push(`  image: ${a.image}`);
    lines.push(`  layer: ${a.layer}${a.persistent ? '' : ' (this session only)'}`);
    if (a.notice) lines.push(`  note:  ${a.notice}`);
    const df = await a.guest.kernel.exec('/bin/sh', ['-c', `df -k /lifo/distro/${spec.name}/layer | tail -n1`]);
    const [, , used] = df.stdout.trim().split(/\s+/);
    if (used) lines.push(`  used:  ${fmtMiB(Number(used) * 1024)} in the layer`);
    lines.push(`  io:    ${a.io()} (this session)`);
    lines.push('  attached to this thread\'s guest');
  } else {
    lines.push(`${spec.name}: ${spec.title} (not attached yet: the first command attaches it)`);
    if (isNode()) {
      const dir = await cacheDir(env);
      const fs = await nodeImport<NodeFs>('node:fs/promises');
      const st = await fs.stat(`${dir}/${spec.name}/layer.img`).catch(() => null);
      lines.push(`  layer: ${dir}/${spec.name}/layer.img${st ? ` (${fmtMiB((st as unknown as { blocks: number }).blocks * 512)} on disk)` : ' (not created yet)'}`);
    } else {
      lines.push(`  image: ${(env.LIFO_LINUX_IMAGES || DEFAULT_IMAGE_BASE).replace(/\/?$/, '/')}${spec.name}.erofs`);
      lines.push(`  layer: IndexedDB (kwdisk:${storeName(spec)}-v1)`);
    }
  }
  return `${lines.join('\n')}\n`;
}

// ─── Running a program in a distro ───

const SETUP = [
  'R=$1 B=$2 W=$3 RC=$4; shift 4',
  'tmp=',
  'while [ "$1" != -- ]; do',
  '\td=$1; shift',
  '\t[ "$d" = tmp ] && tmp=1',
  '\t[ -d "$R/$d" ] || /bin/mkdir -p "$R/$d" || exit 125',
  '\t/bin/mount --bind "$B/$d" "$R/$d" || exit 125',
  'done',
  'shift',
  '/bin/mount --rbind /dev "$R/dev" && /bin/mount -t proc proc "$R/proc" && /bin/mount -t sysfs sysfs "$R/sys" || exit 125',
  '/bin/mount -t tmpfs -o mode=755,nosuid,nodev tmpfs "$R/run" && /bin/mkdir -p -m 1777 "$R/run/lock" && /bin/mkdir -p "$R/run/kw-lower" && /bin/mount --bind / "$R/run/kw-lower" || exit 125',
  '[ -n "$tmp" ] || /bin/mount -t tmpfs -o mode=1777,nosuid,nodev tmpfs "$R/tmp" || exit 125',
  '[ -z "$RC" ] || printf "%s\\n" "$RC" > "$R/run/lifo-rc"',
  '[ -d "$R$W" ] || W=/',
  'exec /bin/nsenter -r"$R" -w"$R$W" "$@"',
].join('\n');

export interface DistroRun extends GuestIo {
  vfs: CommandContext['vfs'];
  cwd: string;
  env: Env;
  argv: string[];
  /** An rc file for an interactive shell (written to /run/lifo-rc in the run's namespace). */
  rc?: string;
}

/** The environment a distro program gets: the box's, with the distro's PATH and root's name. */
export function distroEnv(spec: DistroSpec, box: Env, tty: boolean): Env {
  const out: Env = {};
  for (const [k, v] of Object.entries(box)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !v.includes('\0')) out[k] = v;
  }
  const home = box.HOME || '/root';
  out.HOME = home;
  out.PATH = `${home}/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/kw/bin`;
  out.USER = out.LOGNAME = 'root';
  out.SHELL = spec.shell;
  if (!out.LANG || !/^(C|POSIX|C\.UTF-8)$/i.test(out.LANG)) out.LANG = 'C.UTF-8';
  delete out.LC_ALL;
  delete out.PWD;
  delete out.OLDPWD;
  out.TERM ||= 'xterm-256color';
  if (!tty && spec.name === 'debian') out.DEBIAN_FRONTEND ??= 'noninteractive';
  return out;
}

/** The box's top-level directories that are bound over the distro root. */
export function boxDirs(vfs: CommandContext['vfs']): string[] {
  try {
    return vfs
      .readdir('/')
      .filter((d) => d.type === 'directory' && !DISTRO_OWNED.has(d.name) && /^[^\s/]+$/.test(d.name))
      .map((d) => d.name)
      .sort();
  } catch {
    return ['home', 'tmp'];
  }
}

/** Run `req.argv` in the attached distro, with the box's files bound in. Resolves with its exit status. */
export async function runIn(a: Attached, req: DistroRun): Promise<number> {
  const guest = a.guest;
  const binds = boxDirs(req.vfs);
  const env = distroEnv(a.spec, req.env, !!req.tty);
  try {
    return await guest.withBox(new BoxFs(req.vfs), req, (box) => ({
      args: ['-m', '/bin/sh', '-c', SETUP, 'sh', a.root, box, req.cwd === '/' ? '' : req.cwd, req.rc ?? '', ...binds, '--', ...req.argv],
      env,
    }));
  } finally {
    // What the program installed or changed reaches the layer's file (or IndexedDB) before the
    // command returns, so a process that exits right after keeps it.
    if (a.persistent) await guest.kernel.exec('/bin/sync', []).catch(() => {});
  }
}
