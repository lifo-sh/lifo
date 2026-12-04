// The website this desktop is framed by, when lifo.sh serves it from its box origin (a different
// site), so code in the box can't reach lifo.sh's cookies. The framing page names its origin in
// `?site=` and answers for the visitor's login (website: src/components/box-app-frame.tsx). Same
// protocol as the playground's src/lib/site.ts:
//
//   window.parent.postMessage({ type: 'lifo-site-ask', what }, site, [port])
//   port ← { type: 'lifo-site-answer', value: string | null }

/** The framing site's origin, or null when the desktop isn't framed from a box origin. */
export const SITE_ORIGIN: string | null = (() => {
  if (typeof window === 'undefined' || window.parent === window) return null;
  const raw = new URLSearchParams(location.search).get('site');
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin === location.origin ? null : url.origin;
  } catch {
    return null;
  }
})();

/** Ask the framing site for 'wisp-token' (Firefox's relay URL) or 'box-token'; null when it can't say. */
export function askSite(what: 'box-token' | 'wisp-token', timeoutMs = 15_000): Promise<string | null> {
  const site = SITE_ORIGIN;
  if (!site) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const done = (value: string | null) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    channel.port1.onmessage = (event) => {
      const data = event.data as { type?: unknown; value?: unknown } | null;
      if (data?.type === 'lifo-site-answer') done(typeof data.value === 'string' ? data.value : null);
    };
    window.parent.postMessage({ type: 'lifo-site-ask', what }, site, [channel.port2]);
  });
}
