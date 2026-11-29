// Icons for Lifo Desktop: app icons on the macOS grid (a continuous-corner tile, 824/1024 of the
// canvas, lit from the top, with an inner rim and a soft two-layer shadow), the Trash, file-type
// icons, and small stroke glyphs for toolbars and menus. Lifo's own drawings, except Firefox's,
// which is Mozilla's logo (from the Firefox build the app runs), used to name that app.
import firefoxLogo from './assets/firefox-logo.webp';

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

/** A soft shadow under artwork inside a tile. */
const shadowFilter = (id: string, dy = 1.2, sd = 1.1, op = 0.3) =>
  `<filter id="${id}" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="${dy}" stdDeviation="${sd}" flood-color="#000" flood-opacity="${op}"/></filter>`;

function gear(cx: number, cy: number, outer: number, inner: number, teeth: number): string {
  // Teeth with slanted flanks.
  const pts: [number, number][] = [];
  const n = teeth * 4;
  for (let i = 0; i < n; i++) {
    const a = (Math.PI * 2 * i) / n - Math.PI / 2 + Math.PI / n;
    const r = i % 4 === 1 || i % 4 === 2 ? outer : inner;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return 'M' + pts.map((p) => p.map((v) => v.toFixed(2)).join(' ')).join('L') + 'Z';
}


// ── Finder: a blue folder on a pale sky tile, Lifo's prompt pressed into its front. ──
const finderIcon = tile([[0, '#f4f8ff'], [1, '#cddcf3']], () => {
  const back = uid('fb'), front = uid('ff'), shade = uid('fs'), sh = uid('fd'), sheet = uid('fp');
  return `<defs>
    <linearGradient id="${back}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4aa3ff"/><stop offset="1" stop-color="#1a6fe0"/></linearGradient>
    <linearGradient id="${front}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7cc0ff"/><stop offset=".55" stop-color="#4ea5fb"/><stop offset="1" stop-color="#2f86ee"/></linearGradient>
    <linearGradient id="${sheet}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e8eef8"/></linearGradient>
    <linearGradient id="${shade}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".12" stop-color="#fff" stop-opacity="0"/></linearGradient>
    ${shadowFilter(sh, 1.1, 1.2, 0.28)}
  </defs>
  <g filter="url(#${sh})">
    <path d="M13 21.2c0-1.6 1.3-2.9 2.9-2.9h8.5c.9 0 1.7.4 2.3 1l1.9 2.1h16.5c1.6 0 2.9 1.3 2.9 2.9v20.2c0 1.6-1.3 2.9-2.9 2.9H15.9c-1.6 0-2.9-1.3-2.9-2.9z" fill="url(#${back})"/>
    <rect x="16.5" y="22.6" width="31" height="16" rx="1.6" fill="url(#${sheet})"/>
    <path d="M13 28.2c0-1.4 1.2-2.6 2.6-2.6h32.8c1.4 0 2.6 1.2 2.6 2.6v16.3c0 1.6-1.3 2.9-2.9 2.9H15.9c-1.6 0-2.9-1.3-2.9-2.9z" fill="url(#${front})"/>
    <path d="M13 28.2c0-1.4 1.2-2.6 2.6-2.6h32.8c1.4 0 2.6 1.2 2.6 2.6v16.3c0 1.6-1.3 2.9-2.9 2.9H15.9c-1.6 0-2.9-1.3-2.9-2.9z" fill="url(#${shade})"/>
  </g>
  <g fill="none" stroke-linecap="round" stroke-linejoin="round">
    <path d="M26.4 33.2l3.6 3.1-3.6 3.1M32.4 39.6h5.4" stroke="#fff" stroke-opacity=".35" stroke-width="2.3" transform="translate(0 .6)"/>
    <path d="M26.4 33.2l3.6 3.1-3.6 3.1M32.4 39.6h5.4" stroke="#1e64c8" stroke-opacity=".75" stroke-width="2.3"/>
  </g>`;
}, { sheen: 0.5, rimTop: 0.9, rimBottom: 0.18 });

// ── Examples: three project cards fanned out, the front one with a play button. ──
const examplesIcon = tile([[0, '#ff9f5a'], [0.55, '#ff6a5c'], [1, '#e8436e']], () => {
  const card = uid('ec'), sh = uid('es'), play = uid('ep');
  return `<defs>
    <linearGradient id="${card}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#f1f2f7"/></linearGradient>
    <linearGradient id="${play}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3ee07a"/><stop offset="1" stop-color="#17b052"/></linearGradient>
    ${shadowFilter(sh, 1.3, 1.3, 0.3)}
  </defs>
  <g filter="url(#${sh})">
    <g transform="rotate(-14 32 40)"><rect x="17" y="17" width="25" height="30" rx="3.2" fill="#ffe1cf"/><rect x="20" y="21" width="19" height="9" rx="1.6" fill="#ffb08a"/></g>
    <g transform="rotate(10 32 40)"><rect x="23" y="16.5" width="25" height="30" rx="3.2" fill="#fff0f3"/><rect x="26" y="20.5" width="19" height="9" rx="1.6" fill="#ff9db4"/></g>
    <rect x="19.5" y="17.5" width="25" height="31" rx="3.4" fill="url(#${card})"/>
    <rect x="22.5" y="21" width="19" height="11" rx="2" fill="#5b6cff"/>
    <path d="M22.5 26.5l5-3.5 4 3 3.5-2.2 6.5 4.2V30a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="#8f9bff"/>
    <rect x="22.5" y="35" width="12" height="1.8" rx=".9" fill="#c9ccd8"/>
    <rect x="22.5" y="39" width="8" height="1.8" rx=".9" fill="#dde0e8"/>
    <circle cx="38.5" cy="41.5" r="5" fill="url(#${play})"/>
    <path d="M37.1 39.1v4.8l3.9-2.4z" fill="#fff"/>
  </g>`;
}, { sheen: 0.22 });

// ── Terminal: a dark glass screen set in a silver bezel, with a prompt and a lit cursor. ──
const terminalIcon = tile([[0, '#f2f3f6'], [1, '#b9bdc7']], () => {
  const scr = uid('ts'), glare = uid('tg'), glow = uid('tw'), inner = uid('ti');
  return `<defs>
    <linearGradient id="${scr}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2d36"/><stop offset="1" stop-color="#0b0c10"/></linearGradient>
    <linearGradient id="${glare}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <linearGradient id="${inner}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity=".7"/></linearGradient>
    <filter id="${glow}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1"/></filter>
  </defs>
  <rect x="11.2" y="11.6" width="41.6" height="39.2" rx="5.2" fill="url(#${scr})"/>
  <rect x="11.2" y="11.6" width="41.6" height="39.2" rx="5.2" fill="none" stroke="url(#${inner})" stroke-width=".8"/>
  <g fill="none" stroke-linecap="round" stroke-linejoin="round">
    <path d="M18 24.5l6.2 5-6.2 5" stroke="#9fffb6" stroke-opacity=".55" stroke-width="3.4" filter="url(#${glow})"/>
    <path d="M18 24.5l6.2 5-6.2 5" stroke="#f4fff6" stroke-width="2.6"/>
  </g>
  <rect x="27.5" y="32.2" width="9" height="2.8" rx="1" fill="#57f08a" filter="url(#${glow})" opacity=".7"/>
  <rect x="27.5" y="32.2" width="9" height="2.8" rx="1" fill="#6dff9c"/>
  <path d="M11.2 16.8a5.2 5.2 0 0 1 5.2-5.2h31.2a5.2 5.2 0 0 1 5.2 5.2V30C40 34 24 30 11.2 38z" fill="url(#${glare})"/>`;
}, { sheen: 0.55, rimTop: 1, rimBottom: 0.2 });

// ── Code: a small editor window, tab and coloured lines, on deep indigo. ──
const codeIcon = tile([[0, '#5b6cff'], [0.6, '#3844d6'], [1, '#232aa0']], () => {
  const win = uid('cw'), sh = uid('cs'), bar = uid('cb');
  return `<defs>
    <linearGradient id="${win}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#20223a"/><stop offset="1" stop-color="#121324"/></linearGradient>
    <linearGradient id="${bar}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#34375a"/><stop offset="1" stop-color="#2a2c48"/></linearGradient>
    ${shadowFilter(sh, 1.4, 1.5, 0.4)}
  </defs>
  <g filter="url(#${sh})">
    <rect x="12" y="15" width="40" height="33" rx="4.2" fill="url(#${win})"/>
    <path d="M12 19.2a4.2 4.2 0 0 1 4.2-4.2h31.6a4.2 4.2 0 0 1 4.2 4.2v2.3H12z" fill="url(#${bar})"/>
    <circle cx="16.4" cy="18.3" r="1.05" fill="#ff5f57"/><circle cx="19.8" cy="18.3" r="1.05" fill="#febc2e"/><circle cx="23.2" cy="18.3" r="1.05" fill="#28c840"/>
  </g>
  <g stroke-linecap="round" stroke-width="2.1">
    <path d="M17 27h7" stroke="#c792ea"/><path d="M26.5 27h9" stroke="#82aaff"/>
    <path d="M20 31.5h6" stroke="#89ddff"/><path d="M28.5 31.5h12" stroke="#c3e88d"/>
    <path d="M20 36h10" stroke="#ffcb6b"/><path d="M32.5 36h5" stroke="#f78c6c"/>
    <path d="M17 40.5h4" stroke="#c792ea"/><path d="M23.5 40.5h8" stroke="#82aaff" stroke-opacity=".7"/>
  </g>
  <rect x="44.6" y="34.8" width="1.6" height="7" rx=".6" fill="#fff"/>`;
}, { sheen: 0.2 });

// ── Browser: a glossy globe with a tilted orbit, on white. ──
const browserIcon = tile([[0, '#ffffff'], [1, '#e2e6ee']], () => {
  const sphere = uid('bs'), spec = uid('bp'), sh = uid('bd'), clip = uid('bc'), ring = uid('br');
  return `<defs>
    <radialGradient id="${sphere}" cx=".36" cy=".3" r=".85"><stop offset="0" stop-color="#7fd4ff"/><stop offset=".45" stop-color="#2f8cf6"/><stop offset="1" stop-color="#1349b8"/></radialGradient>
    <radialGradient id="${spec}" cx=".35" cy=".22" r=".45"><stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
    <linearGradient id="${ring}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffb02e"/><stop offset="1" stop-color="#ff6a2b"/></linearGradient>
    <clipPath id="${clip}"><circle cx="32" cy="32.5" r="15.5"/></clipPath>
    ${shadowFilter(sh, 1.4, 1.4, 0.32)}
  </defs>
  <g transform="rotate(-18 32 32.5)"><path d="M12.5 33.5c0-3 8.7-5.6 19.5-5.6s19.5 2.6 19.5 5.6" fill="none" stroke="url(#${ring})" stroke-width="2.4" stroke-linecap="round"/></g>
  <circle cx="32" cy="32.5" r="15.5" fill="url(#${sphere})" filter="url(#${sh})"/>
  <g clip-path="url(#${clip})" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="1.1">
    <ellipse cx="32" cy="32.5" rx="6.5" ry="15.5"/>
    <ellipse cx="32" cy="32.5" rx="12.5" ry="15.5" stroke-opacity=".3"/>
    <path d="M16 32.5h32M18 24.5h28M18 40.5h28"/>
  </g>
  <circle cx="32" cy="32.5" r="15.5" fill="url(#${spec})"/>
  <g transform="rotate(-18 32 32.5)"><path d="M51.5 33.5c0 3-8.7 5.6-19.5 5.6s-19.5-2.6-19.5-5.6" fill="none" stroke="url(#${ring})" stroke-width="2.4" stroke-linecap="round"/></g>`;
}, { sheen: 0.6, rimTop: 1, rimBottom: 0.15 });

// ── TextEdit: a sheet of paper with a heading and lines, and a fountain pen. ──
const texteditIcon = tile([[0, '#fbfbfc'], [1, '#dcdee5']], () => {
  const paper = uid('tp'), sh = uid('td'), barrel = uid('tb'), nib = uid('tn');
  return `<defs>
    <linearGradient id="${paper}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#f4f4f7"/></linearGradient>
    <linearGradient id="${barrel}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#1b1c22"/><stop offset=".45" stop-color="#4a4c57"/><stop offset=".6" stop-color="#2a2b32"/><stop offset="1" stop-color="#121317"/></linearGradient>
    <linearGradient id="${nib}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b8892c"/><stop offset=".5" stop-color="#f6d77d"/><stop offset="1" stop-color="#a27520"/></linearGradient>
    ${shadowFilter(sh, 1, 1.1, 0.22)}
  </defs>
  <g filter="url(#${sh})"><rect x="15" y="11.5" width="30" height="40" rx="2.2" fill="url(#${paper})"/></g>
  <path d="M19.5 18.5h13" stroke="#30323b" stroke-width="2.6" stroke-linecap="round"/>
  <g stroke="#b9bcc8" stroke-width="1.3" stroke-linecap="round"><path d="M19.5 24.5h21M19.5 28.5h21M19.5 32.5h17M19.5 36.5h21M19.5 40.5h12"/></g>
  <g filter="url(#${sh})" transform="rotate(36 43 34)">
    <rect x="40.6" y="13" width="5.2" height="20" rx="2.2" fill="url(#${barrel})"/>
    <rect x="40.6" y="27.4" width="5.2" height="1.5" fill="#d9b25a"/>
    <path d="M40.9 33h4.6l-1.3 6.6c-.2.9-1.8.9-2 0z" fill="url(#${nib})"/>
    <path d="M43.2 34.4v4" stroke="#6b4d12" stroke-width=".5"/>
  </g>`;
}, { sheen: 0.6, rimTop: 1, rimBottom: 0.15 });

// ── Activity Monitor: a live chart with a filled area on black glass. ──
const activityIcon = tile([[0, '#2c2f38'], [1, '#0a0b0f']], () => {
  const area = uid('aa'), line = uid('al'), glow = uid('ag'), scr = uid('as');
  const path = 'M13 41l5-3 4 2 4.5-10 4.5 6 4-13 4.5 11 3.5-4 4 4 4.5-2';
  return `<defs>
    <linearGradient id="${scr}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#11141b"/><stop offset="1" stop-color="#05060a"/></linearGradient>
    <linearGradient id="${area}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3ef08a" stop-opacity=".45"/><stop offset="1" stop-color="#3ef08a" stop-opacity="0"/></linearGradient>
    <linearGradient id="${line}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2fe07a"/><stop offset=".6" stop-color="#9dff5e"/><stop offset="1" stop-color="#ffd84a"/></linearGradient>
    <filter id="${glow}" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="1.1"/></filter>
  </defs>
  <rect x="11" y="13" width="42" height="36" rx="4.5" fill="url(#${scr})" stroke="#ffffff" stroke-opacity=".08"/>
  <g stroke="#ffffff" stroke-opacity=".07" stroke-width=".8"><path d="M11 22h42M11 31h42M11 40h42M21.5 13v36M32 13v36M42.5 13v36"/></g>
  <path d="${path}V49H13z" fill="url(#${area})"/>
  <path d="${path}" fill="none" stroke="url(#${line})" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" filter="url(#${glow})" opacity=".8"/>
  <path d="${path}" fill="none" stroke="url(#${line})" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`;
}, { sheen: 0.14, rimTop: 0.3, rimBottom: 0.4 });

// ── Settings: two machined gears in brushed metal on graphite. ──
const settingsIcon = tile([[0, '#8d929c'], [1, '#4b4f58']], () => {
  const metal = uid('sm'), metal2 = uid('sn'), sh = uid('sd'), hub = uid('sh');
  return `<defs>
    <linearGradient id="${metal}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".5" stop-color="#d4d7de"/><stop offset="1" stop-color="#9ea3ad"/></linearGradient>
    <linearGradient id="${metal2}" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#f4f5f8"/><stop offset="1" stop-color="#a9adb6"/></linearGradient>
    <radialGradient id="${hub}" cx=".5" cy=".35" r=".7"><stop offset="0" stop-color="#5c616c"/><stop offset="1" stop-color="#2c2f36"/></radialGradient>
    ${shadowFilter(sh, 1.3, 1.2, 0.4)}
  </defs>
  <g filter="url(#${sh})">
    <path d="${gear(32, 32.5, 19, 15.6, 14)}" fill="url(#${metal})"/>
    <circle cx="32" cy="32.5" r="12.4" fill="#7c818c"/>
    <circle cx="32" cy="32.5" r="11.5" fill="url(#${metal2})"/>
    <circle cx="32" cy="32.5" r="5.6" fill="url(#${hub})"/>
    <circle cx="32" cy="32.5" r="5.6" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width=".6"/>
  </g>
  <g stroke="#6d717b" stroke-opacity=".45" stroke-width=".8" fill="none">${[0, 60, 120, 180, 240, 300].map((a) => `<path d="M32 26v-4.5" transform="rotate(${a} 32 32.5)"/>`).join('')}</g>`;
}, { sheen: 0.3, rimTop: 0.6, rimBottom: 0.3 });

// Firefox: Mozilla's logo itself (the release's icon), sized to sit with the tiles, with a shadow.
const firefoxIcon = (href: string) => {
  const d = uid('ffd');
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><defs><filter id="${d}" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="1.2" stdDeviation="1.3" flood-color="#000" flood-opacity=".3"/></filter></defs><image href="${href}" x="7.5" y="6.5" width="49" height="49" filter="url(#${d})"/></svg>`;
};

const aboutIcon = tile([[0, '#3a3d4a'], [1, '#121318']], `
  <path d="M19.5 24.5l9 8-9 8" fill="none" stroke="#a7f070" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="31" y="37.4" width="14" height="4.4" rx="1.8" fill="#a7f070"/>`, { sheen: 0.14, rimTop: 0.35 });

export const APP_ICONS = {
  finder: finderIcon,
  examples: examplesIcon,
  terminal: terminalIcon,
  code: codeIcon,
  browser: browserIcon,
  textedit: texteditIcon,
  activity: activityIcon,
  settings: settingsIcon,
  about: aboutIcon,
  // Mozilla's Firefox logo, as docks show it: the mark itself, no tile.
  firefox: firefoxIcon(firefoxLogo),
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
