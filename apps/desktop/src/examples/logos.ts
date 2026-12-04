// Logos for the example cards: small marks for each stack, drawn for the desktop (64x64, each on
// its own rounded tile). Lifo's drawings in the frameworks' colors, not the projects' artwork.

let n = 0;
const id = (p: string) => `ex-${p}-${++n}`;

function tile(top: string, bottom: string, body: string, ring = 'rgba(255,255,255,.12)'): string {
  const g = id('bg');
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>
  <rect x="1" y="1" width="62" height="62" rx="15" fill="url(#${g})"/>
  ${body}
  <rect x="1.5" y="1.5" width="61" height="61" rx="14.5" fill="none" stroke="${ring}"/>
</svg>`;
}

const atom = (cx: number, cy: number, s: number, color: string) => `
  <g transform="translate(${cx} ${cy}) scale(${s})" fill="none" stroke="${color}" stroke-width="2.4">
    <ellipse rx="21" ry="8"/>
    <ellipse rx="21" ry="8" transform="rotate(60)"/>
    <ellipse rx="21" ry="8" transform="rotate(120)"/>
    <circle r="4" fill="${color}" stroke="none"/>
  </g>`;

/** Expo's chevron, roughly: an arch with a thick crown. */
const expoMark = (fill: string, dx = 0, dy = 0, s = 1) => `
  <g transform="translate(${dx} ${dy}) scale(${s})">
    <path d="M32 15.5c1.3 0 2.3.7 3.1 2l13.6 24.6c.9 1.7.4 3.4-1.1 4.2-1.4.8-3 .3-4-1.2L32.6 27.4c-.3-.5-.9-.5-1.2 0L20.4 45.1c-1 1.5-2.6 2-4 1.2-1.5-.8-2-2.5-1.1-4.2L28.9 17.5c.8-1.3 1.8-2 3.1-2z" fill="${fill}"/>
  </g>`;

const bolt = (gradId: string) =>
  `<path d="M35.6 9.5 15.8 36.4c-.9 1.2 0 2.9 1.5 2.9H31l-2.4 15.2c-.2 1.2 1.3 1.8 2 .8l19.8-26.9c.9-1.2 0-2.9-1.5-2.9H35.2l2.4-15.2c.2-1.2-1.3-1.8-2-.8z" fill="url(#${gradId})"/>`;

const boltGradient = (gid: string) =>
  `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3ecf8e"/><stop offset="1" stop-color="#1f8f5f"/></linearGradient></defs>`;

export const EXAMPLE_LOGOS = {
  react: tile('#262b37', '#14171f', atom(32, 32, 1, '#61dafb')),

  reactTs: tile(
    '#262b37',
    '#14171f',
    `${atom(28, 28, 0.82, '#61dafb')}
    <rect x="37" y="37" width="21" height="21" rx="4" fill="#3178c6"/>
    <text x="55.5" y="54.5" font-family="system-ui, sans-serif" font-size="11" font-weight="800" fill="#fff" text-anchor="end">TS</text>`,
  ),

  next: (() => {
    const fade = id('nf');
    const fade2 = id('nf2');
    return tile(
      '#1b1b1b',
      '#000',
      `<defs>
        <linearGradient id="${fade}" x1="0" y1="0" x2="1" y2="1"><stop offset=".3" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
        <linearGradient id="${fade2}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
      </defs>
      <circle cx="32" cy="32" r="21" fill="#000" stroke="#fff" stroke-opacity=".22"/>
      <path d="M24 22h3.6v20H24z" fill="#fff"/>
      <path d="M24.6 22h3.6l17 23.5-3 2.2z" fill="url(#${fade})"/>
      <path d="M36.4 22H40v14h-3.6z" fill="url(#${fade2})"/>`,
      'rgba(255,255,255,.14)',
    );
  })(),

  tanstack: (() => {
    const sky = id('ts');
    const clip = id('tc');
    return tile(
      '#1e293b',
      '#0b1120',
      `<defs>
        <linearGradient id="${sky}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fcd34d"/><stop offset=".55" stop-color="#fb923c"/><stop offset="1" stop-color="#0ea5e9"/></linearGradient>
        <clipPath id="${clip}"><circle cx="32" cy="32" r="21"/></clipPath>
      </defs>
      <circle cx="32" cy="32" r="21" fill="url(#${sky})"/>
      <g clip-path="url(#${clip})">
        <path d="M8 46c8-3 16-4 24-4s16 1 24 4v14H8z" fill="#0369a1"/>
        <ellipse cx="34" cy="45" rx="14" ry="4" fill="#fde68a"/>
        <path d="M33.5 44c-.8-7 .2-13 3-18" fill="none" stroke="#7c2d12" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M36.5 26c-4-3-9-3-12 0 3-.6 6 0 8 1.4M36.5 26c3.5-3.4 8.5-3.6 11.5-.6-3-.4-6 .3-8 1.8M36.5 26c-1-4 1-7.5 4.5-9-1.6 2.4-2 5-1.6 7.6M36.5 26c-3.4-1.6-5-4.6-4.4-8.2 1 2.6 2.8 4.5 5 5.4" fill="none" stroke="#15803d" stroke-width="2.6" stroke-linecap="round"/>
      </g>
      <circle cx="32" cy="32" r="21" fill="none" stroke="#fff" stroke-opacity=".25"/>`,
    );
  })(),

  express: tile(
    '#2b2b2b',
    '#121212',
    `<text x="32" y="40.5" font-family="'Helvetica Neue', system-ui, sans-serif" font-size="27" font-weight="300" letter-spacing="-1" fill="#f5f5f5" text-anchor="middle">ex</text>
    <circle cx="47.5" cy="40" r="2.4" fill="#83cd29"/>`,
  ),

  postgres: (() => {
    const g = id('pg');
    return tile(
      '#4f8cc9',
      '#2a5a8b',
      `<defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dbe8f6"/></linearGradient></defs>
      <path d="M17 19c0-3.3 6.7-6 15-6s15 2.7 15 6v26c0 3.3-6.7 6-15 6s-15-2.7-15-6z" fill="url(#${g})"/>
      <ellipse cx="32" cy="19" rx="15" ry="6" fill="#fff"/>
      <path d="M17 28c0 3.3 6.7 6 15 6s15-2.7 15-6M17 37c0 3.3 6.7 6 15 6s15-2.7 15-6" fill="none" stroke="#2a5a8b" stroke-opacity=".45" stroke-width="1.6"/>
      <ellipse cx="32" cy="19" rx="15" ry="6" fill="none" stroke="#2a5a8b" stroke-opacity=".35" stroke-width="1.2"/>`,
    );
  })(),

  supabase: (() => {
    const g = id('sb');
    return tile('#262626', '#111', `${boltGradient(g)}${bolt(g)}`);
  })(),

  news: tile(
    '#6d6af5',
    '#4338ca',
    `<text x="27" y="45" font-family="system-ui, sans-serif" font-size="32" font-weight="800" fill="#fff" text-anchor="middle">L</text>
    <path d="M45 19.5l7 9.5h-14z" fill="#fdba74"/>
    <path d="M38 36h14M38 42h10" stroke="#fff" stroke-opacity=".7" stroke-width="2.6" stroke-linecap="round"/>`,
  ),

  expo: tile('#ffffff', '#ececf1', expoMark('#0b0c1a'), 'rgba(0,0,0,.08)'),

  expoRouter: tile(
    '#ffffff',
    '#ececf1',
    `${expoMark('#0b0c1a', -3, -3)}
    <circle cx="48" cy="48" r="10" fill="#4f6cf7"/>
    <path d="M44 52v-3.5a3 3 0 0 1 3-3h5M49.5 43l2.8 2.5-2.8 2.5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    'rgba(0,0,0,.08)',
  ),

  expoSupabase: (() => {
    const g = id('esb');
    return tile(
      '#ffffff',
      '#ececf1',
      `${expoMark('#0b0c1a', -3, -3)}
      <circle cx="48" cy="48" r="10.5" fill="#1c1c1c"/>
      <g transform="translate(36.8 37) scale(.34)">${boltGradient(g)}${bolt(g)}</g>`,
      'rgba(0,0,0,.08)',
    );
  })(),
};
