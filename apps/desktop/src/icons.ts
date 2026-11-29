// Icons for Lifo Desktop: app tiles in the macOS shape (a squircle with a soft shadow, layered
// gradients and a lit edge), file-type icons, and small stroke glyphs for toolbars and menus.
// Lifo's own drawings, except Firefox's, which is Mozilla's logo (from the Firefox build the app
// runs), used to name that app.
import firefoxLogo from './assets/firefox-logo.webp';

let gid = 0;
const uid = (p: string) => `${p}${++gid}`;

/** The macOS app-icon outline (a superellipse) inside a 64x64 box, with room for the shadow. */
const SQUIRCLE = 'M32 4.5c17.6 0 22.6 0 25.2 2.6S60 14.4 60 32s0 22.6-2.6 25.2S49.6 60 32 60s-22.6 0-25.2-2.6S4 49.6 4 32s0-22.6 2.6-25.2S14.4 4.5 32 4.5z';

function tile(bg: [string, string], glyph: string | ((ids: { clip: string }) => string), opts: { ring?: string; sheen?: number } = {}): string {
  const fill = uid('f');
  const sheen = uid('s');
  const shadow = uid('d');
  const clip = uid('c');
  const body = typeof glyph === 'function' ? glyph({ clip }) : glyph;
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="${fill}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg[0]}"/><stop offset="1" stop-color="${bg[1]}"/></linearGradient>
    <radialGradient id="${sheen}" cx=".5" cy="0" r=".9"><stop offset="0" stop-color="#fff" stop-opacity="${opts.sheen ?? 0.22}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
    <filter id="${shadow}" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="1.2" stdDeviation="1.3" flood-color="#000" flood-opacity=".35"/></filter>
    <clipPath id="${clip}"><path d="${SQUIRCLE}"/></clipPath>
  </defs>
  <g filter="url(#${shadow})"><path d="${SQUIRCLE}" fill="url(#${fill})"/></g>
  <g clip-path="url(#${clip})">${body}</g>
  <path d="${SQUIRCLE}" fill="url(#${sheen})"/>
  <path d="${SQUIRCLE}" fill="none" stroke="${opts.ring ?? 'rgba(255,255,255,.22)'}" stroke-width=".8"/>
</svg>`;
}

/** A gear's outline: `teeth` teeth around (cx, cy). */
function gear(cx: number, cy: number, outer: number, inner: number, teeth: number): string {
  const pts: string[] = [];
  for (let i = 0; i < teeth * 4; i++) {
    const a = (Math.PI * 2 * i) / (teeth * 4) - Math.PI / 2;
    const r = i % 4 === 0 || i % 4 === 1 ? outer : inner;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
}

export const APP_ICONS = {
  // Files: a folder, front panel lifted off the back one.
  finder: tile(['#6ab8ff', '#1f6cf0'], () => {
    const back = uid('fb');
    const front = uid('ff');
    return `<defs>
      <linearGradient id="${back}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9ecff"/><stop offset="1" stop-color="#a9cdfb"/></linearGradient>
      <linearGradient id="${front}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e3efff"/></linearGradient>
    </defs>
    <path d="M14 21.5a3.5 3.5 0 0 1 3.5-3.5h8.6c1 0 1.9.4 2.6 1.1l2.3 2.4h15.5a3.5 3.5 0 0 1 3.5 3.5V44a3.5 3.5 0 0 1-3.5 3.5h-29A3.5 3.5 0 0 1 14 44z" fill="url(#${back})"/>
    <path d="M14 28.5a3 3 0 0 1 3-3h30a3 3 0 0 1 3 3V44a3.5 3.5 0 0 1-3.5 3.5h-29A3.5 3.5 0 0 1 14 44z" fill="url(#${front})" stroke="#ffffff" stroke-opacity=".7" stroke-width=".6"/>
    <path d="M14 47c0 2 1.6 3 3.5 3h29c1.9 0 3.5-1 3.5-3" fill="none" stroke="#0b3fa8" stroke-opacity=".25" stroke-width="1.2"/>
    <path d="M25 34.5l4 3-4 3M32 40.5h7" fill="none" stroke="#2a6fe8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }),
  // Terminal: a dark screen in a bezel, with a prompt.
  terminal: tile(['#4a4d58', '#16171c'], `
    <rect x="11" y="13" width="42" height="38" rx="5" fill="#0c0d11" stroke="#000" stroke-opacity=".6"/>
    <rect x="11" y="13" width="42" height="7" rx="5" fill="#2a2c33"/>
    <rect x="11" y="17" width="42" height="3" fill="#2a2c33"/>
    <circle cx="16" cy="16.5" r="1.3" fill="#ff5f57"/><circle cx="20" cy="16.5" r="1.3" fill="#febc2e"/><circle cx="24" cy="16.5" r="1.3" fill="#28c840"/>
    <path d="M17.5 28l6 5-6 5" fill="none" stroke="#f2f2f2" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M27 40h10" stroke="#f2f2f2" stroke-width="2.6" stroke-linecap="round"/>`, { ring: 'rgba(255,255,255,.14)', sheen: 0.12 }),
  // TextEdit: a page with a folded corner and a fountain pen.
  textedit: tile(['#f4f4f6', '#d7d8de'], () => {
    const page = uid('tp');
    const pen = uid('tn');
    return `<defs>
      <linearGradient id="${page}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#f1f1f4"/></linearGradient>
      <linearGradient id="${pen}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#3a3a40"/><stop offset=".5" stop-color="#6b6b74"/><stop offset="1" stop-color="#2a2a2e"/></linearGradient>
    </defs>
    <path d="M18 11h21l8 8v32a2.5 2.5 0 0 1-2.5 2.5h-26.5a2.5 2.5 0 0 1-2.5-2.5V13.5A2.5 2.5 0 0 1 18 11z" fill="url(#${page})" stroke="#c6c7cf" stroke-width=".8"/>
    <path d="M39 11v6.5a1.5 1.5 0 0 0 1.5 1.5H47" fill="#e6e7ec" stroke="#c6c7cf" stroke-width=".8"/>
    <path d="M21.5 24h15M21.5 29h20M21.5 34h17M21.5 39h12" stroke="#a6a9b6" stroke-width="1.6" stroke-linecap="round"/>
    <g transform="rotate(40 41 38)">
      <rect x="38.6" y="22" width="5" height="19" rx="1.6" fill="url(#${pen})"/>
      <rect x="38.6" y="26" width="5" height="1.4" fill="#d4af37"/>
      <path d="M38.8 41h4.6l-2.3 6z" fill="#d4af37" stroke="#a8862a" stroke-width=".5"/>
    </g>`;
  }, { ring: 'rgba(0,0,0,.10)', sheen: 0.4 }),
  // Browser: a globe with a lit side.
  browser: tile(['#46c6ff', '#1660e8'], () => {
    const globe = uid('bg');
    return `<defs><radialGradient id="${globe}" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#cfe6ff"/></radialGradient></defs>
    <circle cx="32" cy="32" r="18" fill="url(#${globe})"/>
    <g fill="none" stroke="#1d67e6" stroke-width="1.7" stroke-opacity=".9">
      <circle cx="32" cy="32" r="18"/>
      <ellipse cx="32" cy="32" rx="7.5" ry="18"/>
      <path d="M14 32h36M16.4 23h31.2M16.4 41h31.2"/>
    </g>`;
  }),
  // Activity: a live chart on a dark panel.
  activity: tile(['#2b2f3a', '#090b10'], `
    <rect x="11" y="15" width="42" height="34" rx="4" fill="#05070b" stroke="#2a3140"/>
    <path d="M11 26h42M11 37h42M25 15v34M39 15v34" stroke="#1b2230" stroke-width="1"/>
    <path d="M14 38h7l4-12 6 17 5-13 3 6h9" fill="none" stroke="#3ef07a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M14 38h7l4-12 6 17 5-13 3 6h9" fill="none" stroke="#3ef07a" stroke-opacity=".25" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`, { ring: 'rgba(255,255,255,.12)', sheen: 0.1 }),
  // Settings: a machined gear.
  settings: tile(['#c9cbd2', '#7d808b'], () => {
    const metal = uid('sm');
    return `<defs><linearGradient id="${metal}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f5f7"/><stop offset="1" stop-color="#9da1ac"/></linearGradient></defs>
    <path d="${gear(32, 32, 19, 15.5, 12)}" fill="url(#${metal})" stroke="#5d606a" stroke-width=".8" stroke-linejoin="round"/>
    <circle cx="32" cy="32" r="10.5" fill="#6c707b"/>
    <circle cx="32" cy="32" r="7.5" fill="url(#${metal})" stroke="#5d606a" stroke-width=".8"/>
    <circle cx="32" cy="32" r="3" fill="#4a4d56"/>`;
  }, { ring: 'rgba(255,255,255,.35)', sheen: 0.3 }),
  about: tile(['#2a2c36', '#0d0e13'], `
    <path d="M19 24l9 8-9 8" fill="none" stroke="#9ece6a" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="31" y="37" width="14" height="4.6" rx="2" fill="#9ece6a"/>`, { ring: 'rgba(255,255,255,.14)', sheen: 0.12 }),
  // Mozilla's Firefox logo, as docks show it: the mark itself, no tile.
  firefox: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><image href="${firefoxLogo}" x="4" y="4" width="56" height="56"/></svg>`,
  examples: tile(['#ffb347', '#ff5e62'], `
    <rect x="14" y="16" width="16" height="14" rx="3" fill="#fff"/><rect x="34" y="16" width="16" height="14" rx="3" fill="#fff" fill-opacity=".85"/>
    <rect x="14" y="34" width="16" height="14" rx="3" fill="#fff" fill-opacity=".85"/><rect x="34" y="34" width="16" height="14" rx="3" fill="#fff"/>`),
  code: tile(['#4f8cff', '#1d3fb8'], `
    <path d="M24 22l-9 10 9 10M40 22l9 10-9 10" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`),
  panel: tile(['#7b8798', '#3b4556'], `
    <rect x="13" y="15" width="38" height="34" rx="4" fill="#fff" fill-opacity=".96"/>
    <path d="M13 23h38" stroke="#3b4556" stroke-opacity=".3" stroke-width="1.6"/>
    <path d="M19 30h18M19 36h24M19 42h12" stroke="#7b8798" stroke-width="2.2" stroke-linecap="round"/>`),
  preview: tile(['#f58fd0', '#7c3aed'], `
    <rect x="14" y="16" width="36" height="32" rx="4" fill="#fff" fill-opacity=".96"/>
    <circle cx="24.5" cy="26.5" r="4" fill="#f59e0b"/>
    <path d="M16 46l11-11 7 7 5-5 10 9z" fill="#7c3aed" fill-opacity=".85"/>`),
};

const LETTER_COLORS: [string, string][] = [
  ['#60a5fa', '#2563eb'],
  ['#34d399', '#059669'],
  ['#f472b6', '#db2777'],
  ['#fbbf24', '#d97706'],
  ['#a78bfa', '#7c3aed'],
  ['#f87171', '#dc2626'],
  ['#2dd4bf', '#0d9488'],
];

/** A tile with one or two characters (initials or an emoji), colored by `seed`. */
export function letterIcon(text: string, seed = text): string {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  const label = [...text].slice(0, 2).join('').replace(/[&<>"']/g, '');
  const size = [...label].length > 1 ? 24 : 30;
  return tile(LETTER_COLORS[hash % LETTER_COLORS.length], `
    <text x="32" y="33" font-family="system-ui, sans-serif" font-size="${size}" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central">${label}</text>`);
}

