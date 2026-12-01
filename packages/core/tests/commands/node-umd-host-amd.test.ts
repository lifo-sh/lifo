import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { VFS } from '../../src/kernel/vfs/index.js';
import type { CommandContext, CommandOutputStream } from '../../src/commands/types.js';

/**
 * The host page can carry an AMD loader: a page that loads Monaco gets a global
 * `define` with `define.amd` (vs/loader.js). A UMD package checks `define.amd`
 * before `module.exports`, so with the page's `define` visible it registered
 * with that loader and exported nothing. tslib is UMD: `require('tslib')` came
 * back empty and the compiled CommonJS of @supabase/realtime-js failed with
 * "tslib_1.__importDefault is not a function". Node has no `define`.
 */

function createContext(vfs: VFS, args: string[], cwd: string): CommandContext & { stdout: CommandOutputStream & { text: string }; stderr: CommandOutputStream & { text: string } } {
  const stdout = { text: '', write(t: string) { this.text += t; } };
  const stderr = { text: '', write(t: string) { this.text += t; } };
  return { args, env: { HOME: '/home/user', USER: 'user', HOSTNAME: 'lifo' }, cwd, vfs, stdout, stderr, signal: new AbortController().signal };
}

// Same shape as tslib.js: AMD first, then CommonJS, then a global.
const UMD_HELPERS = `
var __importDefault;
(function (factory) {
  var root = typeof global === "object" ? global : typeof self === "object" ? self : typeof this === "object" ? this : {};
  if (typeof define === "function" && define.amd) {
    define("umd-helpers", ["exports"], function (exports) { factory(createExporter(root, createExporter(exports))); });
  } else if (typeof module === "object" && typeof module.exports === "object") {
    factory(createExporter(root, createExporter(module.exports)));
  } else {
    factory(createExporter(root));
  }
  function createExporter(exports, previous) {
    return function (id, v) { return exports[id] = previous ? previous(id, v) : v; };
  }
})(function (exporter) {
  __importDefault = function (mod) { return (mod && mod.__esModule) ? mod : { "default": mod }; };
  exporter("__importDefault", __importDefault);
});
`;

describe('node: UMD packages on a page that has an AMD loader', () => {
  let vfs: VFS;
  const g = globalThis as Record<string, unknown>;
  let amdCalls: unknown[][];

  beforeEach(() => {
    vfs = new VFS();
    vfs.mkdir('/home/user/app/api/node_modules/umd-helpers', { recursive: true });
    vfs.mkdir('/home/user/app/api/node_modules/uses-helpers', { recursive: true });
    vfs.mkdir('/tmp');
    vfs.mkdir('/usr/share/pkg/node_modules', { recursive: true });
    vfs.writeFile('/home/user/app/api/node_modules/umd-helpers/package.json', JSON.stringify({ name: 'umd-helpers', version: '1.0.0', main: 'index.js' }));
    vfs.writeFile('/home/user/app/api/node_modules/umd-helpers/index.js', UMD_HELPERS);
    vfs.writeFile('/home/user/app/api/node_modules/uses-helpers/package.json', JSON.stringify({ name: 'uses-helpers', version: '1.0.0', main: 'index.js' }));
    vfs.writeFile('/home/user/app/api/node_modules/uses-helpers/index.js', `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const helpers_1 = require("umd-helpers");
const path_1 = helpers_1.__importDefault(require("path"));
exports.joined = path_1.default.join("a", "b");
`);
    amdCalls = [];
    const define = (...args: unknown[]) => { amdCalls.push(args); };
    (define as unknown as { amd: unknown }).amd = { jQuery: true };
    g.define = define;
  });

  afterEach(() => {
    delete g.define;
  });

  it('a UMD package exports through module.exports, not the page loader', async () => {
    const { default: node } = await import('../../src/commands/system/node.js');
    vfs.writeFile('/home/user/app/api/index.js', `
      console.log(typeof define);
      console.log(typeof require('umd-helpers').__importDefault);
      console.log(require('uses-helpers').joined);
    `);
    const ctx = createContext(vfs, ['index.js'], '/home/user/app/api');
    const code = await node(ctx);
    expect(ctx.stderr.text).toBe('');
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('undefined\nfunction\na/b\n');
    expect(amdCalls).toEqual([]);
  });

  it('an ES module entry sees no define either', async () => {
    const { default: node } = await import('../../src/commands/system/node.js');
    vfs.writeFile('/home/user/app/api/index.mjs', `
      import helpers from 'umd-helpers';
      console.log(typeof define, typeof helpers.__importDefault);
    `);
    const ctx = createContext(vfs, ['index.mjs'], '/home/user/app/api');
    const code = await node(ctx);
    expect(ctx.stderr.text).toBe('');
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('undefined function\n');
    expect(amdCalls).toEqual([]);
  });

  it('a module may still declare its own top-level define', async () => {
    const { default: node } = await import('../../src/commands/system/node.js');
    vfs.mkdir('/home/user/app/api/node_modules/own-define', { recursive: true });
    vfs.writeFile('/home/user/app/api/node_modules/own-define/package.json', JSON.stringify({ name: 'own-define', version: '1.0.0', main: 'index.js' }));
    vfs.writeFile('/home/user/app/api/node_modules/own-define/index.js', `const define = (name) => 'defined ' + name;
module.exports = define('x');
`);
    vfs.writeFile('/home/user/app/api/index.js', `console.log(require('own-define'));`);
    const ctx = createContext(vfs, ['index.js'], '/home/user/app/api');
    const code = await node(ctx);
    expect(ctx.stderr.text).toBe('');
    expect(code).toBe(0);
    expect(ctx.stdout.text).toBe('defined x\n');
  });
});
