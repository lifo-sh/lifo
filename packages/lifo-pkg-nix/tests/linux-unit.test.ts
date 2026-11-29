/** The distro plumbing that doesn't need a guest. */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { BlockDevice } from 'unkernel';
import { DiskFs } from '../src/diskfs.js';
import { boxDirs, customSection, distroEnv, DISTROS } from '../src/distro.js';
import { detectNativeDistro, parseOsRelease } from '../src/distro-native.js';
import { linuxFallback } from '../src/linux.js';
import { makeVfs } from './helpers.js';

/** A disk that, like kwblk's, takes only whole 512-byte sectors. */
function memDisk(size: number): BlockDevice & { bytes: Uint8Array } {
  const bytes = new Uint8Array(size);
  const check = (off: number, len: number) => {
    if (off % 512 || len % 512) throw new Error(`unaligned ${off}+${len}`);
  };
  return {
    bytes,
    size,
    read(off, views) {
      for (const v of views) {
        check(off, v.byteLength);
        v.set(bytes.subarray(off, off + v.byteLength));
        off += v.byteLength;
      }
    },
    write(off, views) {
      for (const v of views) {
        check(off, v.byteLength);
        bytes.set(v, off);
        off += v.byteLength;
      }
    },
  };
}

describe('DiskFs', () => {
  it('shows one file, reads and writes it at any offset, and refuses writes when read-only', async () => {
    const dev = memDisk(16384);
    const fs = new DiskFs('layer', dev);
    expect(fs.readdir('/')).toEqual([{ name: 'layer', type: 'file' }]);
    expect(fs.getattr('/layer')).toMatchObject({ type: 'file', size: 16384, mode: 0o644 });
    expect(() => fs.getattr('/other')).toThrow(/ENOENT/);
    const f = fs.open('/layer', { write: true });
    expect(await f.write!(4090, new TextEncoder().encode('hello'))).toBe(5);
    expect(new TextDecoder().decode(dev.bytes.subarray(4090, 4095))).toBe('hello');
    expect(new TextDecoder().decode(await f.read(4091, 3))).toBe('ell');
    expect((await f.read(16380, 100)).byteLength).toBe(4);
    await f.write!(8192, new Uint8Array(4096).fill(7));
    expect(dev.bytes[8192 + 4095]).toBe(7);
    expect(() => new DiskFs('image', dev, true).open('/image', { write: true })).toThrow(/EROFS/);
  });
});

describe('distro helpers', () => {
  it('finds a custom section in a WebAssembly binary without compiling it', () => {
    const name = new TextEncoder().encode('unkernel.datadisk');
    const payload = [1, 2, 3, 4];
    const custom = [0, 1 + name.length + payload.length, name.length, ...name, ...payload];
    const type = [1, 1, 0]; // an empty type section
    const wasm = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...type, ...custom]);
    expect([...customSection(wasm, 'unkernel.datadisk')!]).toEqual(payload);
    expect(customSection(wasm, 'other')).toBeNull();
  });

  it("binds the box's own top-level directories, not the distro's", () => {
    const vfs = makeVfs();
    vfs.mkdir('/workspace/app', { recursive: true });
    vfs.mkdir('/var/log', { recursive: true });
    vfs.writeFile('/notes.txt', 'x');
    expect(boxDirs(vfs)).toEqual(['home', 'tmp', 'workspace']);
  });

  it("gives programs the box's environment with the distro's PATH, as root", () => {
    const env = distroEnv(DISTROS.debian, { HOME: '/home/user', USER: 'user', PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', PWD: '/x', 'bad-name': '1', GREETING: 'hi' }, false);
    expect(env).toMatchObject({ HOME: '/home/user', USER: 'root', LOGNAME: 'root', SHELL: '/bin/bash', LANG: 'C.UTF-8', GREETING: 'hi', DEBIAN_FRONTEND: 'noninteractive', TERM: 'xterm-256color' });
    expect(env.PATH).toBe('/home/user/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/kw/bin');
    expect(env.PWD).toBeUndefined();
    expect(env['bad-name']).toBeUndefined();
    expect(distroEnv(DISTROS.alpine, {}, true).DEBIAN_FRONTEND).toBeUndefined();
  });

  it('the fallback answers only with LIFO_LINUX set to a distro, for plain names', () => {
    expect(linuxFallback('jq', {})).toBeUndefined();
    expect(linuxFallback('jq', { LIFO_LINUX: 'arch' })).toBeUndefined();
    expect(linuxFallback('../x', { LIFO_LINUX: 'alpine' })).toBeUndefined();
    expect(linuxFallback('jq', { LIFO_LINUX: 'alpine' })).toBeTypeOf('function');
    expect(linuxFallback('g++', { LIFO_LINUX: 'debian' })).toBeTypeOf('function');
  });
});

describe('native distro detection', () => {
  it('reads os-release', () => {
    expect(parseOsRelease('PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nID=debian\nVERSION_ID="12"\n')).toEqual({
      PRETTY_NAME: 'Debian GNU/Linux 12 (bookworm)',
      ID: 'debian',
      VERSION_ID: '12',
    });
  });

  it('is off outside Linux and with LIFO_LINUX_BACKEND=guest, and says why native is impossible', async () => {
    const dir = mkdtempSync(`${tmpdir()}/lifo-linux-osr-`);
    writeFileSync(`${dir}/os-release`, 'ID=alpine\nPRETTY_NAME="Alpine Linux v3.24"\n');
    const env = { LIFO_LINUX_OS_RELEASE: `${dir}/os-release` };
    expect(await detectNativeDistro(DISTROS.debian, { ...env, LIFO_LINUX_BACKEND: 'guest' })).toBeNull();
    if (process.platform !== 'linux') {
      expect(await detectNativeDistro(DISTROS.debian, env)).toBeNull();
      await expect(detectNativeDistro(DISTROS.debian, { ...env, LIFO_LINUX_BACKEND: 'native' })).rejects.toThrow(/needs a Linux host/);
    } else {
      expect(await detectNativeDistro(DISTROS.debian, env)).toBeNull();
      await expect(detectNativeDistro(DISTROS.debian, { ...env, LIFO_LINUX_BACKEND: 'native' })).rejects.toThrow(/Alpine Linux v3.24/);
    }
  });
});
