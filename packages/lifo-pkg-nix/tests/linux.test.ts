/**
 * End to end in Node, through a real Lifo shell (Sandbox + box.commands.run): Alpine and Debian
 * from unkernel's release images, in the same guest as Nix, against the box's files. Needs the
 * network the first time (the images, about 4 and 74 MiB, and the packages apk and apt fetch).
 *
 * The cache (images and writable layers) is $LIFO_LINUX_TEST_CACHE, else <tmpdir>/lifo-linux-test,
 * kept between runs so the images download once; the layers are reset at the start.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Sandbox } from '@lifo-sh/core';
import type { ITerminal } from '@lifo-sh/core';
import nix, { linuxCommands, linuxFallback, nixShell, shutdown } from '../src/index.js';

const CACHE = process.env.LIFO_LINUX_TEST_CACHE || `${tmpdir()}/lifo-linux-test`;
const PROJ = '/home/user/proj';

async function makeBox(env: Record<string, string> = {}): Promise<Sandbox> {
  const box = await Sandbox.create({ env: { LIFO_LINUX_CACHE: CACHE, ...env } });
  for (const [name, cmd] of Object.entries(linuxCommands)) box.commands.register(name, cmd);
  box.commands.register('nix', nix);
  box.commands.register('nix-shell', nixShell);
  box.commands.fallback(linuxFallback);
  await box.fs.mkdir(`${PROJ}/src`, { recursive: true });
  await box.fs.writeFile(`${PROJ}/data.json`, '{"name":"lifo","tags":["alpine","debian"],"n":41}\n');
  await box.fs.writeFile(`${PROJ}/src/main.ts`, 'export const a = 1;\n// TODO: distros\n');
  await box.fs.writeFile(`${PROJ}/schema.sql`, "create table t(name text, n int);\ninsert into t values ('a', 1), ('b', 2);\nselect sum(n) from t;\n");
  return box;
}

/** A terminal for Sandbox.openShell: what was written to it, and keys typed into it. */
class Term implements ITerminal {
  out = '';
  private typed: ((s: string) => void) | null = null;
  write(s: string) {
    this.out += s;
    // Answer cursor position queries (busybox's line editor asks), as a terminal does.
    if (s.includes('\x1b[6n')) setTimeout(() => this.type('\x1b[1;1R'), 1);
  }
  writeln(s: string) {
    this.out += `${s}\r\n`;
  }
  onData(cb: (s: string) => void) {
    this.typed = cb;
  }
  type(s: string) {
    this.typed?.(s);
  }
  get cols() {
    return 100;
  }
  get rows() {
    return 30;
  }
  focus() {}
  clear() {}
  async waitFor(re: RegExp, from = 0, ms = 60_000): Promise<void> {
    const t0 = Date.now();
    while (!re.test(this.out.slice(from))) {
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${re} in: ${JSON.stringify(this.out.slice(from).slice(-500))}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }
}

let box: Sandbox;
const run = (cmd: string, opts: { env?: Record<string, string>; stdin?: string } = {}) => box.commands.run(cmd, { cwd: PROJ, ...opts });

beforeAll(async () => {
  mkdirSync(CACHE, { recursive: true });
  box = await makeBox();
  for (const d of ['alpine', 'debian']) {
    const r = await run(`${d} --reset`);
    expect(r.exitCode, r.stderr).toBe(0);
  }
});

afterAll(async () => {
  await shutdown();
  box?.destroy();
});

describe('alpine (unkernel guest)', () => {
  it('runs a command line in Alpine, in the box working directory, as root', async () => {
    const r = await run(`alpine -c 'cat /etc/alpine-release; pwd; ls; id -u; echo "$HOME"'`);
    expect(r.stderr).toBe('');
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toMatch(/^3\.24\.\d+\n\/home\/user\/proj\ndata\.json\nschema\.sql\nsrc\n0\n\/home\/user\n$/);
  });

  it('reads box files at their paths: relative, absolute, /tmp, and stdin', async () => {
    await box.fs.writeFile('/tmp/numbers.txt', '3\n1\n2\n');
    const r = await run(`alpine -c 'grep -c TODO src/main.ts; sort /tmp/numbers.txt | tr "\\n" " "; wc -c < /home/user/proj/data.json'`);
    expect([r.exitCode, r.stdout]).toEqual([0, '1\n1 2 3 50\n']);
    const piped = await run('echo hello from lifo | alpine tr a-z A-Z');
    expect(piped.stdout).toBe('HELLO FROM LIFO\n');
  });

  it("writes land in the box, and Lifo's commands see them", async () => {
    const r = await run(`alpine -c 'mkdir -p out && echo made in alpine > out/a.txt && printf tmp > /tmp/from-alpine.txt && rm src/main.ts'`);
    expect(r.exitCode).toBe(0);
    expect(await box.fs.readFile(`${PROJ}/out/a.txt`)).toBe('made in alpine\n');
    expect(await box.fs.readFile('/tmp/from-alpine.txt')).toBe('tmp');
    expect(await box.fs.exists(`${PROJ}/src/main.ts`)).toBe(false);
    expect((await run('cat out/a.txt')).stdout).toBe('made in alpine\n');
    await box.fs.writeFile(`${PROJ}/src/main.ts`, 'export const a = 1;\n// TODO: distros\n');
  });

  it('exit codes and stderr come back; a program runs without a shell', async () => {
    const r = await run(`alpine -c 'echo out; echo err >&2; exit 7'`);
    expect([r.exitCode, r.stdout, r.stderr]).toEqual([7, 'out\n', 'err\n']);
    const prog = await run('alpine uname -m');
    expect(prog.stdout).toBe('aarch64\n');
    const missing = await run('alpine no-such-program');
    expect(missing.exitCode).toBe(127);
  });

  it('apk add installs a package, which then works on box files', async () => {
    const add = await run('apk add jq');
    expect(add.exitCode, add.stderr).toBe(0);
    expect(add.stdout).toMatch(/Installing jq/);
    const r = await run(`alpine -c 'jq -c "{n: (.n + 1), t: .tags}" data.json'`);
    expect([r.exitCode, r.stdout]).toEqual([0, '{"n":42,"t":["alpine","debian"]}\n']);
  });

  it('apk add takes a package from community when main lacks it', async () => {
    const add = await run('apk add figlet');
    expect(add.exitCode, add.stderr).toBe(0);
    expect(add.stderr).toMatch(/adding the community repository/);
    const r = await run('alpine figlet ok');
    expect(r.exitCode).toBe(0);
    expect(r.stdout.split('\n').length).toBeGreaterThan(3);
  });

  it('installed packages persist when the guest stops and boots again', async () => {
    await shutdown();
    const r = await run(`alpine -c 'command -v jq; command -v figlet'`);
    expect([r.exitCode, r.stdout]).toEqual([0, '/usr/bin/jq\n/usr/bin/figlet\n']);
    expect(existsSync(`${CACHE}/alpine/layer.img`)).toBe(true);
  });

  it('LIFO_LINUX=alpine runs commands Lifo lacks from Alpine, installing them when needed', async () => {
    const off = await run('jq -r .name data.json');
    expect([off.exitCode, off.stderr]).toEqual([127, 'jq: command not found\n']);
    const on = await run('jq -r .name data.json', { env: { LIFO_LINUX: 'alpine' } });
    expect([on.exitCode, on.stdout]).toEqual([0, 'lifo\n']);
    // In a pipeline with Lifo's own commands, and a package installed on first use.
    const pipe = await run('cat data.json | jq -r ".tags[]" | sort -r | tr a-z A-Z', { env: { LIFO_LINUX: 'alpine' } });
    expect(pipe.stdout).toBe('DEBIAN\nALPINE\n');
    const installed = await run('htop --version', { env: { LIFO_LINUX: 'alpine' } });
    expect(installed.stderr).toMatch(/htop: not found, apk add/);
    expect(installed.stdout).toMatch(/^htop 3\./);
    const nope = await run('no-such-command-xyz', { env: { LIFO_LINUX: 'alpine', LIFO_LINUX_AUTO_INSTALL: '0' } });
    expect([nope.exitCode, nope.stderr]).toEqual([127, 'no-such-command-xyz: command not found\n']);
  });

  it('on a terminal: alpine is an interactive shell on a pty, in the box cwd', async () => {
    const term = new Term();
    const sh = await box.openShell(term, { cwd: PROJ });
    await term.waitFor(/\$ $/);
    const start = term.out.length;
    term.type('alpine\r');
    await term.waitFor(/alpine.*:.*~\/proj.*# /, start);
    term.type('echo "pty $(tty) $(cat /etc/alpine-release)"; jq .n data.json\r');
    // jq colors its output on a terminal.
    await term.waitFor(/pty \/dev\/pts\/\d+ 3\.24\.\d+\r\n(\x1b\[[\d;]*m)?41(\x1b\[0m)?\r\n/, start);
    term.type('exit 3\r');
    await term.waitFor(/\$ $/, term.out.length - 5);
    term.type('echo "back with $?"\r');
    await term.waitFor(/back with 3/, start);
    sh.dispose();
  });

  it('keeps changes in memory, with a note, while another process owns the layer', async () => {
    await shutdown();
    const lock = `${CACHE}/alpine/layer.img.lock`;
    writeFileSync(lock, `${process.ppid}:0`);
    try {
      const r = await run(`alpine -c 'touch /etc/lifo-memory-only && echo ok'`);
      expect(r.stdout).toBe('ok\n');
      expect(r.stderr).toMatch(new RegExp(`in use by process ${process.ppid}`));
      await shutdown();
    } finally {
      rmSync(lock, { force: true });
    }
    const after = await run(`alpine -c 'test -e /etc/lifo-memory-only && echo kept || echo gone; command -v jq'`);
    expect(after.stdout).toBe('gone\n/usr/bin/jq\n');
  });

  it('--reset throws the layer away', async () => {
    const r = await run('alpine --reset');
    expect([r.exitCode, r.stdout]).toEqual([0, `alpine: removed ${CACHE}/alpine/layer.img; the next run starts from the Alpine Linux image\n`]);
    const after = await run(`alpine -c 'command -v jq || echo none'`);
    expect(after.stdout).toBe('none\n');
  });
});

describe('debian (unkernel guest)', () => {
  it('runs bash in Debian 13 in the box working directory', async () => {
    const r = await run(`debian -c 'grep VERSION_ID /etc/os-release; echo "bash $BASH_VERSINFO"; pwd'`);
    expect([r.exitCode, r.stdout]).toEqual([0, 'VERSION_ID="13"\nbash 5\n/home/user/proj\n']);
  });

  it('apt install sqlite3, then sqlite3 makes a database in the box from a box file on stdin', async () => {
    const add = await run('apt install sqlite3');
    expect(add.exitCode, add.stderr).toBe(0);
    expect(add.stdout).toMatch(/Setting up sqlite3/);
    const r = await run('debian sqlite3 shop.db < schema.sql');
    expect([r.exitCode, r.stdout]).toEqual([0, '3\n']);
    const bytes = await box.fs.readFile(`${PROJ}/shop.db`, null);
    expect(new TextDecoder().decode(bytes.slice(0, 15))).toBe('SQLite format 3');
    const getr = await run(`apt-get install sqlite3`);
    expect(getr.stdout).toMatch(/sqlite3 is already the newest version/);
  });
});

describe('alongside nix, in the same guest', () => {
  it('nix, alpine and debian commands run at the same time', async () => {
    const other = await makeBox();
    try {
      const [a, d, n] = await Promise.all([
        run(`alpine -c 'sleep 1; cat /etc/alpine-release'`),
        other.commands.run(`debian -c 'cat /etc/debian_version'`, { cwd: PROJ }),
        other.commands.run('nix run nixpkgs#hello'),
      ]);
      expect(a.stdout).toMatch(/^3\.24\.\d+\n$/);
      expect(d.stdout).toMatch(/^13\.\d+\n$/);
      expect(n.stdout).toBe('Hello, world!\n');
    } finally {
      other.destroy();
    }
  });
});
