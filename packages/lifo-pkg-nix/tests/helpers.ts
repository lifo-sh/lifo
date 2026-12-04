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
    // The guest unless a test asks for the native path: on a Linux host with Nix, auto would pick it.
    env: { HOME: '/home/user', USER: 'user', PATH: '/usr/bin:/bin', GREETING: 'hi', LIFO_NIX_BACKEND: 'guest', ...opts.env },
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

/** stdin as the terminal: feed() lines in, read() them out; close() is end of file (Ctrl+D), as in core's TerminalStdin. */
export class FakeTty {
  private queue: string[] = [];
  private waiting: ((s: string | null) => void) | null = null;
  closed = false;
  feed(s: string) {
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w(s);
    } else this.queue.push(s);
  }
  close() {
    this.closed = true;
    this.waiting?.(null);
  }
  async read(): Promise<string | null> {
    if (this.queue.length) return this.queue.shift()!;
    if (this.closed) return null;
    return new Promise((r) => (this.waiting = r));
  }
  /** Everything until end of file: on a terminal that is Ctrl+D, as in the shell. */
  async readAll() {
    const parts: string[] = [];
    for (let s = await this.read(); s !== null; s = await this.read()) parts.push(s);
    return parts.join('');
  }
}

/** A context whose stdin and stdout are a terminal. */
export function makeTtyCtx(vfs: VFS, args: string[], tty: FakeTty, opts: { cwd?: string; env?: Record<string, string> } = {}): Ctx {
  const ctx = makeCtx(vfs, args, opts);
  ctx.stdin = tty;
  ctx.setRawMode = () => {};
  (ctx.stdout as { isTTY?: boolean }).isTTY = true;
  return ctx;
}
