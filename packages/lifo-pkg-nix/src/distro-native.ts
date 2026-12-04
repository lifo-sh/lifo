/**
 * The native path for distros: when the box runs on a host that already is that distro (Lifo
 * Cloud's container boxes are Debian, from node:24-bookworm-slim), `debian`, `apt` and
 * `apt-get` run the host's own programs as child processes instead of booting the guest. They
 * run at native speed, on the host's architecture, with the host's Debian release (12 in that
 * image, where the guest has 13).
 *
 * Detection (detectNativeDistro):
 *  - LIFO_LINUX_BACKEND=guest never uses it; LIFO_LINUX_BACKEND=native requires it.
 *  - Otherwise (auto) only in Node on Linux, when /etc/os-release says ID=<distro> and its
 *    package manager is there (apt-get, apk).
 *
 * Files work as for native Nix (native.ts): the embedder's setNativeHost({ hostPath }) says where
 * the working directory lives on the host, else it is copied to a temporary directory and back.
 * Installing needs root, as the container's default user is; elsewhere apt says why it can't.
 * An interactive shell gets pipes, not a terminal (no line editing): use the guest for that
 * (LIFO_LINUX_BACKEND=guest) or the host's own terminal.
 */

import type { CommandContext } from '@lifo-sh/core';
import type { DistroSpec } from './distro.js';
import { copyBack, copyOut, hostPathOf, type Copied } from './native.js';
import { isNode, nodeImport } from './platform.js';
import { isTty } from './run.js';

export interface NativeDistro {
  /** PRETTY_NAME from /etc/os-release. */
  pretty: string;
}

type Proc = { platform: string; env: Record<string, string | undefined> };

const PACKAGE_MANAGER: Record<string, string[]> = {
  debian: ['/usr/bin/apt-get'],
  alpine: ['/sbin/apk', '/usr/bin/apk'],
};

/** os-release's fields. */
export function parseOsRelease(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  return out;
}

/** The host's own distro, when `spec` should run natively (see the header), else null. */
export async function detectNativeDistro(spec: DistroSpec, env: Record<string, string>): Promise<NativeDistro | null> {
  const mode = env.LIFO_LINUX_BACKEND || 'auto';
  if (mode === 'guest' || !isNode()) {
    if (mode === 'native') throw new Error('LIFO_LINUX_BACKEND=native needs Node on a Linux host');
    return null;
  }
  const proc = (globalThis as unknown as { process: Proc }).process;
  if (proc.platform !== 'linux') {
    if (mode === 'native') throw new Error(`LIFO_LINUX_BACKEND=native needs a Linux host (this is ${proc.platform})`);
    return null;
  }
  const fs = await nodeImport<typeof import('node:fs/promises')>('node:fs/promises');
  const release = parseOsRelease(await fs.readFile(env.LIFO_LINUX_OS_RELEASE || '/etc/os-release', 'utf8').catch(() => ''));
  const pm = await Promise.all((PACKAGE_MANAGER[spec.name] ?? []).map((p) => fs.access(p).then(() => true, () => false)));
  if (release.ID === spec.name && pm.some(Boolean)) return { pretty: release.PRETTY_NAME || spec.title };
  if (mode === 'native') throw new Error(`LIFO_LINUX_BACKEND=native, but this host is ${release.PRETTY_NAME || 'not ' + spec.title}`);
  return null;
}

/** Run `argv` (an interactive shell for null) with the host's programs, in the box's working directory. */
export async function runNativeDistro(ctx: CommandContext, spec: DistroSpec, _native: NativeDistro, argv: string[] | null): Promise<number> {
  const cp = await nodeImport<typeof import('node:child_process')>('node:child_process');
  const fs = await nodeImport<typeof import('node:fs/promises')>('node:fs/promises');
  const os = await nodeImport<typeof import('node:os')>('node:os');
  const proc = (globalThis as unknown as { process: Proc }).process;
  if (!argv && isTty(ctx)) {
    ctx.stderr.write(`${spec.name}: the native path has no terminal for an interactive shell; use ${spec.name} -c '...', or LIFO_LINUX_BACKEND=guest\n`);
    return 1;
  }
  const [bin, ...args] = argv ?? [spec.shell, '-s'];

  let cwd = hostPathOf(ctx.cwd);
  let tmp: string | null = null;
  let before: Map<string, Copied> | null = null;
  if (!cwd) {
    tmp = await fs.mkdtemp(`${os.tmpdir()}/lifo-${spec.name}-`);
    before = await copyOut(ctx.vfs, ctx.cwd, tmp, fs);
    cwd = tmp;
  }
  const stdin = ctx.stdin ? await ctx.stdin.readAll() : '';
  try {
    return await new Promise<number>((resolve, reject) => {
      const child = cp.spawn(bin, args, {
        cwd: cwd!,
        // The host's environment (its PATH and HOME), with the box's variables on top.
        env: { ...proc.env, ...ctx.env, PATH: proc.env.PATH, HOME: proc.env.HOME, ...(spec.name === 'debian' ? { DEBIAN_FRONTEND: 'noninteractive' } : {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const onAbort = () => child.kill('SIGINT');
      ctx.signal.addEventListener('abort', onAbort);
      child.stdout!.setEncoding('utf8').on('data', (s: string) => ctx.stdout.write(s));
      child.stderr!.setEncoding('utf8').on('data', (s: string) => ctx.stderr.write(s));
      child.stdin!.end(stdin);
      child.on('error', reject);
      child.on('close', (code, signal) => {
        ctx.signal.removeEventListener('abort', onAbort);
        resolve(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1));
      });
    });
  } finally {
    if (tmp) {
      await copyBack(ctx.vfs, ctx.cwd, tmp, before!, fs);
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }
}
