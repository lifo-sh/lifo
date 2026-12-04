// Icons for Lifo Desktop. The app icons are files in the app packages (apps/<id>/icon.svg), drawn
// on the macOS grid: a continuous-corner tile at 824/1024 of the canvas, lit from the top, with an
// inner rim and a soft two-layer shadow. Here: the tile for generated icons (initials, panels),
// the Trash, file-type icons and small stroke glyphs. Lifo's own drawings, except Firefox's icon,
// Mozilla's logo (from the Firefox build the app runs), used to name that app.
import firefoxLogo from './apps/firefox/icon.webp';
import { rasterIcon } from './apps/manifest';

let gid = 0;
const uid = (p: string) => `${p}${++gid}`;

// The macOS icon grid: an 824/1024 body (51.5 of 64) centred, a little high for the shadow.
const X0 = 6.25, Y0 = 5.5, S = 51.5, R = 11.6;
// A continuous-corner rounded square (superellipse-ish): cubic corners that start earlier than a circle.
function squircle(x = X0, y = Y0, s = S, r = R) {
  const k = r * 1.28; // where the curve starts
  const c = r * 0.38; // control point pull (smaller = tighter)
  const x1 = x + s, y1 = y + s;
  return `M${x + k} ${y}H${x1 - k}C${x1 - c} ${y} ${x1} ${y + c} ${x1} ${y + k}V${y1 - k}C${x1} ${y1 - c} ${x1 - c} ${y1} ${x1 - k} ${y1}H${x + k}C${x + c} ${y1} ${x} ${y1 - c} ${x} ${y1 - k}V${y + k}C${x} ${y + c} ${x + c} ${y} ${x + k} ${y}Z`;
}
const SQ = squircle();

/**
 * A tile: the body's gradient (top to bottom), a soft top-lit sheen, an inner rim (light at the
 * top, dark at the bottom) and a two-layer drop shadow, with `art` clipped to the body.
 */
