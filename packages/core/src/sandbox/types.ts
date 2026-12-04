import type { Command } from '../commands/types.js';
import type { CommandFallback } from '../commands/registry.js';
import type { Kernel } from '../kernel/index.js';
import type { SnapshotMetadata } from '../kernel/vfs/snapshot.js';
import type { Shell } from '../shell/Shell.js';
import type { ITerminal } from '../terminal/ITerminal.js';
import type { NativeFsModule } from '../kernel/vfs/providers/NativeFsProvider.js';
import type { BoxAuth } from '../cloud/box-auth.js';
import type { BoxNet } from '../node-compat/net.js';

// ─── Sandbox Options ───

export interface SandboxOptions {
  /**
   * Where the box runs. `Sandbox` always runs it in the realm that creates it: in a browser that is
   * the page itself, so code in the box (`node`, npm packages, an agent's commands) can read the
   * page's DOM, storage and session. That is right for trusted code; for anything else in a
   * browser, use `WorkerSandbox` (a Web Worker, optionally on a separate box origin).
   *
   * `'page'` changes nothing about how the box runs: it records that the in-page box is intended
   * and silences the one-time console note `Sandbox.create` prints in a browser page.
   */
  realm?: 'page';
  /** Enable IndexedDB persistence (default: false) */
  persist?: boolean;
  /** Extra environment variables (merged with defaults) */
  env?: Record<string, string>;
  /** Initial working directory (default: /home/user) */
  cwd?: string;
  /** Pre-populate files: path → content */
  files?: Record<string, string | Uint8Array>;
  /**
   * Visual mode: a pre-created ITerminal, a container HTMLElement, or a CSS
   * selector string — the latter two lazily create an xterm.js Terminal from
   * @lifo-sh/ui (matches what Sandbox.create actually supports at runtime).
   */
  terminal?: ITerminal | HTMLElement | string;
  /**
   * Lend the box a login: `lifo whoami | tunnel | cloud` (and `lifo login`) in the box use the
   * account of whoever created it. The box calls `getToken()` the first time a command needs a
   * token and caches it until a minute before it expires; the token is never written to the
   * box's env or files. On a website: `auth: pageAuth(location.origin)`.
   */
  auth?: BoxAuth;
  /**
   * Real outbound TCP for the box's `net` and `tls` modules, from a host that has it. A browser
   * tab doesn't, so by default they are stubs; Lifo Cloud passes a connector built on workerd's
   * `connect()`, and `pg`, `ioredis` and other socket clients then work in the box. The host's
   * `connect` decides which addresses a box may reach.
   */
  net?: BoxNet;
  /**
   * Mount native filesystem directories into the virtual filesystem at boot time.
   * Only works in Node.js environments (or when a custom fsModule is provided).
   */
  mounts?: Array<{
    /** Path inside the virtual filesystem where the mount will appear */
    virtualPath: string;
    /** Host filesystem path to mount */
    hostPath: string;
    /** If true, the mount is read-only (default: false) */
    readOnly?: boolean;
    /** Custom fs module implementing NativeFsModule. If omitted, node:fs is used. */
    fsModule?: NativeFsModule;
  }>;
}

// ─── Command Execution ───

export interface RunOptions {
  /** Working directory for this command */
  cwd?: string;
  /** Extra environment variables for this command */
  env?: Record<string, string>;
  /** Abort signal to cancel the command */
  signal?: AbortSignal;
  /** Timeout in milliseconds */
  timeout?: number;
  /** Streaming stdout callback */
  onStdout?: (data: string) => void;
  /** Streaming stderr callback */
  onStderr?: (data: string) => void;
  /** Provide stdin content */
  stdin?: string;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

// ─── SandboxCommands ───

export interface SandboxCommands {
  run(cmd: string, options?: RunOptions): Promise<CommandResult>;
  register(name: string, handler: Command): void;
  /**
   * Resolve names no command is registered for (see CommandRegistry.addFallback). Returns the
   * function that removes it.
   */
  fallback(resolver: CommandFallback): () => void;
}

// ─── SandboxFs ───

/** An interactive shell opened with Sandbox.openShell(). */
export interface SandboxShell {
  /** The shell itself (cwd, env, history). */
  readonly shell: import('../shell/Shell.js').Shell;
  /** End the shell from outside (a closed tab or socket). onExit is not called. */
  dispose(): void;
}

export interface SnapshotOptions {
  /**
   * Path segments to skip in the snapshot, e.g. `['node_modules', '.git']`.
   * Excluding `node_modules` yields a much smaller snapshot, but the restored
   * box must reinstall (`npm install`) before it can run.
   */
  exclude?: string[];
  /**
   * Session state to embed in the archive's `lifo-snapshot.json` manifest.
   *
   * Defaults to the box's `cwd` + `env`, which is what makes one snapshot file
   * portable across the browser, Node and the CLI. Pass extra fields to add to
   * it, or `false` for a files-only archive.
   */
  metadata?: false | Omit<Partial<SnapshotMetadata>, 'version' | 'savedAt'>;
}

export interface SandboxFs {
  readFile(path: string): Promise<string>;
  readFile(path: string, encoding: null): Promise<Uint8Array>;
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
  readdir(path: string): Promise<Array<{ name: string; type: 'file' | 'directory' | 'symlink' }>>;
  stat(path: string): Promise<{ type: 'file' | 'directory'; size: number; mtime: number }>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  rm(path: string, options?: { recursive?: boolean }): Promise<void>;
  exists(path: string): Promise<boolean>;
  rename(oldPath: string, newPath: string): Promise<void>;
  cp(src: string, dest: string): Promise<void>;
  writeFiles(files: Array<{ path: string; content: string | Uint8Array }>): Promise<void>;
  /** Export the VFS as a tar.gz snapshot (optionally excluding paths). */
  exportSnapshot(options?: SnapshotOptions): Promise<Uint8Array>;
  /** Restore VFS from a tar.gz snapshot */
  importSnapshot(data: Uint8Array | ReadableStream<Uint8Array>): Promise<SnapshotMetadata | null>;
}

// ─── Internal types for Sandbox internals ───

export interface SandboxInternals {
  kernel: Kernel;
  shell: Shell;
}
