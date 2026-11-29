/**
 * The Nix ARchive format: one store path serialised as length-prefixed strings (a 64-bit
 * little-endian length, then the bytes padded to 8) forming a tree of regular files, symlinks and
 * directories. parseNar indexes an archive without copying it: a file node records where its
 * contents sit in the archive, so the archive's buffer is the only copy of the files.
 */

export type NarNode =
  | { type: 'directory'; entries: Map<string, NarNode> }
  | { type: 'regular'; executable: boolean; offset: number; size: number }
  | { type: 'symlink'; target: string };

const MAGIC = 'nix-archive-1';
const decoder = new TextDecoder();

class Reader {
  private view: DataView;
  offset = 0;
  constructor(private bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  u64(): number {
    if (this.offset + 8 > this.bytes.length) throw new Error('bad NAR: truncated');
    const lo = this.view.getUint32(this.offset, true);
    const hi = this.view.getUint32(this.offset + 4, true);
    this.offset += 8;
    return hi * 2 ** 32 + lo;
  }

  /** A string's position, skipping its bytes and padding. */
  span(): { start: number; length: number } {
    const length = this.u64();
    const start = this.offset;
    if (start + length > this.bytes.length) throw new Error('bad NAR: truncated');
    this.offset += length + ((8 - (length % 8)) % 8);
    return { start, length };
  }

  token(): string {
    const { start, length } = this.span();
    return decoder.decode(this.bytes.subarray(start, start + length));
  }

  expect(want: string): void {
    const got = this.token();
    if (got !== want) throw new Error(`bad NAR: expected "${want}", got "${got}"`);
  }
}

function parseNode(r: Reader): NarNode {
  r.expect('(');
  r.expect('type');
  const type = r.token();
  if (type === 'regular') {
    let token = r.token();
    let executable = false;
    if (token === 'executable') {
      executable = true;
      r.expect('');
      token = r.token();
    }
    if (token !== 'contents') throw new Error(`bad NAR: expected "contents", got "${token}"`);
    const { start, length } = r.span();
    r.expect(')');
    return { type: 'regular', executable, offset: start, size: length };
  }
  if (type === 'symlink') {
    r.expect('target');
    const target = r.token();
    r.expect(')');
    return { type: 'symlink', target };
  }
  if (type === 'directory') {
    const entries = new Map<string, NarNode>();
    for (let token = r.token(); token !== ')'; token = r.token()) {
      if (token !== 'entry') throw new Error(`bad NAR: expected "entry", got "${token}"`);
      r.expect('(');
      r.expect('name');
      const name = r.token();
      r.expect('node');
      entries.set(name, parseNode(r));
      r.expect(')');
    }
    return { type: 'directory', entries };
  }
  throw new Error(`bad NAR: unknown node type "${type}"`);
}

export function parseNar(bytes: Uint8Array): NarNode {
  const r = new Reader(bytes);
  r.expect(MAGIC);
  return parseNode(r);
}

/** The node at `rel` ("" or "a/b") inside `root`, following no symlinks; null if absent. */
export function lookupNar(root: NarNode, rel: string): NarNode | null {
  let node: NarNode = root;
  if (!rel) return node;
  for (const part of rel.split('/')) {
    if (node.type !== 'directory') return null;
    const next = node.entries.get(part);
    if (!next) return null;
    node = next;
  }
  return node;
}

/** The programs a store path offers: executables and symlinks directly under bin/. */
export function programsOf(root: NarNode): string[] {
  const bin = lookupNar(root, 'bin');
  if (!bin || bin.type !== 'directory') return [];
  return [...bin.entries]
    .filter(([, n]) => n.type === 'symlink' || (n.type === 'regular' && n.executable))
    .map(([name]) => name)
    .sort();
}
