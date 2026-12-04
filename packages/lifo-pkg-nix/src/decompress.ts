/**
 * NAR decompression. cache.nixos.org compresses each NAR on its own: zstd for what it has built
 * recently, xz for most of what came before, bzip2 for its first years. zstd uses Node's zlib
 * where there is one and fzstd (pure JavaScript) in browsers; xz uses xz-decompress (WebAssembly)
 * everywhere, loaded the first time a path needs it.
 */

import { decompress as fzstd } from 'fzstd';
import { isNode, nodeImport } from './platform.js';

let nodeZstd: ((buf: Uint8Array) => Uint8Array) | null | undefined;

async function zstd(data: Uint8Array, narSize: number): Promise<Uint8Array> {
  if (nodeZstd === undefined) {
    nodeZstd = null;
    if (isNode()) {
      const zlib = await nodeImport<{ zstdDecompressSync?: (b: Uint8Array, o?: object) => Uint8Array }>('node:zlib');
      if (typeof zlib.zstdDecompressSync === 'function') {
        const fn = zlib.zstdDecompressSync;
        // maxOutputLength: a NAR can be larger than zlib's default buffer limit allows.
        nodeZstd = (b) => fn(b, { maxOutputLength: 2 ** 32 });
      }
    }
  }
  if (nodeZstd) {
    const out = nodeZstd(data);
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  return fzstd(data, narSize > 0 ? new Uint8Array(narSize) : undefined);
}

async function xz(data: Uint8Array): Promise<Uint8Array> {
  type Xz = { XzReadableStream: new (s: ReadableStream<Uint8Array>) => ReadableStream<Uint8Array> };
  // A CommonJS (webpack) bundle: Node's import gives its exports as `default`.
  const mod = (await import('xz-decompress')) as unknown as Xz & { default?: Xz };
  const XzReadableStream = mod.XzReadableStream ?? mod.default!.XzReadableStream;
  const stream = new XzReadableStream(new Response(data as BodyInit).body!);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function decompressNar(data: Uint8Array, compression: string, narSize: number): Promise<Uint8Array> {
  switch (compression) {
    case 'none':
      return data;
    case 'zstd':
      return zstd(data, narSize);
    case 'xz':
      return xz(data);
    default:
      throw new Error(`NAR compression "${compression}" is not supported here (zstd, xz and none are)`);
  }
}
