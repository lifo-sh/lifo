import { describe, it, expect } from 'vitest';
import { withUniqueIds } from '../svgIds';
import { APP_ICONS } from '../../icons';

describe('withUniqueIds', () => {
  it('gives every insertion its own ids and keeps references pointing at them', () => {
    const svg = '<svg><defs><linearGradient id="g1"/><clipPath id="c1"/></defs><path fill="url(#g1)" clip-path="url(#c1)"/><use href="#c1"/><path fill="url(#other)"/></svg>';
    const a = withUniqueIds(svg);
    const b = withUniqueIds(svg);
    expect(a).not.toBe(b);
    for (const out of [a, b]) {
      const [, sfx] = out.match(/id="g1(_\w+)"/)!;
      expect(out).toContain(`id="c1${sfx}"`);
      expect(out).toContain(`url(#g1${sfx})`);
      expect(out).toContain(`clip-path="url(#c1${sfx})"`);
      expect(out).toContain(`href="#c1${sfx}"`);
      expect(out).toContain('url(#other)'); // not defined here: left alone
    }
  });

  it('leaves markup without ids as it is', () => {
    expect(withUniqueIds('<svg><path d="M0 0"/></svg>')).toBe('<svg><path d="M0 0"/></svg>');
  });

  it('every reference in a real app icon points at an id the icon defines', () => {
    const out = withUniqueIds(APP_ICONS.code);
    const ids = new Set([...out.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    const refs = [...out.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(3);
    for (const r of refs) expect(ids.has(r)).toBe(true);
  });
});
