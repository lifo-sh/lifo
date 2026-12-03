import { describe, it, expect } from 'vitest';
import {
  buildEditorHeadBlock,
  extractTailwindConfig,
  loadTailwindConfigModules,
  projectTailwindVersion,
} from '../../src/commands/system/browser-metro.js';

/**
 * extractTailwindConfig finds the balanced `module.exports = {...}` block by
 * scanning characters and tracking quote state, then evals it and inlines
 * `theme.extend` into the Tailwind CDN config for the preview.
 *
 * The regression pinned here: the scanner tracked quotes but not comments, so
 * an apostrophe inside a comment ("the source's fonts") opened a phantom
 * string, quote parity flipped for the rest of the file, the closing brace was
 * never found, and the ENTIRE theme was silently dropped. Every CSS-variable
 * class (bg-background etc.) then emitted no CSS and the preview rendered as
 * an unthemed white page while the device rendered the real design.
 */

const FALLBACK = 'tailwind.config={darkMode:"class"}';

describe('extractTailwindConfig — comment handling', () => {
  // The exact shape that broke the APEX.AI project preview.
  it('survives an apostrophe in a line comment', () => {
    const config = `module.exports = {
  theme: {
    extend: {
      // mirroring the source's --font-display / --font-sans / --font-mono vars.
      colors: { background: 'rgb(var(--background) / <alpha-value>)' },
    },
  },
};`;
    const out = extractTailwindConfig(config);
    expect(out).not.toBe(FALLBACK);
    expect(out).toContain('--background');
  });

  it('survives quotes and braces inside a block comment', () => {
    const config = `module.exports = {
  /* it's got 'quotes' and a stray } brace and even a { */
  theme: { extend: { colors: { brand: '#ec305a' } } },
};`;
    expect(extractTailwindConfig(config)).toContain('#ec305a');
  });

  it('does not treat // inside a string as a comment', () => {
    const config = `module.exports = {
  theme: {
    extend: {
      backgroundImage: { hero: "url('https://cdn.example.com/a.png')" },
      colors: { brand: '#ec305a' },
    },
  },
};`;
    const out = extractTailwindConfig(config);
    expect(out).toContain('cdn.example.com');
    expect(out).toContain('#ec305a');
  });

  it('handles a comment on the same line as real config (trailing comment)', () => {
    const config = `module.exports = {
  theme: {
    extend: {
      colors: { brand: '#fff' }, // that's the brand white
    },
  },
};`;
    expect(extractTailwindConfig(config)).toContain('#fff');
  });
});

describe('extractTailwindConfig — existing behaviour kept', () => {
  it('extracts a comment-free config (the old happy path)', () => {
    const config = `module.exports = { darkMode: 'class', theme: { extend: { colors: { x: '#fff' } } } };`;
    expect(extractTailwindConfig(config)).toBe(
      'tailwind.config={darkMode:"class",theme:{extend:{"colors":{"x":"#fff"}}}};'
    );
  });

  it('handles the full template shape: require(), process.env, safelist regex, content globs', () => {
    const config = `/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: process.env.DARK_MODE ? process.env.DARK_MODE : 'class',
  content: ['./app/**/*.{html,js,jsx,ts,tsx,mdx}'],
  presets: [require('nativewind/preset')],
  important: 'html',
  safelist: [{ pattern: /(bg|text)-(background|foreground)/ }],
  theme: {
    extend: {
      colors: { background: 'rgb(var(--background) / <alpha-value>)' },
      fontFamily: { display: ['Anton_400Regular'] },
    },
  },
};`;
    const out = extractTailwindConfig(config);
    expect(out).toContain('--background');
    expect(out).toContain('Anton_400Regular');
  });

  it('supports export default', () => {
    const config = `export default { theme: { extend: { colors: { y: '#000' } } } };`;
    expect(extractTailwindConfig(config)).toContain('#000');
  });

  it('falls back safely when there is no theme.extend', () => {
    expect(extractTailwindConfig(`module.exports = { darkMode: 'class' };`)).toBe(FALLBACK);
  });

  it('falls back safely on garbage input', () => {
    expect(extractTailwindConfig('not a config at all')).toBe(FALLBACK);
    expect(extractTailwindConfig('module.exports = {')).toBe(FALLBACK);
  });
});

/**
 * Configs that compute their theme from top-level helpers. The old extractor
 * sliced out only the module.exports literal, so `...scaledFontSizes` and
 * `scaled('10px')` were undefined there, the eval threw, and the ENTIRE theme
 * (colors, fonts, radii) was silently dropped. Device builds run the real
 * config, so only the artboard lost its styling.
 */
