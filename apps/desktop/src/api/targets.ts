// Parsing what people and scripts type: window targets, URLs, sizes. Pure functions, shared by
// the API and the `desktop` command, and unit-tested.

export type UrlTarget = { kind: 'box'; port: number; path: string; text: string } | { kind: 'web'; url: string };

/**
 * A URL, or null when `s` isn't one. Servers in the box: `localhost:3000/x`, `:3000`,
 * `http://127.0.0.1:3000`. Public pages: `https://…`, `http://…`, or a bare domain like
 * `example.com/path` (https is added).
 */
export function parseUrlTarget(input: string): UrlTarget | null {
  const s = input.trim();
  const box = s.match(/^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0)?:(\d{1,5})(\/.*)?$/i);
  if (box) {
    const port = Number(box[1]);
    if (port < 1 || port > 65535) return null;
    const path = box[2] || '/';
    return { kind: 'box', port, path, text: `localhost:${port}${path === '/' ? '' : path}` };
  }
  if (/^https?:\/\/[^\s/]+/i.test(s)) {
    try {
      return { kind: 'web', url: new URL(s).toString() };
    } catch {
      return null;
    }
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d{1,5})?(\/\S*)?$/i.test(s)) return { kind: 'web', url: `https://${s}` };
  return null;
}

/** "w3" for "w3" or "3"; anything else unchanged. */
export function normalizeWindowId(target: string): string {
  const t = target.trim();
  return /^\d+$/.test(t) ? `w${t}` : t;
}

/** "800x600" or "800×600" → { width, height }; null when it isn't a size. */
export function parseSize(s: string): { width: number; height: number } | null {
  const m = s.trim().match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}

/** An integer pixel value ("120", "-40"); null otherwise. */
export function parsePixels(s: string | undefined): number | null {
  if (s === undefined || !/^-?\d+(\.\d+)?$/.test(s.trim())) return null;
  return Math.round(Number(s));
}

/** App ids: lowercase letters, digits, - and _, starting with a letter. */
export const APP_ID = /^[a-z][a-z0-9_-]{0,39}$/;

/** Ids an app can't take: they mean something else as a window target or in the Dock. */
export function reservedAppId(id: string): boolean {
  return /^w\d+$/.test(id) || ['focused', 'trash', 'desktop'].includes(id);
}
