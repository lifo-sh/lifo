// A compatibility sweep: run a list of nixpkgs programs in one box and report what worked, with
// times. Network and a build first (pnpm build). Usage: node tests/compat.mjs [filter]
import { VFS } from '@lifo-sh/core';
import nix, { shutdown, nixShell } from '../dist/index.js';

const vfs = new VFS();
for (const d of ['/home/user/proj', '/tmp', '/etc']) vfs.mkdir(d, { recursive: true });
vfs.writeFile('/etc/hosts', '127.0.0.1 localhost\n');
vfs.writeFile('/home/user/proj/data.json', '{"a":[1,2,3]}\n');
vfs.writeFile('/home/user/proj/words.txt', 'b\na\nc\na\n');

const CASES = [
  ['cowsay (perl)', ['run', 'nixpkgs#cowsay', '--', 'moo'], (o) => o.includes('< moo >')],
  ['figlet', ['run', 'nixpkgs#figlet', '--', 'Lifo'], (o) => o.includes('_')],
  ['coreutils', ['shell', 'nixpkgs#coreutils', '-c', 'sort', '-u', 'words.txt'], (o) => o === 'a\nb\nc\n'],
  ['gawk', ['shell', 'nixpkgs#gawk', '-c', 'awk', '{n++} END {print n}', 'words.txt'], (o) => o === '4\n'],
  ['bash', ['shell', 'nixpkgs#bash', '-c', 'bash', '-c', 'echo ${BASH_VERSINFO[0]} $((6*7))'], (o) => /^\d+ 42\n$/.test(o)],
  ['tree', ['run', 'nixpkgs#tree', '--', '--noreport', '.'], (o) => o.includes('data.json')],
  ['file', ['shell', 'nixpkgs#file', '-c', 'file', '-b', 'data.json'], (o) => o.includes('JSON')],
  ['python3', ['shell', 'nixpkgs#python3', '-c', 'python3', '-c', 'import json,sys; print(sys.version_info[0], json.load(open("data.json"))["a"][2])'], (o) => o === '3 3\n'],
  ['sqlite', ['shell', 'nixpkgs#sqlite', '-c', 'sqlite3', 't.db', 'create table if not exists t(x); insert into t values(42); select sum(x) from t;'], (o) => /^\d+\n$/.test(o)],
  ['git', ['shell', 'nixpkgs#git', '-c', 'sh', '-c', 'git init -q r && cd r && echo hi > f && git add f && git -c user.name=a -c user.email=a@b commit -qm one && git log --oneline | wc -l'], (o) => o.trim() === '1'],
  ['nodejs', ['shell', 'nixpkgs#nodejs', '-c', 'node', '-e', 'console.log(process.arch, 6*7)'], (o) => o === 'arm64 42\n'],
  ['curl (network)', ['shell', 'nixpkgs#curl', '-c', 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://example.com/'], (o) => o === '200'],
  ['curl https', ['shell', 'nixpkgs#curl', '-c', 'curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}', 'https://example.com/'], (o) => o === '200'],
  ['nix-shell -p', null, (o) => o === '[1,2,3]\n'],
];

const filter = process.argv[2];
for (const [name, args, ok] of CASES) {
  if (filter && !name.includes(filter)) continue;
  let out = '', err = '';
  const ctx = {
    args: args ?? ['-p', 'jq', '--run', 'jq -c .a data.json'], cwd: '/home/user/proj', vfs,
    env: { HOME: '/home/user', USER: 'user', LIFO_NIX_TIMING: '1' },
    stdout: { write: (s) => (out += s) }, stderr: { write: (s) => (err += s) },
    signal: new AbortController().signal,
  };
  const t0 = performance.now();
  let code;
  try {
    code = await (args ? nix(ctx) : nixShell(ctx));
  } catch (e) {
    code = 'threw';
    err += String(e);
  }
  const ms = Math.round(performance.now() - t0);
  const timing = err.split('\n').filter((l) => l.startsWith('nix:')).join(' | ');
  const rest = err.split('\n').filter((l) => !l.startsWith('nix:') && l).join('\n');
  const pass = code === 0 && ok(out);
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}: exit ${code}, ${ms} ms\n  ${timing}${pass ? '' : `\n  stdout: ${JSON.stringify(out.slice(0, 300))}\n  stderr: ${JSON.stringify(rest.slice(0, 600))}`}`);
}
await shutdown();
process.exit(0);
