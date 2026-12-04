/**
 * `nixpkgs#<attr>` to a store path, without evaluating nixpkgs.
 *
 * Evaluating nixpkgs needs Nix itself and the nixpkgs source (tens of MB), neither of which a box
 * has. Instead this reads the nixpkgs-multiverse index (https://nixmultiverse.com, by Farid
 * Zakaria, the index trynix.dev uses): every version of every attribute nixpkgs shipped, joined to
 * the store path Hydra built for it, per system, as static JSON shards with open CORS. Two files
 * answer a lookup:
 *
 *   meta-<system>/<xx>.json   attribute -> version -> { d: digest, n: name, o: outputs, ok, ... }
 *   outs-<system>/<xx>.json   digest -> { bin: digest, dev: digest, ... }, the sibling outputs
 *
 * `<xx>` is the attribute's (or digest's) first two characters. The newest version Hydra built is
 * taken, and for a package split into outputs its `bin` output, the one `nix run` and `nix shell`
 * put on PATH (jq's programs are in jq-bin, not in jq). `nixpkgs#jq@1.7.1` picks a version (an
 * addition of this package; Nix has no such syntax).
 *
 * The version ordering is Nix's (compareVersions), with a release above its own prereleases, as
 * trynix orders them (site/js/multiverse.js, MIT).
 */

import type { ByteCache } from './cache.js';
import { DIGEST_LENGTH, STORE_DIR } from './narinfo.js';

export const DEFAULT_INDEX_URL = 'https://nixmultiverse.com';
export const GUEST_SYSTEM = 'aarch64-linux';

export type Installable =
  | { kind: 'attr'; attr: string; version?: string; output?: string; text: string }
  | { kind: 'path'; basename: string; text: string };

export interface Resolved {
  /** What the user typed. */
  text: string;
  attr?: string;
  version?: string;
  /** The digest of the store path whose programs go on PATH. */
  digest: string;
  /** Its store path when the index names it (a `bin` output is named by its narinfo). */
  storePath?: string;
}

