/**
 * Nix's base32 (the alphabet without e, o, t and u, least significant bits first), SHA-256 and the
 * narinfo signature check, on WebCrypto so the same code runs in Node and browsers.
 */

const ALPHABET = '0123456789abcdfghijklmnpqrsvwxyz';

/** Bytes as nix-base32, the way store path digests and `sha256:` hashes are written. */
export function toNixBase32(bytes: Uint8Array): string {
  const len = Math.ceil((bytes.length * 8) / 5);
  let out = '';
  for (let n = len - 1; n >= 0; n--) {
    const b = n * 5;
    const i = b >> 3;
    const j = b & 7;
    const c = (bytes[i] >> j) | (i + 1 < bytes.length ? bytes[i + 1] << (8 - j) : 0);
    out += ALPHABET[c & 0x1f];
  }
  return out;
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** `sha256:<nix-base32>` of `data`, the form a narinfo's NarHash takes. */
export async function narHashOf(data: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource));
  return `sha256:${toNixBase32(digest)}`;
}

/** cache.nixos.org's public key, as nix.conf's `trusted-public-keys` lists it. */
export const CACHE_NIXOS_ORG_KEY = 'cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=';

const keyCache = new Map<string, Promise<CryptoKey>>();

function importKey(raw: string): Promise<CryptoKey> {
  let key = keyCache.get(raw);
  if (!key) {
    key = crypto.subtle.importKey('raw', fromBase64(raw) as BufferSource, { name: 'Ed25519' }, false, ['verify']);
    keyCache.set(raw, key);
  }
  return key;
}

/**
 * Whether one of `sigs` ("name:base64") is a valid Ed25519 signature of `fingerprint` by one of
 * `keys` ("name:base64", as nix.conf writes them).
 */
export async function verifySignatures(fingerprint: string, sigs: string[], keys: string[]): Promise<boolean> {
  const data = new TextEncoder().encode(fingerprint);
  for (const sig of sigs) {
    const at = sig.indexOf(':');
    if (at < 0) continue;
    const name = sig.slice(0, at);
    for (const k of keys) {
      const kat = k.indexOf(':');
      if (k.slice(0, kat) !== name) continue;
      try {
        const ok = await crypto.subtle.verify({ name: 'Ed25519' }, await importKey(k.slice(kat + 1)), fromBase64(sig.slice(at + 1)) as BufferSource, data as BufferSource);
        if (ok) return true;
      } catch {
        // A malformed key or signature is a signature that does not verify.
      }
    }
  }
  return false;
}