/**
 * An app icon from what an embedder or script gave: SVG markup as is, an image URL in an <img>,
 * anything else (an emoji, initials) on a letter tile. No icon: the name's first letter.
 */
export function iconFrom(icon: string | undefined, name: string): string {
  const s = icon?.trim() ?? '';
  if (s.startsWith('<svg')) return s;
  if (/^(https?:\/\/|data:image\/|\/)/.test(s)) return `<img src="${s.replace(/["<>]/g, encodeURIComponent)}" alt="" draggable="false">`;
  return letterIcon(s || name.trim().charAt(0).toUpperCase() || '?', name);
}

export function trashIcon(full: boolean): string {
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="tb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eef0f4" stop-opacity=".9"/><stop offset="1" stop-color="#b8bdc8" stop-opacity=".85"/></linearGradient></defs>
  ${full ? '<path d="M20 15c6-6 18-5 24 1l-3 4H22z" fill="#fff" stroke="#9aa0ad"/><path d="M24 13l8-4 9 5" fill="none" stroke="#9aa0ad"/>' : ''}
  <path d="M15 16h34l-3 40a4 4 0 0 1-4 4H22a4 4 0 0 1-4-4z" fill="url(#tb)" stroke="rgba(255,255,255,.7)"/>
  <ellipse cx="32" cy="16" rx="17" ry="3" fill="#dfe2e8" stroke="#a5abb7"/>
  <path d="M24 24l1.5 30M32 24v30M40 24l-1.5 30" stroke="#8b919e" stroke-width="1.6" stroke-linecap="round"/>
</svg>`;
}

export const FOLDER_ICON = `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="fb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7cb7ff"/><stop offset="1" stop-color="#3b82f6"/></linearGradient></defs>
  <path d="M6 16a4 4 0 0 1 4-4h14l5 5h25a4 4 0 0 1 4 4v4H6z" fill="#5a9cf5"/>
  <path d="M6 22a3 3 0 0 1 3-3h46a3 3 0 0 1 3 3v28a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4z" fill="url(#fb)"/>
  <path d="M6 23h52" stroke="#fff" stroke-opacity=".35"/>
</svg>`;

export const DISK_ICON = `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="dk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e5e7eb"/><stop offset="1" stop-color="#9ca3af"/></linearGradient></defs>
  <rect x="6" y="20" width="52" height="26" rx="5" fill="url(#dk)" stroke="#6b7280"/>
  <rect x="10" y="38" width="44" height="4" rx="2" fill="#6b7280" fill-opacity=".35"/>
  <circle cx="50" cy="28" r="2" fill="#22c55e"/>
  <path d="M14 26l4 3-4 3" fill="none" stroke="#1a1b26" stroke-width="2" stroke-linecap="round"/>
</svg>`;

const FILE_COLORS: Record<string, string> = {
  js: '#eab308', mjs: '#eab308', cjs: '#eab308', ts: '#3b82f6', tsx: '#3b82f6', jsx: '#06b6d4',
  json: '#a3a3a3', md: '#8b5cf6', txt: '#9ca3af', html: '#f97316', css: '#0ea5e9', py: '#22c55e',
  sh: '#10b981', png: '#ec4899', jpg: '#ec4899', jpeg: '#ec4899', gif: '#ec4899', svg: '#f43f5e',
  gz: '#78716c', tar: '#78716c', zip: '#78716c', lock: '#78716c',
};

/** A file type's colour (the label on its icon), for small dots in lists. */
export function fileGlyphColor(name: string): string {
  const base = name.split('/').pop() ?? name;
  const ext = base.includes('.') ? base.split('.').pop()!.toLowerCase() : '';
  return FILE_COLORS[ext] ?? '#9ca3af';
}

export function fileIcon(name: string): string {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const color = FILE_COLORS[ext] ?? '#9ca3af';
  const label = ext.slice(0, 4).toUpperCase();
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <path d="M14 6h25l13 13v37a3 3 0 0 1-3 3H14a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z" fill="#fafafa" stroke="#c4c4cc"/>
  <path d="M39 6v10a3 3 0 0 0 3 3h10" fill="#e4e4ea" stroke="#c4c4cc"/>
  ${label ? `<rect x="11" y="38" width="${Math.max(22, label.length * 9 + 8)}" height="13" rx="3" fill="${color}"/><text x="${11 + Math.max(22, label.length * 9 + 8) / 2}" y="48" font-family="system-ui, sans-serif" font-size="9" font-weight="700" fill="#fff" text-anchor="middle">${label}</text>` : '<path d="M19 26h26M19 32h26M19 38h18" stroke="#c4c4cc" stroke-width="2" stroke-linecap="round"/>'}
</svg>`;
}

