import { VFS } from '@lifo-sh/core';
import type { CommandContext } from '@lifo-sh/core';

export type Ctx = CommandContext & { out: string; err: string };

export function makeVfs(): VFS {
  const vfs = new VFS();
  for (const d of ['/home/user', '/tmp', '/etc', '/bin', '/usr/bin']) vfs.mkdir(d, { recursive: true });
  vfs.writeFile('/etc/hosts', '127.0.0.1 localhost\n');
  return vfs;
}

export function makeCtx(vfs: VFS, args: string[], opts: { cwd?: string; stdin?: string; env?: Record<string, string> } = {}): Ctx {
  const ctx = {
    args,
    env: { HOME: '/home/user', USER: 'user', PATH: '/usr/bin:/bin', GREETING: 'hi', ...opts.env },
    cwd: opts.cwd ?? '/home/user',
    vfs,
    stdout: { write(t: string) { ctx.out += t; } },
    stderr: { write(t: string) { ctx.err += t; } },
    signal: new AbortController().signal,
    stdin: opts.stdin === undefined ? undefined : { read: async () => null, readAll: async () => opts.stdin! },
    out: '',
    err: '',
  } as Ctx;
  return ctx;
}
