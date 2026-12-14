import { describe, it, expect } from 'vitest';
import { Buffer } from '../../src/node-compat/buffer.js';

describe('Buffer', () => {
  it('Buffer.from(string) encodes to UTF-8', () => {
    const buf = Buffer.from('hello');
    expect(buf.length).toBe(5);
    expect(buf[0]).toBe(104); // 'h'
    expect(buf[4]).toBe(111); // 'o'
  });

  it('toString() decodes correctly', () => {
    const buf = Buffer.from('hello world');
    expect(buf.toString()).toBe('hello world');
  });

  it('Buffer.alloc(size) creates zeroed buffer', () => {
    const buf = Buffer.alloc(10);
    expect(buf.length).toBe(10);
    for (let i = 0; i < 10; i++) expect(buf[i]).toBe(0);
  });

  it('Buffer.alloc with fill', () => {
    const buf = Buffer.alloc(5, 0xab);
    for (let i = 0; i < 5; i++) expect(buf[i]).toBe(0xab);
  });

  it('Buffer.concat merges buffers', () => {
    const a = Buffer.from('hel');
    const b = Buffer.from('lo');
    const result = Buffer.concat([a, b]);
    expect(result.toString()).toBe('hello');
    expect(result.length).toBe(5);
  });

  it('Buffer.isBuffer returns true for Buffer instances', () => {
    expect(Buffer.isBuffer(Buffer.from('x'))).toBe(true);
    expect(Buffer.isBuffer(new Uint8Array(1))).toBe(false);
    expect(Buffer.isBuffer('string')).toBe(false);
  });

  it('from Uint8Array', () => {
    const arr = new Uint8Array([65, 66, 67]);
    const buf = Buffer.from(arr);
    expect(buf.toString()).toBe('ABC');
  });

  it('from number array', () => {
    const buf = Buffer.from([72, 105]);
    expect(buf.toString()).toBe('Hi');
  });

  it('hex encoding', () => {
    const buf = Buffer.from('hello');
    const hex = buf.toString('hex');
    expect(hex).toBe('68656c6c6f');

    const buf2 = Buffer.from(hex, 'hex');
    expect(buf2.toString()).toBe('hello');
  });

  it('base64 encoding', () => {
    const buf = Buffer.from('hello');
    const b64 = buf.toString('base64');
    expect(b64).toBe('aGVsbG8=');

    const buf2 = Buffer.from(b64, 'base64');
    expect(buf2.toString()).toBe('hello');
  });

  it('toJSON', () => {
    const buf = Buffer.from([1, 2, 3]);
    const json = buf.toJSON();
    expect(json.type).toBe('Buffer');
    expect(json.data).toEqual([1, 2, 3]);
  });

  it('equals', () => {
    const a = Buffer.from('abc');
    const b = Buffer.from('abc');
    const c = Buffer.from('xyz');
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
  });

  it('write method', () => {
    const buf = Buffer.alloc(10);
    buf.write('Hi');
    expect(buf[0]).toBe(72);
    expect(buf[1]).toBe(105);
  });

  it('write with hex encoding', () => {
    // This is how isomorphic-git writes OIDs to the git index
    const oid = 'da39a3ee5e6b4b0d3255bfef95601890afd80709';
    const buf = Buffer.alloc(20);
    buf.write(oid, 0, 20, 'hex');
    // Should write actual byte values, not ASCII of hex chars
    expect(buf[0]).toBe(0xda);
    expect(buf[1]).toBe(0x39);
    expect(buf[2]).toBe(0xa3);
    expect(buf[19]).toBe(0x09);
    // Round-trip: reading back as hex should produce the original string
    expect(buf.toString('hex')).toBe(oid);
  });

  it('write with hex encoding partial', () => {
    const buf = Buffer.alloc(4);
    buf.write('deadbeef', 0, 4, 'hex');
    expect(buf[0]).toBe(0xde);
    expect(buf[1]).toBe(0xad);
    expect(buf[2]).toBe(0xbe);
    expect(buf[3]).toBe(0xef);
    expect(buf.toString('hex')).toBe('deadbeef');
  });

  it('write with base64 encoding', () => {
    const buf = Buffer.alloc(5);
    buf.write('aGVsbG8=', 0, 5, 'base64');
    expect(buf.toString()).toBe('hello');
  });

  it('slice returns Buffer', () => {
    const buf = Buffer.from('hello');
    const sliced = buf.slice(1, 3);
    expect(Buffer.isBuffer(sliced)).toBe(true);
    expect(sliced.toString()).toBe('el');
  });
});