describe('extractTailwindConfig — configs built from top-level helpers', () => {
  // Trimmed from LibreAte (project 6YuOloHrN3WIW8FhNVZrk); helpers verbatim.
  const LIBREATE = `const defaultTheme = require('tailwindcss/defaultTheme');

// App-wide text scale (see src/lib/textScale.ts for the why).
const { scale: TEXT_SCALE } = require('./text-scale.json');

/** Multiply a rem/px length by the text scale; unitless values pass through. */
const scaled = (value) =>
  String(value).replace(
    /^([\\d.]+)(rem|px)$/,
    (_, n, unit) => \`\${+(n * TEXT_SCALE).toFixed(4)}\${unit}\`,
  );

const scaledFontSizes = Object.fromEntries(
  Object.entries(defaultTheme.fontSize).map(([name, [size, opts]]) => [
    name,
    [scaled(size), { ...opts, lineHeight: scaled(opts.lineHeight) }],
  ]),
);
const scaledLineHeights = Object.fromEntries(
  Object.entries(defaultTheme.lineHeight).map(([name, value]) => [name, scaled(value)]),
);

/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: process.env.DARK_MODE ? process.env.DARK_MODE : 'class',
  content: ['./app/**/*.{html,js,jsx,ts,tsx,mdx}'],
  presets: [require('nativewind/preset')],
  important: 'html',
  theme: {
    extend: {
      borderRadius: { DEFAULT: 'var(--radius)' },
      colors: { background: 'rgb(var(--background) / <alpha-value>)' },
      fontFamily: { 'body': ['Inter_400Regular'] },
      fontSize: {
        ...scaledFontSizes,
        '2xs': scaled('10px'),
        'field': scaled('1rem'),
      },
      lineHeight: scaledLineHeights,
    },
  },
};`;

  // A slice of tailwindcss@3 defaultTheme; real runs fetch the whole module.
  const modules = {
    'tailwindcss/defaultTheme': {
      fontSize: {
        base: ['1rem', { lineHeight: '1.5rem' }],
        '5xl': ['3rem', { lineHeight: '1' }],
      },
      lineHeight: { 6: '1.5rem', tight: '1.25' },
    },
  };

  const parse = (out: string) =>
    JSON.parse(out.slice('tailwind.config={darkMode:"class",theme:{extend:'.length, -'}};'.length));

  it('keeps the whole theme and applies the scale from the required json', () => {
    const out = extractTailwindConfig(LIBREATE, (p) =>
      p === './text-scale.json' ? '{ "scale": 1.1 }' : undefined, modules);
    expect(out).not.toBe(FALLBACK);
    const extend = parse(out);
    expect(extend.colors.background).toBe('rgb(var(--background) / <alpha-value>)');
    expect(extend.fontFamily.body).toEqual(['Inter_400Regular']);
    expect(extend.borderRadius.DEFAULT).toBe('var(--radius)');
    expect(extend.fontSize.base).toEqual(['1.1rem', { lineHeight: '1.65rem' }]);
    expect(extend.fontSize['5xl']).toEqual(['3.3rem', { lineHeight: '1' }]);
    expect(extend.fontSize['2xs']).toBe('11px');
    expect(extend.fontSize.field).toBe('1.1rem');
    expect(extend.lineHeight['6']).toBe('1.65rem');
    expect(extend.lineHeight.tight).toBe('1.25');
  });

  it('an unreadable local require falls back instead of emitting NaN sizes', () => {
    const out = extractTailwindConfig(LIBREATE, () => undefined, modules);
    expect(out).not.toContain('NaN');
  });

  it('a tailwindcss module that failed to load falls back instead of emitting undefined', () => {
    const out = extractTailwindConfig(LIBREATE, () => '{ "scale": 1.1 }', {});
    expect(out).not.toContain('NaN');
    expect(out).not.toContain('undefined');
  });

  it('TypeScript configs still go through the slicer', () => {
    const config = `import type { Config } from 'tailwindcss';
export default {
  theme: { extend: { colors: { brand: '#ec305a' } } },
} satisfies Config;`;
    expect(extractTailwindConfig(config)).toContain('#ec305a');
  });
});

