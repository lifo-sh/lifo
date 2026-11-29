// The native distro path for real, in a Debian container like Lifo Cloud's (node:24-bookworm-slim):
// `debian`, `apt` and `apt-get` run the host's own programs, through a Lifo shell. Build the
// package (pnpm build) first, then from the repository root:
//
//   docker run --rm -v "$PWD":/w:ro -w /w/packages/lifo-pkg-nix node:24.18.0-bookworm-slim \
//     node tests/native-distro.mjs
//
// Prints each command, its exit code and output; exits non-zero if a check fails.
import { Sandbox } from '@lifo-sh/core';
import { linuxCommands, linuxFallback } from '../dist/index.js';

const box = await Sandbox.create({});
for (const [name, cmd] of Object.entries(linuxCommands)) box.commands.register(name, cmd);
box.commands.fallback(linuxFallback);
await box.fs.mkdir('/home/user/proj', { recursive: true });
await box.fs.writeFile('/home/user/proj/data.json', '{"name":"lifo","n":41}\n');

let failed = 0;
async function check(cmd, test, opts = {}) {
  const t0 = Date.now();
  const r = await box.commands.run(cmd, { cwd: '/home/user/proj', ...opts });
  const ok = test(r);
  if (!ok) failed++;
  const tail = (s) => s.split('\n').filter(Boolean).slice(-4).join('\n    ');
  console.log(`${ok ? 'ok  ' : 'FAIL'} $ ${cmd}  (${Date.now() - t0} ms, exit ${r.exitCode})\n    ${tail(r.stdout)}${r.stderr ? `\n    stderr: ${tail(r.stderr)}` : ''}`);
}

await check('debian --info', (r) => /native/.test(r.stdout));
await check(`debian -c 'cat /etc/debian_version; id -u; echo "$BASH_VERSION"; ls'`, (r) => r.exitCode === 0 && /^12\./.test(r.stdout) && /data\.json/.test(r.stdout));
await check('apt install jq', (r) => r.exitCode === 0);
await check(`debian -c 'jq -c "{n: (.n + 1)}" data.json > out.json'`, (r) => r.exitCode === 0);
await check('cat out.json', (r) => r.stdout === '{"n":42}\n');
await check('jq -r .name data.json', (r) => r.exitCode === 0 && r.stdout === 'lifo\n', { env: { LIFO_LINUX: 'debian' } });
await check(`debian -c 'exit 5'`, (r) => r.exitCode === 5);
await check('alpine --info', (r) => /not attached yet/.test(r.stdout));
process.exit(failed ? 1 : 0);
