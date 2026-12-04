// Alpine and Debian in the browser, end to end, without the playground's UI: a VFS, the commands,
// the images from mirror.unkernel.dev, the layers in IndexedDB. run.mjs drives it in headless
// Chromium (PAGE=linux.html) and reads window.__nixResults. ?wisp=<relay> gives the guest a
// network (apk add, apt install); ?only=<name> runs the cases whose name has it.
import { VFS } from '@lifo-sh/core';
import { linuxCommands } from '../../src/linux.ts';

const vfs = new VFS();
for (const d of ['/home/user/proj', '/tmp', '/etc']) vfs.mkdir(d, { recursive: true });
vfs.writeFile('/home/user/proj/data.json', '{"name":"lifo","n":41}\n');
vfs.writeFile('/home/user/proj/schema.sql', "create table t(n int); insert into t values (1),(2); select sum(n) from t;\n");

const params = new URLSearchParams(location.search);
const wisp = params.get('wisp');
const CASES: Array<[string, string, string[], string?]> = [
  ['alpine', 'alpine', ['-c', 'cat /etc/alpine-release; pwd; ls']],
  ['alpine write', 'alpine', ['-c', 'echo made in alpine > out.txt']],
  ['alpine persisted?', 'alpine', ['-c', 'command -v jq || echo no jq yet']],
  ['debian', 'debian', ['-c', 'cat /etc/debian_version; uname -m']],
  ['debian persisted?', 'debian', ['-c', 'command -v sqlite3 || echo no sqlite3 yet']],
];
if (wisp) {
  CASES.push(
    ['apk add jq', 'apk', ['add', 'jq']],
    ['alpine jq', 'alpine', ['jq', '.n + 1', 'data.json']],
    ['apt install sqlite3', 'apt', ['install', 'sqlite3']],
    ['debian sqlite3', 'debian', ['sqlite3', 'shop.db'], 'schema'],
  );
}
CASES.push(['alpine --info', 'alpine', ['--info']], ['debian --info', 'debian', ['--info']]);
const only = params.get('only');
if (only) CASES.splice(0, CASES.length, ...CASES.filter(([n]) => n.includes(only)));

const results: unknown[] = [];
const log = document.getElementById('log')!;
log.textContent = '';
for (const [name, cmd, args, stdin] of CASES) {
  let out = '';
  let err = '';
  const t0 = performance.now();
  const stamp = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
  const ctx = {
    args,
    cwd: '/home/user/proj',
    vfs,
    env: { HOME: '/home/user', USER: 'user', LIFO_LINUX_TIMING: '1', ...(wisp ? { LIFO_NIX_WISP: wisp } : {}) },
    stdout: { write: (s: string) => ((out += s), console.log(`[lifo-linux] ${name} ${stamp()} out: ${s.trimEnd().slice(-200)}`)) },
    stderr: { write: (s: string) => ((err += s), console.log(`[lifo-linux] ${name} ${stamp()} err: ${s.trimEnd().slice(-200)}`)) },
    signal: new AbortController().signal,
    stdin: stdin ? { read: async () => null, readAll: async () => vfs.readFileString('/home/user/proj/schema.sql') } : undefined,
  };
  let code: number | string;
  try {
    code = await linuxCommands[cmd](ctx as never);
  } catch (e) {
    code = `threw: ${(e as Error).message}`;
  }
  const r = { name, code, ms: Math.round(performance.now() - t0), out: out.slice(-600), err: err.slice(-600) };
  results.push(r);
  log.textContent += JSON.stringify(r) + '\n';
}
results.push({ name: 'box file written by alpine', out: vfs.exists('/home/user/proj/out.txt') ? vfs.readFileString('/home/user/proj/out.txt') : null });
(window as unknown as { __nixResults: unknown }).__nixResults = results;