function tile(stops: [number, string][], art: string | ((ids: { clip: string }) => string), o: { sheen?: number; rimTop?: number; rimBottom?: number } = {}): string {
  const f = uid('f'), sh = uid('s'), d = uid('d'), c = uid('c'), rim = uid('r');
  const art_ = typeof art === 'function' ? art({ clip: c }) : art;
  const grad = stops.map(([off, col]) => `<stop offset="${off}" stop-color="${col}"/>`).join('');
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="${f}" x1="0" y1="0" x2="0" y2="1">${grad}</linearGradient>
    <linearGradient id="${sh}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="${o.sheen ?? 0.18}"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <linearGradient id="${rim}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="${o.rimTop ?? 0.45}"/><stop offset=".25" stop-color="#fff" stop-opacity="0"/><stop offset=".8" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="${o.rimBottom ?? 0.25}"/></linearGradient>
    <filter id="${d}" x="-25%" y="-25%" width="150%" height="160%">
      <feDropShadow dx="0" dy=".5" stdDeviation=".45" flood-color="#000" flood-opacity=".28"/>
      <feDropShadow dx="0" dy="1.6" stdDeviation="1.6" flood-color="#000" flood-opacity=".22"/>
    </filter>
    <clipPath id="${c}"><path d="${SQ}"/></clipPath>
  </defs>
  <path d="${SQ}" fill="url(#${f})" filter="url(#${d})"/>
  <g clip-path="url(#${c})">${art_}<path d="${SQ}" fill="url(#${sh})"/></g>
  <path d="${squircle(X0 + 0.35, Y0 + 0.35, S - 0.7, R - 0.3)}" fill="none" stroke="url(#${rim})" stroke-width=".7"/>
</svg>`;
}

// The app icons are the icon files in the app packages (apps/<id>/icon.svg; Firefox's is
// Mozilla's logo, a WebP).
const PACKAGE_ICONS = import.meta.glob('./apps/*/icon.svg', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
const appIcon = (id: string) => PACKAGE_ICONS[`./apps/${id}/icon.svg`] ?? '';

export const APP_ICONS = {
  finder: appIcon('finder'),
  examples: appIcon('examples'),
  terminal: appIcon('terminal'),
  code: appIcon('code'),
  browser: appIcon('browser'),
  textedit: appIcon('textedit'),
  activity: appIcon('activity'),
  settings: appIcon('settings'),
  about: appIcon('about'),
  firefox: rasterIcon(firefoxLogo),
  panel: tile([[0, '#8a96a8'], [1, '#3b4556']], `
    <rect x="14" y="15.5" width="36" height="32" rx="4" fill="#fff" fill-opacity=".96"/>
    <path d="M14 23h36" stroke="#3b4556" stroke-opacity=".3" stroke-width="1.6"/>
    <path d="M19.5 30h18M19.5 35.5h24M19.5 41h12" stroke="#7b8798" stroke-width="2.2" stroke-linecap="round"/>`),
  preview: tile([[0, '#f58fd0'], [1, '#7c3aed']], `
    <rect x="14.5" y="16.5" width="35" height="31" rx="4" fill="#fff" fill-opacity=".96"/>
    <circle cx="24.5" cy="26.5" r="4" fill="#f59e0b"/>
    <path d="M16.5 45.5l10.5-10.5 7 7 5-5 9.5 8.5z" fill="#7c3aed" fill-opacity=".85"/>`),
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
  const [a, b] = LETTER_COLORS[hash % LETTER_COLORS.length];
  return tile([[0, a], [1, b]], `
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

// ── Trash: a translucent ribbed bin, crumpled paper when full. ──
export function trashIcon(full: boolean): string {
  const body = uid('tb'), rim = uid('tr'), glass = uid('tg'), sh = uid('td'), paper = uid('tp'), inside = uid('ti');
  const ribs = [-10.5, -6.3, -2.1, 2.1, 6.3, 10.5].map((dx) => `<path d="M${32 + dx} 21.6L${32 + dx * 0.8} 54.6"/>`).join('');
  const bin = 'M17.2 19.6h29.6l-3.2 33.6c-.2 2-1.9 3.5-3.9 3.5H24.3c-2 0-3.7-1.5-3.9-3.5z';
  const crumple = (x: number, y: number, s: number, r: number) => `<g transform="translate(${x} ${y}) rotate(${r}) scale(${s})"><path d="M-6-1.5c1-3.5 4.5-5 7.5-3.5 2.5-1 5.5 1 5 4 2 1.5 1 5-1.5 5.5-1.5 2.5-5.5 2.5-7 .5-3 .5-5.5-2.5-4-6.5z" fill="url(#${paper})" stroke="#9aa1ae" stroke-width=".5"/><path d="M-3-2.5l2.5 2 2-2.5M1 1l2.5 1.5M-4 1.5l2.5-1" fill="none" stroke="#a8afbb" stroke-width=".55" stroke-linecap="round"/></g>`;
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="${body}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b9bfca" stop-opacity=".85"/><stop offset=".28" stop-color="#f4f6f9" stop-opacity=".92"/><stop offset=".55" stop-color="#dde1e8" stop-opacity=".88"/><stop offset="1" stop-color="#9aa1ad" stop-opacity=".88"/></linearGradient>
    <linearGradient id="${rim}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fdfdfe"/><stop offset="1" stop-color="#a9afba"/></linearGradient>
    <linearGradient id="${inside}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6f7684"/><stop offset="1" stop-color="#9ba2ae"/></linearGradient>
    <linearGradient id="${glass}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".12"/></linearGradient>
    <linearGradient id="${paper}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfe3ea"/></linearGradient>
    <filter id="${sh}" x="-25%" y="-20%" width="150%" height="150%"><feDropShadow dx="0" dy="1.2" stdDeviation="1.3" flood-color="#000" flood-opacity=".32"/></filter>
  </defs>
  <g filter="url(#${sh})">
    ${full ? crumple(26.5, 17.5, 1.05, -12) + crumple(37, 16.2, 0.95, 18) + crumple(31.5, 13.2, 0.8, 4) : ''}
    <path d="${bin}" fill="url(#${body})"/>
    <g stroke="#6c7381" stroke-opacity=".6" stroke-width="1.15" stroke-linecap="round">${ribs}</g>
    <path d="${bin}" fill="url(#${glass})"/>
    <path d="${bin}" fill="none" stroke="#5f6674" stroke-opacity=".35" stroke-width=".6"/>
    <path d="M21.5 22.5l2.6 29.5" stroke="#fff" stroke-opacity=".7" stroke-width="1.2" stroke-linecap="round"/>
    <ellipse cx="32" cy="19.6" rx="15.8" ry="3.2" fill="url(#${rim})"/>
    <ellipse cx="32" cy="19.7" rx="13.6" ry="2.2" fill="url(#${inside})"/>
    <ellipse cx="32" cy="19.6" rx="15.8" ry="3.2" fill="none" stroke="#5f6674" stroke-opacity=".35" stroke-width=".5"/>
  </g>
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
