/** Offline tests: the pieces that don't need the network or the guest. */
import { describe, it, expect, vi } from 'vitest';
import { VFS } from '@lifo-sh/core';
import { toNixBase32, narHashOf, verifySignatures, CACHE_NIXOS_ORG_KEY } from '../src/hash.js';
import { fingerprint, parseNarInfo } from '../src/narinfo.js';
import { parseNar, lookupNar, programsOf } from '../src/nar.js';
import { compareVersions, parseInstallable, shardOf } from '../src/resolve.js';
import { pnameOf } from '../src/run.js';
import { BoxFs } from '../src/boxfs.js';
import { isNode } from '../src/platform.js';

const HELLO_NARINFO = `StorePath: /nix/store/cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-hello-2.12.3
URL: nar/17kql55v9iykk5khgid9vi37gcx896hk36zplyw38cfzblxbmfnz.nar.zst
Compression: zstd
FileHash: sha256:10pg9bl6827jikrglvrrigpjrzqp1js5aw8l8givw85f6q3qvh0j
FileSize: 64731
NarHash: sha256:17kql55v9iykk5khgid9vi37gcx896hk36zplyw38cfzblxbmfnz
NarSize: 294360
References: cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-hello-2.12.3 kv7zvami754wva4ddszyy5p5dnzxa9jd-glibc-2.44-57
Deriver: q2r8jfh1l20sx77vf7a0g6xqphg7vpyh-hello-2.12.3.drv
Sig: cache.nixos.org-1:aLOXCyC1AuRuePq9Vg7sLa86HpjPFvEPK2zxrqaRYOGrPSORQjcoQdRr6/Of6gwHvlMUGb9HjaKO5zxrR3r7AA==
`;

/** A NAR written by hand: length-prefixed, 8-byte padded strings. */
function nar(tokens: Array<string | Uint8Array>): Uint8Array {
  const parts: number[] = [];
  for (const t of tokens) {
    const b = typeof t === 'string' ? new TextEncoder().encode(t) : t;
    const len = new Uint8Array(8);
    new DataView(len.buffer).setUint32(0, b.length, true);
    parts.push(...len, ...b, ...new Uint8Array((8 - (b.length % 8)) % 8));
  }
  return new Uint8Array(parts);
}

describe('hashes and signatures', () => {
  it('writes nix-base32', async () => {
    expect(await narHashOf(new Uint8Array(0))).toBe('sha256:0mdqa9w1p6cmli6976v4wi0sw9r4p5prkj7lzfd1877wk11c9c73');
    expect(toNixBase32(new Uint8Array([0xff]))).toBe('7z');
  });

  it('checks a narinfo signature from cache.nixos.org', async () => {
    const info = parseNarInfo(HELLO_NARINFO);
    expect(info.basename).toBe('cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-hello-2.12.3');
    expect(info.references).toHaveLength(2);
    expect(await verifySignatures(fingerprint(info), info.sigs, [CACHE_NIXOS_ORG_KEY])).toBe(true);
    const tampered = parseNarInfo(HELLO_NARINFO.replace('NarSize: 294360', 'NarSize: 294361'));
    expect(await verifySignatures(fingerprint(tampered), tampered.sigs, [CACHE_NIXOS_ORG_KEY])).toBe(false);
    expect(await verifySignatures(fingerprint(info), info.sigs, ['other-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY='])).toBe(false);
  });
});

describe('NAR', () => {
  const bytes = nar([
    'nix-archive-1', '(', 'type', 'directory',
    'entry', '(', 'name', 'bin', 'node', '(', 'type', 'directory',
    'entry', '(', 'name', 'hello', 'node', '(', 'type', 'regular', 'executable', '', 'contents', 'ELF!', ')', ')',
    'entry', '(', 'name', 'hi', 'node', '(', 'type', 'symlink', 'target', 'hello', ')', ')',
    'entry', '(', 'name', 'readme', 'node', '(', 'type', 'regular', 'contents', 'not a program', ')', ')',
    ')', ')',
    ')',
  ]);

  it('indexes files without copying them', () => {
    const root = parseNar(bytes);
    const hello = lookupNar(root, 'bin/hello');
    expect(hello).toMatchObject({ type: 'regular', executable: true, size: 4 });
    if (hello?.type !== 'regular') throw new Error();
    expect(new TextDecoder().decode(bytes.subarray(hello.offset, hello.offset + hello.size))).toBe('ELF!');
    expect(lookupNar(root, 'bin/hi')).toEqual({ type: 'symlink', target: 'hello' });
    expect(lookupNar(root, 'bin/nope')).toBeNull();
    expect(programsOf(root)).toEqual(['hello', 'hi']);
  });

  it('rejects a damaged archive', () => {
    expect(() => parseNar(bytes.subarray(0, 100))).toThrow(/bad NAR/);
  });
});

