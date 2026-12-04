import { describe, it, expect } from 'vitest';
import { NATIVEWIND_SHIM } from '../../src/commands/system/browser-metro-shims.js';

/**
 * The nativewind shim is injected as source text; run it against a fake React whose hooks
 * record what the component would see, and a fake window with sessionStorage + matchMedia.
 */
function load(systemDark = false) {
  const store = new Map<string, string>();
  const window = {
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    matchMedia: () => ({ matches: systemDark, addEventListener() {} }),
    addEventListener() {},
  };
  const effects: (() => void)[] = [];
  const React = {
    useState: (init: () => string) => {
      const cell: [string, (v: string) => void] = [init(), (v) => (cell[0] = v)];
      return cell;
    },
    useEffect: (fn: () => void) => effects.push(fn),
  };
  const exports: any = {};
  new Function('require', 'exports', 'window', NATIVEWIND_SHIM)(
    (m: string) => (m === 'react' ? React : { StyleSheet: { create: (s: unknown) => s } }),
    exports,
    window,
  );
  /** Mount a useColorScheme() consumer; returns a getter for what it currently renders with. */
  const mount = () => {
    const state = React.useState;
    let cell: [string, (v: string) => void] | undefined;
    React.useState = (init) => (cell = state(init));
    exports.useColorScheme();
    React.useState = state;
    effects.splice(0).forEach((fn) => fn());
    return () => cell![0];
  };
  return { nw: exports, mount, store };
}

describe('nativewind shim — colorScheme object', () => {
  it('exists, as NativeWind 4 exports it', () => {
    const { nw } = load();
    expect(typeof nw.colorScheme.set).toBe('function');
    expect(typeof nw.colorScheme.get).toBe('function');
    expect(typeof nw.colorScheme.toggle).toBe('function');
  });

  it('set() switches every mounted useColorScheme() (a web-style .dark toggle)', () => {
    const { nw, mount } = load();
    const a = mount();
    const b = mount();
    expect(a()).toBe('light');
    nw.colorScheme.set('dark');
    expect(a()).toBe('dark');
    expect(b()).toBe('dark');
    expect(nw.colorScheme.get()).toBe('dark');
    nw.colorScheme.set('light');
    expect(a()).toBe('light');
  });

  it('toggle() flips, and set("system") follows the system again', () => {
    const { nw, mount } = load(true);
    const a = mount();
    expect(a()).toBe('dark');
    nw.colorScheme.toggle();
    expect(a()).toBe('light');
    nw.colorScheme.set('system');
    expect(a()).toBe('dark');
  });

  it('persists for the other artboards of the tab', () => {
    const { nw, store } = load();
    nw.colorScheme.set('dark');
    expect(store.get('__nativewind_color_scheme')).toBe('dark');
  });
});