describe('legacy *Slice and *Write methods (lifo-sh/lifo#186)', () => {
  it('latin1Slice decodes bytes >=0x80 as latin1', () => {
    const buf = Buffer.from([0x41, 0xe9, 0xfc]); // A é ü in latin1
    expect(buf.latin1Slice()).toBe('Aéü');
    expect(buf.latin1Slice(0, buf.length)).toBe('Aéü');
    expect(buf.latin1Slice(1, 2)).toBe('é');
  });

  it('utf8Slice decodes multibyte UTF-8', () => {
    const buf = Buffer.from('a@b.co é');
    expect(buf.utf8Slice()).toBe('a@b.co é');
    expect(buf.utf8Slice(0, 6)).toBe('a@b.co');
  });

  it('asciiSlice masks the high bit', () => {
    const buf = Buffer.from([0xc1, 0x41]);
    expect(buf.asciiSlice()).toBe('AA');
    expect(buf.asciiSlice(0, 1)).toBe('A');
  });

  it('hexSlice decodes as hex', () => {
    const buf = Buffer.from('hello');
    expect(buf.hexSlice()).toBe('68656c6c6f');
    expect(buf.hexSlice(0, 2)).toBe('6865');
  });

  it('base64Slice decodes as base64', () => {
    const buf = Buffer.from('hello');
    expect(buf.base64Slice()).toBe('aGVsbG8=');
    expect(buf.base64Slice(0, 3)).toBe('aGVs');
  });

  it('ucs2Slice decodes UTF-16LE, surrogate pairs and all', () => {
    const buf = Buffer.from('A\u{1f600}z', 'utf16le');
    expect(buf.ucs2Slice()).toBe('A\u{1f600}z');
    expect(buf.ucs2Slice(0, 2)).toBe('A');
  });

  it('latin1Write writes bytes at offset and returns the byte count', () => {
    const buf = Buffer.alloc(10);
    expect(buf.latin1Write('café', 2)).toBe(4); // é is one byte in latin1
    expect(buf.toString('hex')).toBe('0000636166e900000000');
    expect(buf.latin1Write('x', 0, 1)).toBe(1);
  });

  it('latin1Write with no offset defaults to 0', () => {
    const buf = Buffer.alloc(4);
    expect(buf.latin1Write('hi')).toBe(2);
    expect(buf.toString('latin1')).toBe('hi\u0000\u0000');
  });

  it('utf8Write returns the byte count, not the char count', () => {
    const buf = Buffer.alloc(8);
    expect(buf.utf8Write('é', 0)).toBe(2);
    expect(buf[0]).toBe(0xc3);
    expect(buf[1]).toBe(0xa9);
  });

  it('utf8Write respects the optional length cap, mid-character like write', () => {
    const buf = Buffer.alloc(8);
    expect(buf.utf8Write('é', 0, 1)).toBe(0); // cap splits the 2-byte é; Node writes nothing
    expect(buf[0]).toBe(0);
    expect(buf.utf8Write('aé', 0, 3)).toBe(3); // a + é fits exactly
    expect(buf.utf8Write('aé', 0, 2)).toBe(1); // cap stops after the a
  });

  it('slice methods match toString for the same arguments', () => {
    const buf = Buffer.from('a@b.co héllo');
    expect(buf.utf8Slice(0, 6)).toBe(buf.toString('utf8', 0, 6));
    expect(buf.latin1Slice()).toBe(buf.toString('latin1'));
    expect(buf.ucs2Slice(0, 4)).toBe(buf.toString('utf16le', 0, 4));
    expect(buf.hexSlice(2, 5)).toBe(buf.toString('hex', 2, 5));
    expect(buf.asciiSlice()).toBe(buf.toString('ascii'));
    expect(buf.base64Slice()).toBe(buf.toString('base64'));
  });

  it('require("buffer").Buffer has the same methods', async () => {
    const { createModuleMap } = await import('../../src/node-compat/index.js');
    const { VFS } = await import('../../src/kernel/vfs/index.js');
    const out = { write() {} };
    const map = createModuleMap({ vfs: new VFS(), cwd: '/', env: {}, stdout: out, stderr: out, argv: [] } as never);
    const mod = map.buffer() as { Buffer: typeof Buffer };
    const buf = mod.Buffer.from('a@b.co');
    expect(buf.latin1Slice(0, buf.length)).toBe('a@b.co');
    expect(buf.utf8Write('é', 0)).toBe(2);
  });
});
