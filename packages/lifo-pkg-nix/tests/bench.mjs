// Times `nix` commands in a fresh Node process: node tests/bench.mjs <args...>
// Prints one JSON line: the first run (guest boot included) and a second run in the same process.
import { VFS } from '@lifo-sh/core';
import nix, { shutdown } from '../dist/index.js';

const vfs = new VFS();
for (const d of ['/home/user/proj', '/tmp', '/etc']) vfs.mkdir(d, { recursive: true });
vfs.writeFile('/home/user/proj/data.json', JSON.stringify({ items: Array.from({ length: 1000 }, (_, i) => ({ i, sq: i * i })) }));
for (let i = 0; i < 200; i++) vfs.writeFile(`/home/user/proj/f${i}.txt`, `line one\n${i % 7 === 0 ? 'TODO fix\n' : 'ok\n'}`);

async function once(args) {
  let out = '', err = '';
  const ctx = {
    args, cwd: '/home/user/proj', vfs,
    env: { HOME: '/home/user', USER: 'user', LIFO_NIX_TIMING: '1', ...(process.env.LIFO_NIX_FETCH ? { LIFO_NIX_FETCH: process.env.LIFO_NIX_FETCH } : {}) },
    stdout: { write: (s) => (out += s) }, stderr: { write: (s) => (err += s) },
    signal: new AbortController().signal,
  };
  const t0 = performance.now();
  const code = await nix(ctx);
  return { code, ms: Math.round(performance.now() - t0), out: out.slice(0, 120), timing: err.trim().split('\n').filter((l) => l.startsWith('nix:')) , err: err.split('\n').filter((l) => !l.startsWith('nix:')).join('\n').slice(0, 300) };
}
const args = process.argv.slice(2);
const first = await once(args);
const second = await once(args);
console.log(JSON.stringify({ args: args.join(' '), first, second }));
await shutdown();
process.exit(0);
