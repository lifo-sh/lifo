/**
 * lifo-pkg-bun: `bun` for Lifo (`bunx` is `lifo-pkg-bun/bunx`). Bun's CLI on the box's npm, npx
 * and node; see bun.ts for what each command maps to.
 *
 *   import bun from 'lifo-pkg-bun';
 *   import bunx from 'lifo-pkg-bun/bunx';
 *   box.commands.register('bun', bun);
 *   box.commands.register('bunx', bunx);
 */
import { bun } from './bun.js';

export { bun, bunxCommand as bunx, BUN_VERSION, BUN_USER_AGENT, parseDotEnv, initializerPackage, packageName, quote } from './bun.js';
export default bun;
