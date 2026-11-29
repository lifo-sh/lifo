// The browser path end to end, without the playground's UI: a VFS, the `nix` command, real
// downloads from cache.nixos.org and the unkernel SDK and kernel from jsDelivr. run.mjs drives it
// in headless Chromium and reads window.__nixResults.
import { VFS } from '@lifo-sh/core';
import nix from '../../src/index.ts';

const vfs = new VFS();
for (const d of ['/home/user/proj', '/tmp', '/etc']) vfs.mkdir(d, { recursive: true });
vfs.writeFile('/home/user/proj/data.json', '{"name":"lifo","n":41}\n');
vfs.writeFile('/home/user/proj/a.txt', 'one\nTODO two\n');

const CASES: Array<[string, string[]]> = [
  ['hello', ['run', 'nixpkgs#hello']],
  ['hello again', ['run', 'nixpkgs#hello']],
  ['jq', ['shell', 'nixpkgs#jq', '-c', 'jq', '-c', '{n: (.n + 1)}', 'data.json']],
  ['ripgrep', ['run', 'nixpkgs#ripgrep', '--', '-n', 'TODO', '.']],
  ['write', ['shell', 'nixpkgs#jq', '-c', 'sh', '-c', 'jq -r .name data.json > out.txt']],
];

// ?wisp=<relay>: the guest gets a network through that Wisp relay, and HTTPS is tried.
const wisp = new URLSearchParams(location.search).get('wisp');
if (wisp) CASES.push(['curl https via wisp', ['shell', 'nixpkgs#curl', '-c', 'curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}', 'https://example.com/']]);
const only = new URLSearchParams(location.search).get('only');
if (only) CASES.splice(0, CASES.length, ...CASES.filter(([n]) => n.includes(only)));

const results: unknown[] = [];
const log = document.getElementById('log')!;
log.textContent = '';
for (const [name, args] of CASES) {
  let out = '';
  let err = '';
  const ctx = {
    args,
    cwd: '/home/user/proj',
    vfs,
    env: { HOME: '/home/user', USER: 'user', LIFO_NIX_TIMING: '1', ...(wisp ? { LIFO_NIX_WISP: wisp } : {}) },
    stdout: { write: (s: string) => (out += s) },
    stderr: { write: (s: string) => (err += s) },
    signal: new AbortController().signal,
  };
  const t0 = performance.now();
  let code: number | string;
  try {
    code = await nix(ctx as never);
  } catch (e) {
    code = `threw: ${(e as Error).message}`;
  }
  const r = { name, code, ms: Math.round(performance.now() - t0), out, err };
  results.push(r);
  log.textContent += JSON.stringify(r) + '\n';
}
results.push({ name: 'box file written by the guest', out: vfs.exists('/home/user/proj/out.txt') ? vfs.readFileString('/home/user/proj/out.txt') : null });
(window as unknown as { __nixResults: unknown }).__nixResults = results;
