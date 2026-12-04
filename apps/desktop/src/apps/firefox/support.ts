// Can Firefox (Gecko compiled to WebAssembly, from lifo-pkg-agent/firefox) run in this desktop?
// It needs three things (docs/build/agents.md):
//   - the release at /firefox/ on this origin: the lifo.sh site serves it, and the dev server
//     serves it from the website checkout (`pnpm fetch:firefox` there) or LIFO_FIREFOX_DIR;
//   - a cross-origin isolated page (SharedArrayBuffer): Chrome isolates the desktop when its HTML
//     comes with Document-Isolation-Policy, which the dev server sends;
//   - a network relay (WISP): lifo.sh mints one for a logged-in visitor at /api/wisp-token (asked
//     through the framing page when the desktop runs on the box origin); the dev server runs an
//     open one on localhost.

import { canRunFirefox } from 'lifo-pkg-agent/firefox';
import { SITE_ORIGIN, askSite } from '../../core/site';

export const FIREFOX_URL = '/firefox/';

export type FirefoxSupport = { ok: true } | { ok: false; reason: 'not-isolated' | 'not-staged'; message: string };

export const MESSAGES = {
  'not-isolated':
    "Firefox needs SharedArrayBuffer, so the desktop page has to be cross-origin isolated, and here it isn't. Chrome isolates it when the server sends a Document-Isolation-Policy header (the desktop's dev server does); other browsers need COOP and COEP headers on the page.",
  'not-staged':
    "Firefox isn't installed on this server: its WebAssembly build (about 50 MB) should be served at /firefox/. In development, run `pnpm fetch:firefox` in the website checkout next to lifo (or set LIFO_FIREFOX_DIR to a copy) and restart the desktop's dev server.",
  'no-relay': "Firefox has no network relay. On lifo.sh, log in; in development, the desktop's dev server runs one on localhost.",
};

let staged: Promise<boolean> | null = null;

/** Whether the release is served at /firefox/ (asks for its small asset manifest, once). */
export function firefoxStaged(): Promise<boolean> {
  staged ??= fetch(`${FIREFOX_URL}chrome-assets.json`, { cache: 'no-store' })
    .then(async (res) => {
      if (!res.ok) return false;
      try {
        JSON.parse(await res.text());
        return true;
      } catch {
        return false; // an HTML fallback page, not the release
      }
    })
    .catch(() => false);
  return staged;
}

export async function firefoxSupport(): Promise<FirefoxSupport> {
  if (!canRunFirefox()) return { ok: false, reason: 'not-isolated', message: MESSAGES['not-isolated'] };
  if (!(await firefoxStaged())) return { ok: false, reason: 'not-staged', message: MESSAGES['not-staged'] };
  return { ok: true };
}

/** The WISP relay's URL for this boot (tokens are short-lived), or null when there's none. */
export async function relayUrl(): Promise<string | null> {
  if (SITE_ORIGIN) return askSite('wisp-token');
  const res = await fetch('/api/wisp-token', { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) return null;
  const { url } = (await res.json().catch(() => ({}))) as { url?: unknown };
  return typeof url === 'string' && /^wss?:\/\//.test(url) ? url : null;
}