describe('resolving names', () => {
  it('parses installables', () => {
    expect(parseInstallable('nixpkgs#hello')).toMatchObject({ kind: 'attr', attr: 'hello' });
    expect(parseInstallable('nixpkgs#jq^lib')).toMatchObject({ attr: 'jq', output: 'lib' });
    expect(parseInstallable('nixpkgs#jq@1.7.1')).toMatchObject({ attr: 'jq', version: '1.7.1' });
    expect(parseInstallable('github:NixOS/nixpkgs/nixos-unstable#ripgrep')).toMatchObject({ attr: 'ripgrep' });
    expect(parseInstallable('nixpkgs#legacyPackages.aarch64-linux.hello')).toMatchObject({ attr: 'hello' });
    expect(parseInstallable('jq', true)).toMatchObject({ attr: 'jq' });
    expect(parseInstallable('/nix/store/cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-hello-2.12.3')).toMatchObject({ kind: 'path' });
    expect(() => parseInstallable('github:foo/bar#x')).toThrow(/only nixpkgs/);
    expect(() => parseInstallable('hello')).toThrow(/nixpkgs#hello/);
  });

  it('orders versions as Nix does, releases above their prereleases', () => {
    const sorted = ['1.2', '1.10', '1.2-rc1', '1.2.1', '1.1.1t', '1.1.1', '3.15.0a1', '3.15.0'].sort(compareVersions);
    expect(sorted).toEqual(['1.1.1', '1.1.1t', '1.2-rc1', '1.2', '1.2.1', '1.10', '3.15.0a1', '3.15.0']);
  });

  it('shards like the multiverse', () => {
    expect(shardOf('hello')).toBe('he');
    expect(shardOf('Q')).toBe('q');
    expect(shardOf('_7zz')).toBe('_7');
  });

  it('splits package name and version', () => {
    expect(pnameOf('ripgrep-15.2.0')).toBe('ripgrep');
    expect(pnameOf('jq-1.8.2-bin')).toBe('jq');
    expect(pnameOf('xgcc-16.2.0-libgcc')).toBe('xgcc');
  });
});

describe('BoxFs', () => {
  const vfs = new VFS();
  vfs.mkdir('/home/user', { recursive: true });
  vfs.writeFile('/home/user/a.txt', 'hello');
  const fs = new BoxFs(vfs, {
    mountPoints: ['/nix', '/proc'],
    files: { '/etc/passwd': 'root:x:0:0::/root:/bin/sh\n' },
    links: { '/bin/sh': '/nix/var/lifo/bin/sh' },
  });

  it('shows the box with mount points and stand-ins', () => {
    const names = fs.readdir('/').map((e) => e.name).sort();
    expect(names).toEqual(['bin', 'etc', 'home', 'nix', 'proc']);
    expect(fs.getattr('/bin/sh')).toMatchObject({ type: 'symlink' });
    expect(fs.readlink('/bin/sh')).toBe('/nix/var/lifo/bin/sh');
    expect(fs.getattr('/home/user/a.txt')).toMatchObject({ type: 'file', size: 5, uid: 0 });
    expect(() => fs.getattr('/nope')).toThrow(/ENOENT/);
  });

  it('writes, renames and removes through to the VFS', () => {
    const f = fs.create('/home/user/new.txt', 0o644);
    f.write!(0, new TextEncoder().encode('one two'));
    f.write!(4, new TextEncoder().encode('2'));
    expect(f.getattr!()).toMatchObject({ size: 7 });
    f.close!();
    expect(vfs.readFileString('/home/user/new.txt')).toBe('one 2wo');

    const g = fs.open('/home/user/a.txt', { read: true, write: true, truncate: true, append: false });
    g.write!(0, new TextEncoder().encode('bye'));
    fs.rename('/home/user/a.txt', '/home/user/b.txt');
    g.close!();
    expect(vfs.exists('/home/user/a.txt')).toBe(false);
    expect(vfs.readFileString('/home/user/b.txt')).toBe('bye');

    fs.mkdir('/home/user/d', 0o755);
    fs.symlink('/home/user/d/link', '../b.txt');
    expect(vfs.readlink('/home/user/d/link')).toBe('../b.txt');
    fs.remove('/home/user/d/link', false);
    fs.remove('/home/user/d', true);
    expect(vfs.exists('/home/user/d')).toBe(false);
  });
});

describe('platform', () => {
  it('Node is Node; workerd, whose process says Node too, is not', () => {
    expect(isNode()).toBe(true);
    // What a Lifo Cloud workerd box reports (measured: process.versions.node 22.23.4, no window).
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
    try {
      expect(isNode()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(isNode()).toBe(true);
  });
});
