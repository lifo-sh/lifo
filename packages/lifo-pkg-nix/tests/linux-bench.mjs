// Times for Alpine and Debian in Node, through a Lifo shell: the first command with nothing cached
// (image download, layer created), then the same in a new process with both kept, then a package
// install and a run of what it installed. Network and a build first (pnpm build).
//
//   node tests/linux-bench.mjs [cacheDir]      (default: a new temporary directory)
//
// Each phase runs in a process of its own, so "warm" includes booting the guest again.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const PHASES = {
  alpine: [
    ['cold', `alpine -c 'cat /etc/alpine-release'`],
    ['warm', `alpine -c 'cat /etc/alpine-release'`],
    ['install', 'apk add jq'],
    ['installed', `alpine jq -n '6 * 7'`],
  ],
  debian: [
    ['cold', `debian -c 'cat /etc/debian_version'`],
    ['warm', `debian -c 'cat /etc/debian_version'`],
    ['install', 'apt install sqlite3'],
    ['installed', `debian sqlite3 :memory: 'select 6 * 7'`],
  ],
};

if (process.argv[2] === '--phase') {
  const [, , , cache, cmd] = process.argv;
  const { Sandbox } = await import('@lifo-sh/core');
  const { linuxCommands, shutdown } = await import('../dist/index.js');
  const box = await Sandbox.create({ env: { LIFO_LINUX_CACHE: cache, LIFO_LINUX_TIMING: '1' } });
  for (const [name, c] of Object.entries(linuxCommands)) box.commands.register(name, c);
  const t0 = Date.now();
  const r = await box.commands.run(cmd);
  const ms = Date.now() - t0;
  await shutdown();
  const timing = r.stderr.split('\n').filter((l) => /: (ready|run) /.test(l)).join('; ');
  console.log(JSON.stringify({ cmd, exit: r.exitCode, ms, out: r.stdout.trim().split('\n').pop(), timing }));
  process.exit(0);
}

const cache = process.argv[2] || mkdtempSync(`${tmpdir()}/lifo-linux-bench-`);
const self = fileURLToPath(import.meta.url);
console.log(`cache: ${cache}\nnode ${process.version} on ${process.platform}-${process.arch}`);
for (const [distro, phases] of Object.entries(PHASES)) {
  for (const [phase, cmd] of phases) {
    const t0 = Date.now();
    const p = spawnSync(process.execPath, [self, '--phase', cache, cmd], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) });
    const line = p.stdout.trim().split('\n').pop();
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      console.log(`${distro} ${phase}: failed\n${p.stdout}\n${p.stderr}`);
      continue;
    }
    console.log(`${distro.padEnd(6)} ${phase.padEnd(9)} ${String(r.ms).padStart(6)} ms in the shell, ${Date.now() - t0} ms with the process  exit ${r.exit}  ${JSON.stringify(r.out)}  [${r.timing}]`);
  }
  try {
    const img = statSync(`${cache}/${distro}/layer.img`);
    console.log(`${distro.padEnd(6)} layer: ${(img.blocks * 512 / 2 ** 20).toFixed(1)} MiB on disk (${(img.size / 2 ** 30).toFixed(0)} GiB sparse)`);
  } catch {}
}