describe('loadTailwindConfigModules', () => {
  // The package server's bundle shape: a self-contained CJS wrapper.
  const bundle = (value: string) =>
    `var __module = (() => ({ default: ${value} }))();\nif (typeof __module !== "undefined") { module.exports = __module; }`;

  it("fetches only the tailwindcss modules the config requires, at the project's version", async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      return new Response(bundle('{ fontSize: { base: ["1rem", {}] } }'));
    }) as unknown as typeof fetch;
    const modules = await loadTailwindConfigModules(
      `const t = require('tailwindcss/defaultTheme');\nmodule.exports = { presets: [require('nativewind/preset')] };`,
      '^3.4.17',
      fetchFn,
    );
    expect(urls).toEqual(['https://esm.reactnative.run/pkg/tailwindcss@%5E3.4.17/defaultTheme']);
    expect(modules['tailwindcss/defaultTheme']).toEqual({ fontSize: { base: ['1rem', {}] } });
  });

  it('leaves out a module the server could not serve', async () => {
    const fetchFn = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch;
    const modules = await loadTailwindConfigModules(`require('tailwindcss/colors')`, '3', fetchFn);
    expect(modules).toEqual({});
  });
});

describe('projectTailwindVersion', () => {
  it('reads dependencies, then devDependencies, else 3', () => {
    expect(projectTailwindVersion('{"dependencies":{"tailwindcss":"^3.4.17"}}')).toBe('^3.4.17');
    expect(projectTailwindVersion('{"devDependencies":{"tailwindcss":"3.3.2"}}')).toBe('3.3.2');
    expect(projectTailwindVersion('{}')).toBe('3');
    expect(projectTailwindVersion(undefined)).toBe('3');
  });
});

/**
 * NativeWind's safe-area classes in editor previews (artboards).
 *
 * The preview's Tailwind CDN gets the project's theme but not NativeWind's
 * preset, so `pt-safe-offset-[12px]` (a converted app's header) produced no
 * CSS: the header got no top padding and drew under the device frame's status
 * bar and notch, while on a phone it sits below them. The editor head block
 * must register the safe-area utilities, reading the inset the host frame sets
 * in --rn-safe-area-inset-<edge>.
 */
describe('editor head — NativeWind safe-area utilities', () => {
  type Decls = Record<string, string>;

  /** Runs the head block's Tailwind config script, then its plugins against a minimal Tailwind plugin API. */
  function editorTailwind(configScript: string) {
    const head = buildEditorHeadBlock({}, configScript);
    const scripts = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const twScript = scripts.find((s) => s.includes('tailwind.config='))!;
    const tailwind: { config: { plugins?: unknown[]; theme?: unknown; darkMode?: string } } = { config: {} };
    new Function('tailwind', twScript)(tailwind);
    const statics: Record<string, Decls> = {};
    const dynamic: Record<string, (v: string) => Decls> = {};
    for (const p of tailwind.config.plugins ?? []) {
      (p as (api: unknown) => void)({
        addUtilities: (u: Record<string, Decls>) => Object.assign(statics, u),
        matchUtilities: (u: Record<string, (v: string) => Decls>) => Object.assign(dynamic, u),
        theme: () => ({ 3: '0.75rem' }),
      });
    }
    return { config: tailwind.config, statics, dynamic };
  }

  const TOP = 'var(--rn-safe-area-inset-top, env(safe-area-inset-top, 0px))';
  const BOTTOM = 'var(--rn-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))';

  it('pads a header by the frame inset plus its offset (pt-safe-offset-[12px])', () => {
    const { dynamic } = editorTailwind('tailwind.config={darkMode:"class"}');
    expect(dynamic['pt-safe-offset']?.('12px')).toEqual({ paddingTop: `calc(${TOP} + 12px)` });
  });

  it('has the base, -offset and -or utilities NativeWind has', () => {
    const { statics, dynamic } = editorTailwind('tailwind.config={darkMode:"class"}');
    expect(statics['.pt-safe']).toEqual({ paddingTop: TOP });
    expect(statics['.pb-safe']).toEqual({ paddingBottom: BOTTOM });
    expect(statics['.py-safe']).toEqual({ paddingTop: TOP, paddingBottom: BOTTOM });
    expect(statics['.top-safe']).toEqual({ top: TOP });
    expect(statics['.h-screen-safe']).toEqual({ height: `calc(100vh - (${TOP} + ${BOTTOM}))` });
    expect(dynamic['pb-safe-offset']?.('24px')).toEqual({ paddingBottom: `calc(${BOTTOM} + 24px)` });
    expect(dynamic['mt-safe-or']?.('0.75rem')).toEqual({ marginTop: `max(${TOP}, 0.75rem)` });
    expect(dynamic['inset-x-safe-offset']).toBeTypeOf('function');
  });

  it("keeps the project's theme and dark mode", () => {
    const configScript = extractTailwindConfig(
      `module.exports = { darkMode: 'class', theme: { extend: { colors: { brand: '#ec305a' } } } };`,
    );
    const { config } = editorTailwind(configScript);
    expect(config.darkMode).toBe('class');
    expect(JSON.stringify(config.theme)).toContain('#ec305a');
    expect(config.plugins).toHaveLength(1);
  });
});