/** The Lifo mark as a menu-bar glyph: a prompt chevron and cursor, in currentColor. */
export const LIFO_MARK = `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M5 7l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><rect x="12" y="15" width="8" height="3" rx="1.2" fill="currentColor"/></svg>`;

// Small stroke glyphs (24×24, currentColor).
const g = (d: string, extra = '') =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">${d}${extra}</svg>`;

export const GLYPHS = {
  back: g('<path d="M15 18l-6-6 6-6"/>'),
  forward: g('<path d="M9 18l6-6-6-6"/>'),
  reload: g('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'),
  grid: g('<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>'),
  list: g('<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>'),
  search: g('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>'),
  plus: g('<path d="M12 5v14M5 12h14"/>'),
  folderPlus: g('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6M9 13h6"/>'),
  folder: g('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  home: g('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>'),
  desktop: g('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  doc: g('<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>'),
  download: g('<path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/>'),
  code: g('<path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/>'),
  drive: g('<rect x="3" y="7" width="18" height="10" rx="2"/><circle cx="17" cy="12" r="1"/>'),
  clock: g('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  trash: g('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
  server: g('<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>'),
  globe: g('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  terminal: g('<path d="M5 8l4 4-4 4M12 16h7"/>'),
  sun: g('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: g('<path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z"/>'),
  network: g('<path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r="1"/><path d="M1.5 9a15 15 0 0 1 21 0"/>'),
  x: g('<path d="M6 6l12 12M18 6L6 18"/>'),
  stop: g('<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>'),
  info: g('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>'),
  palette: g('<circle cx="12" cy="12" r="9"/><circle cx="8" cy="10" r="1.3"/><circle cx="12" cy="7.5" r="1.3"/><circle cx="16" cy="10" r="1.3"/><path d="M12 21a3 3 0 0 1 0-6h2"/>'),
  image: g('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/>'),
  dock: g('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M6 16h12"/>'),
  keyboard: g('<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>'),
  cpu: g('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>'),
  memory: g('<rect x="3" y="7" width="18" height="10" rx="1"/><path d="M7 7v10M11 7v10M15 7v10M3 17l-1 3M21 17l1 3"/>'),
  missionControl: g('<rect x="3" y="4" width="8" height="7" rx="1"/><rect x="13" y="4" width="8" height="7" rx="1"/><rect x="3" y="13" width="8" height="7" rx="1"/><rect x="13" y="13" width="8" height="7" rx="1"/>'),
  save: g('<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v5h7V3M8 21v-7h8v7"/>'),
  open: g('<path d="M4 20V5a2 2 0 0 1 2-2h5l2 2h5a2 2 0 0 1 2 2v2"/><path d="M4 20l3-9h15l-3 9z"/>'),
  minusSm: g('<path d="M6 12h12"/>'),
  play: g('<path d="M7 4l12 8-12 8z"/>'),
};
