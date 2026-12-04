/**
 * Narinfos: what a binary cache says about one store path (its NAR's URL, compression, hash and
 * size, and the store paths it references), and the fingerprint the cache signs.
 */

export const STORE_DIR = '/nix/store';
export const DIGEST_LENGTH = 32;

export interface NarInfo {
  storePath: string;
  /** `<digest>-<name>`, the store path's name in /nix/store. */
  basename: string;
  digest: string;
  /** The NAR's URL, relative to the cache. */
  url: string;
  compression: string;
  fileSize: number;
  narHash: string;
  narSize: number;
  /** Basenames of the paths this one references (itself included, when it does). */
  references: string[];
  sigs: string[];
}

export const digestOf = (basename: string): string => basename.slice(0, DIGEST_LENGTH);

export function parseNarInfo(text: string): NarInfo {
  const fields: Record<string, string> = {};
  const sigs: string[] = [];
  for (const line of text.split('\n')) {
    const sep = line.indexOf(': ');
    if (sep < 0) continue;
    const key = line.slice(0, sep);
    const value = line.slice(sep + 2);
    if (key === 'Sig') sigs.push(value);
    else fields[key] = value;
  }
  const storePath = fields.StorePath;
  if (!storePath?.startsWith(`${STORE_DIR}/`) || !fields.URL || !fields.NarHash) {
    throw new Error('not a narinfo');
  }
  const basename = storePath.slice(STORE_DIR.length + 1);
  return {
    storePath,
    basename,
    digest: digestOf(basename),
    url: fields.URL,
    // An absent or empty Compression means bzip2, as in nix's own reader.
    compression: fields.Compression || 'bzip2',
    fileSize: Number(fields.FileSize ?? 0),
    narHash: fields.NarHash,
    narSize: Number(fields.NarSize ?? 0),
    references: (fields.References ?? '').split(' ').filter(Boolean),
    sigs,
  };
}

/** What a cache signs for a path: `1;<path>;<narHash>;<narSize>;<references, comma separated>`. */
export function fingerprint(info: NarInfo): string {
  const refs = info.references.map((r) => `${STORE_DIR}/${r}`).join(',');
  return `1;${info.storePath};${info.narHash};${info.narSize};${refs}`;
}