const STORE_PATH = /^\/nix\/store\/([0-9a-z]{32}-[^/]+)\/?$/;
const NIXPKGS_REF = /^((flake:)?nixpkgs|github:nixos\/nixpkgs)(\/[^#]*)?$/i;

/**
 * `nixpkgs#hello`, `nixpkgs#jq^lib`, `nixpkgs#jq@1.7.1`, `/nix/store/<digest>-<name>`, or a bare
 * attribute (`hello`, as nix-shell -p takes it when `bare` is set).
 */
export function parseInstallable(text: string, bare = false): Installable {
  const path = STORE_PATH.exec(text);
  if (path) return { kind: 'path', basename: path[1], text };
  let rest: string;
  const hash = text.indexOf('#');
  if (hash >= 0) {
    const ref = text.slice(0, hash);
    // A branch or revision (nixpkgs/nixos-unstable#hello) is accepted, but the attribute still
    // resolves to the newest build the index knows.
    if (!NIXPKGS_REF.test(ref)) {
      throw new Error(`'${text}': only nixpkgs#<attribute> and /nix/store paths are supported here`);
    }
    rest = text.slice(hash + 1);
  } else if (bare) {
    rest = text;
  } else {
    throw new Error(`'${text}' is not an installable this nix understands; try nixpkgs#${text}`);
  }
  let output: string | undefined;
  const caret = rest.indexOf('^');
  if (caret >= 0) {
    output = rest.slice(caret + 1);
    rest = rest.slice(0, caret);
  }
  let version: string | undefined;
  const at = rest.indexOf('@');
  if (at > 0) {
    version = rest.slice(at + 1);
    rest = rest.slice(0, at);
  }
  // "legacyPackages.aarch64-linux.hello" and "packages.<system>.hello" name the same attribute.
  rest = rest.replace(/^(legacyPackages|packages)\.[^.]+\./, '');
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.'+-]*$/.test(rest)) throw new Error(`'${text}': not an attribute name`);
  return { kind: 'attr', attr: rest, version, output, text };
}

/** The multiverse's shard function: the first two characters, lowercase, others as "_". */
export const shardOf = (key: string): string =>
  [...key.slice(0, 2).toLowerCase()].map((c) => (/[a-z0-9]/.test(c) ? c : '_')).join('') || '_';

interface MetaEntry {
  d: string;
  n?: string;
  o?: Array<[string, number]>;
  ok?: number;
}

const INDEX_TTL_MS = 24 * 60 * 60 * 1000;

export class Resolver {
  private shards = new Map<string, Promise<any>>();
  constructor(
    private cache: ByteCache,
    private indexUrl = DEFAULT_INDEX_URL,
    private system = GUEST_SYSTEM,
  ) {}

  /** One index file, from the cache when it is under a day old. A 404 is `missing`. */
  private file(path: string, missing: unknown): Promise<any> {
    let p = this.shards.get(path);
    if (p) return p;
    p = (async () => {
      const key = `index/${path}`;
      const cached = await this.cache.get(key);
      if (cached) {
        try {
          const { at, body } = JSON.parse(new TextDecoder().decode(cached));
          if (Date.now() - at < INDEX_TTL_MS) return body;
        } catch {
          // A damaged entry is fetched again.
        }
      }
      const res = await fetch(`${this.indexUrl}/${path}`);
      if (res.status === 404) return missing;
      if (!res.ok) throw new Error(`${this.indexUrl}/${path} answered ${res.status}`);
      const body = await res.json();
      await this.cache.put(key, new TextEncoder().encode(JSON.stringify({ at: Date.now(), body })));
      return body;
    })();
    this.shards.set(path, p);
    p.catch(() => this.shards.delete(path));
    return p;
  }

  async resolve(inst: Installable): Promise<Resolved> {
    if (inst.kind === 'path') return { text: inst.text, digest: inst.basename.slice(0, DIGEST_LENGTH), storePath: `${STORE_DIR}/${inst.basename}` };
    const meta = await this.file(`meta-${this.system}/${shardOf(inst.attr)}.json`, { attrs: {} });
    const versions: Record<string, MetaEntry> | undefined = meta.attrs?.[inst.attr];
    if (!versions) throw new Error(`flake 'nixpkgs' does not provide attribute '${inst.attr}' for ${this.system} (not in the nixpkgs-multiverse index)`);
    let version = inst.version;
    if (version !== undefined) {
      if (!versions[version]) {
        const known = Object.keys(versions).sort(compareVersions).reverse().slice(0, 8).join(', ');
        throw new Error(`nixpkgs#${inst.attr} has no ${this.system} build of version ${version} (recent: ${known})`);
      }
    } else {
      const built = Object.keys(versions).filter((v) => versions[v].d && versions[v].ok !== 0);
      if (!built.length) throw new Error(`nixpkgs#${inst.attr} has no ${this.system} build`);
      version = built.sort(compareVersions).at(-1)!;
    }
    const entry = versions[version];
    const name = entry.n ?? `${inst.attr}-${version}`;
    const outputs = new Set((entry.o ?? []).map(([o]) => o));
    // nix run and nix shell put a package's `bin` output on PATH when it has one.
    const want = inst.output ?? (outputs.has('bin') ? 'bin' : 'out');
    if (want === 'out') return { text: inst.text, attr: inst.attr, version, digest: entry.d, storePath: `${STORE_DIR}/${entry.d}-${name}` };
    const outs = await this.file(`outs-${this.system}/${entry.d.slice(0, 2)}.json`, {});
    const sibling: string | undefined = outs[entry.d]?.[want];
    if (!sibling) throw new Error(`nixpkgs#${inst.attr} ${version} has no output '${want}' in the index`);
    return { text: inst.text, attr: inst.attr, version, digest: sibling };
  }
}

// ─── Version ordering (Nix's compareVersions, release above its prereleases) ───

const PRERELEASE_WORDS = new Set(['pre', 'rc', 'alpha', 'beta', 'dev', 'preview', 'prerelease', 'nightly']);
const ALPHA_BETA = /(?<=\d)[ab](?=\d+(?:[.\-]|$))/g;
const MILESTONE = /(?<=[.\-])[Mm](?=\d+(?:[.\-]|$))/g;
const enum Kind {
  PRE,
  PRERELEASE,
  MISSING,
  WORD,
  NUMBER,
}
type Key = { kind: Kind; value: string | number };

function keys(version: string): Key[] {
  const letters = new Set([...version.matchAll(ALPHA_BETA), ...version.matchAll(MILESTONE)].map((m) => m.index));
  return [...version.matchAll(/\d+|[^.\-\d]+/g)].map((m) => {
    const part = m[0];
    if (letters.has(m.index)) return { kind: Kind.PRERELEASE, value: part.toLowerCase() };
    if (/^\d+$/.test(part)) return { kind: Kind.NUMBER, value: Number(part) };
    const word = part.toLowerCase().replace(/[^a-z]/g, '');
    if (word === 'pre') return { kind: Kind.PRE, value: word };
    if (PRERELEASE_WORDS.has(word)) return { kind: Kind.PRERELEASE, value: word };
    return { kind: Kind.WORD, value: part };
  });
}

export function compareVersions(a: string, b: string): number {
  const ka = keys(a);
  const kb = keys(b);
  const missing: Key = { kind: Kind.MISSING, value: '' };
  for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
    const x = ka[i] ?? missing;
    const y = kb[i] ?? missing;
    if (x.kind !== y.kind) return Math.sign(x.kind - y.kind);
    if (x.value < y.value) return -1;
    if (x.value > y.value) return 1;
  }
  return 0;
}
