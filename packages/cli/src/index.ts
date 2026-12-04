/**
 * index.ts — lifo CLI entry point
 *
 * Commands
 * ────────
 *   lifo                          Interactive shell (ephemeral, exits with terminal)
 *   lifo --mount <path>           Interactive shell with host directory mounted at /mnt/host
 *
 *   lifo new [--mount <path>]     Boot a new VM daemon and immediately attach to it.
 *                                 Ctrl+D or `exit` detaches; VM keeps running.
 *
 *   lifo --detach [--mount <path>] Boot a VM daemon in the background, print its ID,
 *                                  return to the host shell immediately.
 *
 *   lifo list                     List all running (and dead) VM sessions.
 *   lifo attach <id>              Wire this terminal to an existing VM.
 *   lifo stop <id>                Send SIGTERM to the daemon and remove session files.
 *
 *   lifo login / logout / whoami  Log in to lifo.sh in the browser (see auth.ts).
 *                                 --base-url <url> or --local (http://localhost:3000)
 *                                 picks the website; the last login becomes the default.
 *   lifo tunnel <port> [--name n] Put localhost:<port> on a public URL (see tunnel.ts).
 *
 * Port forwarding
 * ───────────────
 *   --expose <vmPort>[:<hostPort>]   Publish an in-VM port on a real host port.
 *                                    Repeatable. hostPort defaults to vmPort.
 *
 *     lifo --expose 3000             in-VM 3000 -> http://127.0.0.1:3000
 *     lifo --expose 3000:5000        in-VM 3000 -> http://127.0.0.1:5000
 *     lifo --detach --expose 5173    works for background sessions too
 *
 *   Loopback only, and forwards HTTP and WebSockets (so a dev server's HMR
 *   works). This is NOT the same as `tunnel`: the in-shell `tunnel` command
 *   shares an in-VM port PUBLICLY through the lifo.sh relay, whereas --expose
 *   binds a local socket with no relay and no network. They compose — expose a
 *   port locally, then `lifo tunnel <hostPort>` to share it.
 *
 * Internal flag (not user-facing):
 *   lifo --daemon --id <id> --mount <path>
 *                                 Runs as the background daemon process.
 *                                 Spawned by startDaemon(); should not be called directly.
 *
 * Architecture overview
 * ─────────────────────
 *   Host terminal
 *     └─ lifo new / lifo attach <id>   (attach.ts: attachToSession)
 *          └─ Unix socket ~/.lifo/sessions/<id>.sock
 *               └─ Daemon process (index.ts: runDaemon)
 *                    ├─ DaemonTerminal  (multiplexes socket clients ↔ Shell)
 *                    ├─ Kernel + VFS
 *                    └─ Shell
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	Kernel,
	Shell,
	NativeFsProvider,
	createDefaultRegistry,
	createLifoPkgCommand,
	createNpmCommand,
	createNpxCommand,
	createPsCommand,
	createTopCommand,
	createKillCommand,
	createWatchCommand,
	createHelpCommand,
	createNodeCommand,
	createCurlCommand,
	rehydrateGlobalPackages,
	exposePort,
	exportVfsSnapshot,
	importVfsSnapshot,
	readSnapshotMetadata,
} from '@lifo-sh/core';
import type { ExposedPort } from '@lifo-sh/core';
import * as nodeHttp from 'node:http';
import { NodeTerminal } from './NodeTerminal.js';
import { DaemonTerminal } from './DaemonTerminal.js';
import { handleLogin, handleLogout, handleWhoami, boxAuthEnv } from './auth.js';
import { SESSIONS_DIR, writeSession, deleteSession, readSession, listSessions } from './session.js';
import { startDaemon } from './daemon.js';
import { attachToSession, attachViaTcp } from './attach.js';
import {
	SNAPSHOTS_DIR,
	requestSnapshot,
	writeSnapshotArchive,
	readSnapshotArchive,
	listSnapshots,
} from './snapshot.js';
import { handleTunnel } from './tunnel.js';
import { handleCloud } from './cloud.js';
import WebSocketImpl from 'ws';
import type { Command, CommandRegistry } from '@lifo-sh/core';
import { registerPackageAdapter } from '@lifo-sh/core';
import nextAdapter from 'lifo-adapter-next';

import { parseExpose, type ExposeMapping } from './args.js';
import { serialize, deserialize } from '@lifo-sh/core';

// `lifo tunnel` inside a box uses the global WebSocket, which Node only has from 22 on.
(globalThis as { WebSocket?: unknown }).WebSocket ??= WebSocketImpl;

/**
 * `tunnel <port>` inside the box: shorthand for `lifo tunnel <port>`, which shares a
 * port of THIS BOX publicly (core's lifo-cloud.ts). To share a host port, run
 * `lifo-sh tunnel <port>` on the host instead.
 */
function createBoxTunnelAlias(registry: CommandRegistry): Command {
	return async (ctx) => {
		const lifo = await registry.resolve('lifo');
		if (!lifo) {
			ctx.stderr.write('tunnel: the lifo command is not available\n');
			return 1;
		}
		return lifo({ ...ctx, args: ['tunnel', ...ctx.args] });
	};
}

/**
 * git, vi, nano, less, python (with pip), bun (with bunx) and browser in every box this CLI starts. Core leaves
 * them out to stay small (they are `lifo install` packages); each loads the first time it runs.
 * `browser` drives a real Chromium on Lifo's Browser service with this login (or any CDP endpoint
 * in BROWSER_WS_ENDPOINT); Node has no DOMParser for the text browser, so there is no fallback.
 */
const DEFAULT_PACKAGES: Record<string, () => Promise<{ default: Command }>> = {
	git: () => import('lifo-pkg-git') as Promise<{ default: Command }>,
	vi: () => import('lifo-pkg-vi') as Promise<{ default: Command }>,
	vim: () => import('lifo-pkg-vi') as Promise<{ default: Command }>,
	nano: () => import('lifo-pkg-nano') as Promise<{ default: Command }>,
	less: () => import('lifo-pkg-less') as Promise<{ default: Command }>,
	python: () => import('lifo-pkg-python') as Promise<{ default: Command }>,
	python3: () => import('lifo-pkg-python') as Promise<{ default: Command }>,
	pip: () => import('lifo-pkg-python/pip') as Promise<{ default: Command }>,
	pip3: () => import('lifo-pkg-python/pip') as Promise<{ default: Command }>,
	bun: () => import('lifo-pkg-bun') as Promise<{ default: Command }>,
	bunx: () => import('lifo-pkg-bun/bunx') as Promise<{ default: Command }>,
	browser: () => import('lifo-pkg-agent/chromium').then((m) => ({ default: m.createChromiumBrowserCommand() as unknown as Command })),
};

function registerDefaultPackages(registry: CommandRegistry): void {
	// Next.js with webpack, its turbopack.rules carried over (lifo-adapter-next).
	registerPackageAdapter(nextAdapter);
	for (const [name, load] of Object.entries(DEFAULT_PACKAGES)) {
		if (registry.has(name)) continue; // installed with `lifo install`: that one wins
		registry.register(name, async (ctx) => (await load()).default(ctx));
	}
}

// ─── CLI argument parsing ──────────────────────────────────────────────────────

/**
 * All recognised user-facing subcommands. Used by getEffectiveArgs() to find
 * where the real user input starts when pnpm dev mode injects extra args.
 */
const SUBCOMMANDS = new Set(['login', 'logout', 'whoami', 'list', 'attach', 'stop', 'new', 'snapshot', 'tunnel', 'cloud', 'help']);

/**
 * Returns the user-facing args, stripping any leading positional args that
 * were injected by the pnpm dev script.
 *
 * Problem: `pnpm dev:cli lifo-sh list` expands to `tsx src/index.ts lifo-sh list`
 * so process.argv[2] is "lifo-sh" (the package name), not the subcommand.
 *
 * Fix: scan forward from argv[2] and skip any args that are neither a known
 * subcommand nor a flag (starts with `-`). The first recognised token onwards
 * is what the user actually typed.
 *
 * In production (`node dist/index.js list`) there are no injected args so
 * the scan finds "list" at position 0 immediately and nothing is stripped.
 */
function getEffectiveArgs(): string[] {
	const args = process.argv.slice(2);
	const start = args.findIndex(a => a.startsWith('-') || SUBCOMMANDS.has(a));
	return start >= 0 ? args.slice(start) : args;
}

interface CliOptions {
	mount?: string;
	detach?: boolean;
	/** TCP port for remote attach. Daemon listens on both Unix socket AND this port. */
	port?: number;
	/** Internal flag — marks the process as a background daemon. Not user-facing. */
	daemon?: boolean;
	/** Internal flag — the session ID passed to the daemon by startDaemon(). */
	id?: string;
	/** Internal flag — path to a snapshot JSON file to restore on daemon boot. */
	snapshot?: string;
	/**
	 * Publish in-VM ports on real host ports: `--expose 3000` or
	 * `--expose 3000:8080` (vmPort:hostPort). Repeatable.
	 */
	expose?: ExposeMapping[];
}

/**
 * Publish each `--expose vmPort[:hostPort]` mapping on the host.
 *
 * Bound BEFORE the shell starts, so a forwarder is already listening when the
 * user runs their dev server — a request that arrives first gets a 404 with
 * `x-lifo: no-server` rather than a connection refused, which reads better while
 * a server is still booting.
 *
 * A mapping that can't bind (port in use) is reported and skipped rather than
 * taking the whole session down: losing one forward shouldn't cost you the box.
 */
async function startExposedPorts(
	kernel: Kernel,
	mappings: ExposeMapping[] | undefined,
	write: (text: string) => void,
): Promise<ExposedPort[]> {
	if (!mappings || mappings.length === 0) return [];
	const opened: ExposedPort[] = [];
	for (const { vmPort, hostPort } of mappings) {
		try {
			const exposed = await exposePort(kernel.portRegistry, { vmPort, hostPort, http: nodeHttp });
			opened.push(exposed);
			write(`Exposed in-VM port ${vmPort} at ${exposed.url}\n`);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			write(`Warning: could not expose ${vmPort} on host port ${hostPort}: ${message}\n`);
		}
	}
	return opened;
}

function parseArgs(args: string[]): CliOptions {
	const opts: CliOptions = {};
	for (let i = 0; i < args.length; i++) {
		if ((args[i] === '--mount' || args[i] === '-m') && args[i + 1]) {
			opts.mount = path.resolve(args[i + 1]!);
			i++;
		} else if (args[i] === '--detach' || args[i] === '-d') {
			opts.detach = true;
		} else if (args[i] === '--port' && args[i + 1]) {
			const p = parseInt(args[i + 1]!, 10);
			if (isNaN(p) || p < 1 || p > 65535) {
				console.error(`Error: --port must be a number between 1 and 65535`);
				process.exit(1);
			}
			opts.port = p;
			i++;
		} else if (args[i] === '--expose' && args[i + 1]) {
			const mapping = parseExpose(args[i + 1]!);
			if (!mapping) {
				console.error(`Error: --expose expects <vmPort> or <vmPort>:<hostPort>, got "${args[i + 1]}"`);
				process.exit(1);
			}
			(opts.expose ??= []).push(mapping);
			i++;
		} else if (args[i] === '--daemon') {
			opts.daemon = true;
		} else if (args[i] === '--id' && args[i + 1]) {
			opts.id = args[i + 1]!;
			i++;
		} else if (args[i] === '--snapshot' && args[i + 1]) {
			opts.snapshot = args[i + 1]!;
			i++;
		}
	}
	return opts;
}

// ─── Subcommand: list ─────────────────────────────────────────────────────────

/** Prints a table of all sessions from ~/.lifo/sessions/, with liveness check. */
function handleList(): void {
	const sessions = listSessions();
	if (sessions.length === 0) {
		console.log('No running VMs.');
		return;
	}
	const now = Date.now();
	const showPort = sessions.some(s => s.port !== undefined);
	const header = showPort
		? 'ID       UPTIME   PORT   MOUNT                              STATUS'
		: 'ID       UPTIME   MOUNT                              STATUS';
	console.log(header);
	for (const s of sessions) {
		const uptimeMs = now - new Date(s.startedAt).getTime();
		const uptimeSec = Math.floor(uptimeMs / 1000);
		const uptime =
			uptimeSec < 60
				? `${uptimeSec}s`
				: uptimeSec < 3600
					? `${Math.floor(uptimeSec / 60)}m`
					: `${Math.floor(uptimeSec / 3600)}h`;
		const mount = s.mountPath.padEnd(34).slice(0, 34);
		const status = s.alive ? 'running' : 'dead';
		if (showPort) {
			const port = s.port !== undefined ? String(s.port).padEnd(6) : '      ';
			console.log(`${s.id.padEnd(8)} ${uptime.padEnd(8)} ${port} ${mount} ${status}`);
		} else {
			console.log(`${s.id.padEnd(8)} ${uptime.padEnd(8)} ${mount} ${status}`);
		}
	}
}

// ─── Subcommand: stop ─────────────────────────────────────────────────────────

/**
 * Gracefully shuts down a VM by sending SIGTERM to its daemon process,
 * then removes the session files. The daemon's SIGTERM handler closes the
 * socket server and calls process.exit(0).
 */
function handleStop(id: string): void {
	const session = readSession(id);
	if (!session) {
		console.error(`No session found with id: ${id}`);
		process.exit(1);
	}
	try {
		process.kill(session.pid, 'SIGTERM');
	} catch {
		// Process may have already died (crash, manual kill, etc.) — that's fine,
		// we still want to clean up the stale session files below.
	}
	deleteSession(id);
	console.log(`Stopped VM ${id}`);
}

// ─── Daemon mode (internal) ───────────────────────────────────────────────────

/**
 * Runs the lifo kernel + shell as a headless background daemon.
 *
 * This function is only ever entered when the process was spawned by
 * startDaemon() with the hidden `--daemon` flag. It should never be called
 * directly by users.
 *
 * Startup sequence:
 *   1. Boot kernel and mount the host directory at /mnt/host.
 *   2. Create a DaemonTerminal (socket-backed ITerminal).
 *   3. Build and start the Shell.
 *   4. Start a Unix socket server and write the session file so the parent
 *      process (and future `lifo attach` calls) can find us.
 *
 * Shutdown:
 *   SIGTERM / SIGHUP → close socket server + delete session files + exit.
 *   `exit` typed in the shell → disconnects all clients, VM keeps running.
 */
async function runDaemon(
	id: string,
	mountPath: string,
	port?: number,
	snapshotPath?: string,
	/** `--expose` mappings; bound here because the daemon owns the kernel. */
	expose?: ExposeMapping[],
): Promise<void> {
	const socketPath = path.join(SESSIONS_DIR, `${id}.sock`);

	fs.mkdirSync(SESSIONS_DIR, { recursive: true });

	// Remove a stale socket left by a previously crashed daemon with this ID.
	try { fs.unlinkSync(socketPath); } catch { /* ok if it doesn't exist */ }

	const daemonTerminal = new DaemonTerminal();

	// ── Kernel ────────────────────────────────────────────────────────────────
	const kernel = new Kernel();
	await kernel.boot({ persist: false }); // in-memory VFS; state lives in this process

	// Host port forwards for a detached session. Messages go to stderr because
	// stdout belongs to the daemon protocol.
	const exposedPorts = await startExposedPorts(kernel, expose, (t) => process.stderr.write(t));

	// Read the snapshot archive ONCE up-front, then immediately delete it: the
	// daemon only needs it during startup and it shouldn't linger on disk.
	let snapshotBytes: Uint8Array | null = null;
	if (snapshotPath) {
		try {
			snapshotBytes = readSnapshotArchive(snapshotPath);
		} catch (err: any) {
			process.stderr.write(`Warning: failed to read snapshot: ${err.message}\n`);
		} finally {
			try { fs.unlinkSync(snapshotPath); } catch { /* already gone — that's fine */ }
		}
	}

	// Restore VFS from snapshot before mounting the host directory.
	// Restored with the same importVfsSnapshot() the browser uses, so a snapshot
	// taken in either place restores in the other. The manifest carries cwd/env.
	let restored: Awaited<ReturnType<typeof importVfsSnapshot>> = null;
	if (snapshotBytes) {
		try {
			restored = await importVfsSnapshot(kernel.vfs, snapshotBytes);
		} catch (err: any) {
			process.stderr.write(`Warning: failed to restore snapshot: ${err.message}\n`);
		}
	}

	const MOUNT_PATH = '/mnt/host';
	kernel.vfs.mkdir('/mnt', { recursive: true });
	const nativeProvider = new NativeFsProvider(mountPath, fs);
	kernel.vfs.mount(MOUNT_PATH, nativeProvider);

	// ── Shell ─────────────────────────────────────────────────────────────────
	const registry = createDefaultRegistry();
	rehydrateGlobalPackages(kernel.vfs, registry);

	const env = kernel.getDefaultEnv();
	env.PWD = MOUNT_PATH;          // start the shell inside the mounted directory
	env.LIFO_HOST_DIR = mountPath; // expose host path for scripts that need it

	// Overlay env from the snapshot manifest, if the archive carried one.
	if (restored?.env && typeof restored.env === 'object') {
		for (const [k, v] of Object.entries(restored.env)) {
			if (k !== 'LIFO_HOST_DIR' && k !== 'LIFO_AUTH_TOKEN' && k !== 'LIFO_TOKEN_PATH' && k !== 'LIFO_BASE_URL') {
				env[k] = v;
			}
		}
	}

	// The host's lifo.sh login, so `lifo tunnel` in the box works without logging in again.
	Object.assign(env, await boxAuthEnv());

	const shell = new Shell(daemonTerminal, kernel.vfs, registry, env, kernel.processRegistry);

	// ps/top/kill take the PROCESS REGISTRY, not the job table — passing the job
	// table made them throw `processRegistry.getAll is not a function`.
	const processRegistry = shell.getProcessRegistry();
	registry.register('ps', createPsCommand(processRegistry));
	registry.register('top', createTopCommand(processRegistry));
	registry.register('kill', createKillCommand(processRegistry));
	registry.register('watch', createWatchCommand(registry));
	registry.register('help', createHelpCommand(registry));
	registry.register('node', createNodeCommand(kernel));
	registry.register('curl', createCurlCommand(kernel));
	registry.register('tunnel', createBoxTunnelAlias(registry));
	registerDefaultPackages(registry);

	const npmShellExecute = async (
		cmd: string,
		cmdCtx: { cwd: string; env: Record<string, string>; stdout: { write: (s: string) => void }; stderr: { write: (s: string) => void } },
	) => {
		const result = await shell.execute(cmd, {
			cwd: cmdCtx.cwd,
			env: cmdCtx.env,
			onStdout: (data: string) => cmdCtx.stdout.write(data),
			onStderr: (data: string) => cmdCtx.stderr.write(data),
		});
		return result.exitCode;
	};
	registry.register('npm', createNpmCommand(registry, npmShellExecute));
	registry.register('npx', createNpxCommand(registry, npmShellExecute));
	registry.register('lifo', createLifoPkgCommand(registry, npmShellExecute, kernel));

	await shell.sourceFile('/etc/profile');
	await shell.sourceFile(env.HOME + '/.bashrc');

	// Restore CWD from the snapshot manifest — only if it exists in the VFS.
	const snapshotCwd = restored?.cwd;
	if (snapshotCwd && kernel.vfs.exists(snapshotCwd)) {
		shell.setCwd(snapshotCwd);
	}

	// Override `exit` to detach all clients instead of killing the daemon.
	// This matches Docker's behaviour: exiting an attached session drops you
	// back to the host shell but the container (VM) stays alive.
	// To actually kill the VM, use `lifo stop <id>`.
	(shell as any).builtins.set('exit', async () => {
		daemonTerminal.disconnectAllClients();
		return 0;
	});

	// Register snapshot handler — responds to one-shot { type: "snapshot" } requests.
	// Uses setImmediate to yield the event loop before the CPU-heavy serialize()
	// so in-flight shell output isn't delayed for other attached clients.
	daemonTerminal.onSnapshot((socket) => {
		// The archive is built HERE, in the process that owns the VFS, using the
		// same exportVfsSnapshot() the browser uses — so one format serves every
		// environment. base64 because the daemon protocol is newline-delimited JSON.
		void (async () => {
			try {
				const bytes = await exportVfsSnapshot(kernel.vfs, {
					metadata: { cwd: shell.getCwd(), env: shell.getEnv(), mountPath },
				});
				socket.write(JSON.stringify({
					type: 'snapshot-data',
					format: 'tar.gz',
					data: Buffer.from(bytes).toString('base64'),
					cwd: shell.getCwd(),
					env: shell.getEnv(),
					mountPath,
				}) + '\n');
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				socket.write(JSON.stringify({ type: 'snapshot-error', error: message }) + '\n');
			} finally {
				socket.end();
			}
		})();
	});

	// ── Socket server ─────────────────────────────────────────────────────────
	const motd = kernel.vfs.readFileString('/etc/motd');
	const motdText = motd.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');

	/** Shared client handler — identical logic for Unix and TCP clients. */
	function handleClient(socket: net.Socket) {
		// Greet each newly attached client with the MOTD and mount info.
		const mountInfo = `\x1b[2mMounted: ${mountPath} -> ${MOUNT_PATH}\x1b[0m\r\n`;
		const welcome = JSON.stringify({ type: 'output', data: motdText + mountInfo }) + '\n';
		socket.write(welcome);
		daemonTerminal.addClient(socket);
	}

	const server = net.createServer(handleClient);

	// Start listening BEFORE writing the session file so the parent process
	// (polling for the session JSON) doesn't see a partially-ready daemon.
	await new Promise<void>((resolve) => server.listen(socketPath, resolve));

	// Restrict the socket to the owner only — other users on the same system
	// should not be able to attach to this VM.
	try { fs.chmodSync(socketPath, 0o600); } catch { /* non-fatal on odd filesystems */ }

	// Optionally also bind a TCP server so remote clients can attach directly
	// without needing access to the Unix socket file.
	// WARNING: unauthenticated — only use on trusted networks.
	let tcpServer: net.Server | undefined;
	if (port !== undefined) {
		tcpServer = net.createServer(handleClient);
		// Try IPv6 wildcard first (dual-stack on most systems). Fall back to IPv4
		// wildcard if the host has IPv6 disabled.
		try {
			await new Promise<void>((resolve, reject) => {
				tcpServer!.once('error', reject);
				tcpServer!.listen(port, '::', resolve);
			});
		} catch {
			await new Promise<void>((resolve, reject) => {
				tcpServer!.once('error', reject);
				tcpServer!.listen(port, '0.0.0.0', resolve);
			});
		}
	}

	// Now that the socket is ready, register ourselves in the session registry.
	writeSession({ id, pid: process.pid, socketPath, mountPath, startedAt: new Date().toISOString(), port });

	shell.start();

	// ── Shutdown handler ──────────────────────────────────────────────────────
	function shutdown() {
		for (const exposed of exposedPorts) void exposed.close();
		server.close();           // stop accepting new connections on Unix socket
		tcpServer?.close();       // stop accepting new connections on TCP (if any)
		deleteSession(id);        // clean up ~/.lifo/sessions/<id>.{json,sock}
		process.exit(0);
	}

	process.on('SIGTERM', shutdown); // sent by `lifo stop <id>`
	process.on('SIGHUP', shutdown); // sent when parent terminal closes
}

// ─── Interactive mode (default) ───────────────────────────────────────────────

/**
 * The original lifo behaviour: boot a kernel+shell attached directly to the
 * current terminal. The session is ephemeral — it dies when the terminal closes.
 * No background daemon, no socket, no session file.
 */
async function runInteractive(opts: CliOptions): Promise<void> {
	const terminal = new NodeTerminal();

	let hostDir: string;
	let isTempSession = false;

	if (opts.mount) {
		if (!fs.existsSync(opts.mount)) {
			console.error(`Error: mount path does not exist: ${opts.mount}`);
			process.exit(1);
		}
		if (!fs.statSync(opts.mount).isDirectory()) {
			console.error(`Error: mount path is not a directory: ${opts.mount}`);
			process.exit(1);
		}
		hostDir = opts.mount;
	} else {
		// No mount path given — create a throwaway temp directory.
		hostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifo-'));
		isTempSession = true;
	}

	const kernel = new Kernel();
	await kernel.boot({ persist: false });

	// Host port forwards, bound before the shell so they're already listening
	// when the user starts a dev server.
	const exposedPorts = await startExposedPorts(kernel, opts.expose, (t) => process.stdout.write(t));

	const MOUNT_PATH = '/mnt/host';
	kernel.vfs.mkdir('/mnt', { recursive: true });
	const nativeProvider = new NativeFsProvider(hostDir, fs);
	kernel.vfs.mount(MOUNT_PATH, nativeProvider);

	const registry = createDefaultRegistry();
	rehydrateGlobalPackages(kernel.vfs, registry);

	const env = kernel.getDefaultEnv();
	env.PWD = MOUNT_PATH;
	env.LIFO_HOST_DIR = hostDir;

	// The host's lifo.sh login, so `lifo tunnel` in the box works without logging in again.
	Object.assign(env, await boxAuthEnv());

	const shell = new Shell(terminal, kernel.vfs, registry, env, kernel.processRegistry);

	// ps/top/kill take the PROCESS REGISTRY, not the job table — passing the job
	// table made them throw `processRegistry.getAll is not a function`.
	const processRegistry = shell.getProcessRegistry();
	registry.register('ps', createPsCommand(processRegistry));
	registry.register('top', createTopCommand(processRegistry));
	registry.register('kill', createKillCommand(processRegistry));
	registry.register('watch', createWatchCommand(registry));
	registry.register('help', createHelpCommand(registry));
	registry.register('node', createNodeCommand(kernel));
	registry.register('curl', createCurlCommand(kernel));
	registry.register('tunnel', createBoxTunnelAlias(registry));
	registerDefaultPackages(registry);

	const npmShellExecute = async (
		cmd: string,
		cmdCtx: { cwd: string; env: Record<string, string>; stdout: { write: (s: string) => void }; stderr: { write: (s: string) => void } },
	) => {
		const result = await shell.execute(cmd, {
			cwd: cmdCtx.cwd,
			env: cmdCtx.env,
			onStdout: (data: string) => cmdCtx.stdout.write(data),
			onStderr: (data: string) => cmdCtx.stderr.write(data),
		});
		return result.exitCode;
	};
	registry.register('npm', createNpmCommand(registry, npmShellExecute));
	registry.register('npx', createNpxCommand(registry, npmShellExecute));
	registry.register('lifo', createLifoPkgCommand(registry, npmShellExecute, kernel));

	await shell.sourceFile('/etc/profile');
	await shell.sourceFile(env.HOME + '/.bashrc');

	// In interactive mode `exit` should terminate the process entirely.
	(shell as any).builtins.set('exit', async () => {
		cleanup();
		return 0;
	});

	const motd = kernel.vfs.readFileString('/etc/motd');
	terminal.write(motd.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'));

	// 8b. Boot enabled services
	await kernel.bootServices();

	// 8c. Show the prompt and start reading keys. (Missing since the daemon refactor,
	// so `npx lifo-sh` printed the banner and then never answered.)
	shell.start();

	// 9. Override exit
	(shell as any).builtins.set(
		'exit',
		async () => {
			cleanup();
			return 0;
		},
	);

	function cleanup() {
		for (const exposed of exposedPorts) void exposed.close();
		terminal.destroy();
		if (isTempSession) {
			// Clean up the throwaway temp directory we created above.
			try { fs.rmSync(hostDir, { recursive: true, force: true }); } catch { /* best effort */ }
		}
		process.exit(0);
	}

	process.on('SIGTERM', cleanup);
	process.on('SIGHUP', cleanup);
}

const USAGE = `lifo-sh: a Linux-like OS in your terminal (https://lifo.sh)

Usage
  lifo-sh [--mount <dir>] [--expose <port>[:<hostPort>]]   a shell; exits with the terminal
  lifo-sh new [--mount <dir>] [--expose ...]                a box that keeps running; attach now
  lifo-sh --detach [--mount <dir>] [--expose ...] [--port <tcp>]   start one in the background

Boxes
  lifo-sh list                                list running boxes
  lifo-sh attach <id> | <host>:<port>         open a shell in a running box (Ctrl+D detaches)
  lifo-sh stop <id>                           stop a box

Snapshots
  lifo-sh snapshot save <id> [--output <file.tar.gz>]
  lifo-sh snapshot restore <file.tar.gz> [--mount <dir>]
  lifo-sh snapshot list

lifo.sh
  lifo-sh login [--local | --base-url <url>] [--no-browser]
  lifo-sh logout | whoami
  lifo-sh tunnel <port> [--name <name>]      put localhost:<port> on a public URL
  lifo-sh cloud push <name> --port <n>       run this directory on Lifo Cloud (lifo-sh cloud --help)
  lifo-sh cloud shell <name>                 a shell in a cloud box, like ssh (~. disconnects)
  lifo-sh cloud stats <name> | usage         CPU, requests, memory, uptime; this month's usage

Options
  --mount, -m <dir>      folder on this machine to show at /mnt/host (default: a new temp folder)
  --expose <p>[:<h>]     publish the box's port p on 127.0.0.1:h (default h = p); repeatable
  --port <tcp>           with --detach: also accept attaches over TCP (no auth; trusted networks only)
  -h, --help             this help
  -v, --version          print the version

Docs: https://github.com/lifo-sh/lifo/tree/main/docs`;

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
	// Strip any pnpm-injected package-name arg so dev and prod CLI behave the same.
	const args = getEffectiveArgs();
	const cmd = args[0];

	if (cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(USAGE); return; }
	if (cmd === '--version' || cmd === '-v') {
		const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
		console.log(pkg.version);
		return;
	}

	// ── Auth commands ──────────────────────────────────────────────────────────
	if (cmd === 'login') { await handleLogin(args.slice(1)); return; }
	if (cmd === 'logout') { await handleLogout(args.slice(1)); return; }
	if (cmd === 'whoami') { await handleWhoami(args.slice(1)); return; }
	if (cmd === 'cloud') { process.exitCode = await handleCloud(args.slice(1)); return; }

	// ── VM lifecycle commands ──────────────────────────────────────────────────
	if (cmd === 'list') { handleList(); return; }

	if (cmd === 'attach') {
		const target = args[1];
		if (!target) {
			console.error('Usage: lifo attach <id>  OR  lifo attach <host>:<port>');
			process.exit(1);
		}
		// Detect <host>:<port> pattern (e.g. "localhost:7777", "192.168.1.100:7777").
		// A bare session ID is a short hex string like "a1b2c3" — it won't contain ":".
		const tcpMatch = target.match(/^(.+):(\d+)$/);
		if (tcpMatch) {
			const host = tcpMatch[1]!;
			const port = parseInt(tcpMatch[2]!, 10);
			await attachViaTcp(host, port);
		} else {
			await attachToSession(target);
		}
		return;
	}

	if (cmd === 'stop') {
		const id = args[1];
		if (!id) { console.error('Usage: lifo stop <id>'); process.exit(1); }
		handleStop(id);
		return;
	}

	if (cmd === 'tunnel') {
		await handleTunnel(args.slice(1));
		return;
	}

	if (cmd === 'snapshot') {
		const sub = args[1];

		if (sub === 'list') {
			const snaps = listSnapshots();
			if (snaps.length === 0) {
				console.log('No snapshots found. Save one with: lifo snapshot save <id>');
			} else {
				console.log('Snapshots in ~/.lifo/snapshots/:');
				for (const s of snaps) console.log(' ', s);
			}
			return;
		}

		if (sub === 'save') {
			const id = args[2];
			if (!id) { console.error('Usage: lifo snapshot save <id> [--output <file.tar.gz>]'); process.exit(1); }

			// Parse --output from remaining args
			let outputPath: string | undefined;
			for (let i = 3; i < args.length; i++) {
				if ((args[i] === '--output' || args[i] === '-o') && args[i + 1]) {
					outputPath = path.resolve(args[i + 1]!);
					break;
				}
			}
			if (!outputPath) {
				fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
				outputPath = path.join(SNAPSHOTS_DIR, `${id}-${Date.now()}.tar.gz`);
			}

			const session = readSession(id);
			if (!session) { console.error(`No session found with id: ${id}`); process.exit(1); }

			console.log(`Requesting snapshot from VM ${id}...`);
			try {
				const archive = await requestSnapshot(session.socketPath);
				writeSnapshotArchive(archive.bytes, outputPath);
				console.log(`Snapshot saved to ${outputPath}`);
				console.log('Portable: this file also restores in the browser playground.');
			} catch (err: any) {
				console.error(`Failed to save snapshot: ${err.message}`);
				process.exit(1);
			}
			return;
		}

		if (sub === 'restore') {
			const zipPath = args[2] ? path.resolve(args[2]) : undefined;
			if (!zipPath) { console.error('Usage: lifo snapshot restore <file.tar.gz> [--mount <path>]'); process.exit(1); }
			if (!fs.existsSync(zipPath)) { console.error(`File not found: ${zipPath}`); process.exit(1); }

			// Parse --mount from remaining args
			let mountPath: string | undefined;
			for (let i = 3; i < args.length; i++) {
				if ((args[i] === '--mount' || args[i] === '-m') && args[i + 1]) {
					mountPath = path.resolve(args[i + 1]!);
					break;
				}
			}

			let archiveBytes: Uint8Array;
			let manifest: Awaited<ReturnType<typeof readSnapshotMetadata>> = null;
			try {
				archiveBytes = readSnapshotArchive(zipPath);
				manifest = await readSnapshotMetadata(archiveBytes);
			} catch (err: any) {
				console.error(`Failed to read snapshot: ${err.message}`);
				process.exit(1);
			}

			// Determine mount path: explicit flag > saved path (if it still exists) > new temp dir
			if (!mountPath) {
				if (manifest?.mountPath && fs.existsSync(manifest.mountPath) && fs.statSync(manifest.mountPath).isDirectory()) {
					mountPath = manifest.mountPath;
					console.log(`Using original mount path: ${mountPath}`);
				} else {
					mountPath = fs.mkdtempSync(path.join(os.tmpdir(), 'lifo-'));
				}
			}

			// Hand the archive itself to the daemon — no re-encoding, so the file the
			// user restores is byte-for-byte the one importVfsSnapshot() reads.
			const tmpSnap = path.join(os.tmpdir(), `lifo-snap-${Date.now()}.tar.gz`);
			fs.writeFileSync(tmpSnap, archiveBytes);

			try {
				const id = await startDaemon(mountPath, undefined, tmpSnap);
				// Daemon has fully booted and read the file by the time startDaemon() resolves.
				// Safe to delete the temp file now.
				try { fs.unlinkSync(tmpSnap); } catch { /* already deleted by daemon */ }
				console.log(`Restored VM ${id} from ${zipPath}`);
				await attachToSession(id);
			} catch (err: any) {
				console.error(`Failed to restore VM: ${err.message}`);
				try { fs.unlinkSync(tmpSnap); } catch { /* ok */ }
				process.exit(1);
			}
			return;
		}

		console.error('Usage: lifo snapshot <save|restore|list>');
		process.exit(1);
	}

	if (cmd === 'new') {
		// Boot a VM daemon and immediately attach to it in one step.
		// Equivalent to: lifo --detach && lifo attach <id>
		// Supports: lifo new [--mount <path>] [--port <n>]
		const newOpts = parseArgs(args.slice(1));
		let mountPath: string;
		if (newOpts.mount) {
			const resolved = newOpts.mount; // already path.resolve'd by parseArgs
			if (!fs.existsSync(resolved)) {
				console.error(`Error: mount path does not exist: ${resolved}`);
				process.exit(1);
			}
			if (!fs.statSync(resolved).isDirectory()) {
				console.error(`Error: mount path is not a directory: ${resolved}`);
				process.exit(1);
			}
			mountPath = resolved;
		} else {
			mountPath = fs.mkdtempSync(path.join(os.tmpdir(), 'lifo-'));
		}
		try {
			const id = await startDaemon(mountPath, newOpts.port, undefined, undefined, newOpts.expose);
			if (newOpts.port !== undefined) {
				console.log(`Started VM ${id} (TCP port: ${newOpts.port})`);
			} else {
				console.log(`Started VM ${id}`);
			}
			await attachToSession(id);
		} catch (err: any) {
			console.error(`Failed to start VM: ${err.message}`);
			process.exit(1);
		}
		return;
	}

	const opts = parseArgs(args);

	// ── Internal: daemon entry point ───────────────────────────────────────────
	// This branch is only reached when startDaemon() spawns this process with
	// --daemon. The flag is intentionally undocumented in help text.
	if (opts.daemon) {
		if (!opts.id) { console.error('--daemon requires --id'); process.exit(1); }
		if (!opts.mount) { console.error('--daemon requires --mount'); process.exit(1); }
		await runDaemon(opts.id, opts.mount, opts.port, opts.snapshot, opts.expose);
		return;
	}

	// ── --detach: boot VM in background, return immediately ───────────────────
	if (opts.detach) {
		let mountPath: string;
		let isTempMount = false;

		if (opts.mount) {
			if (!fs.existsSync(opts.mount)) {
				console.error(`Error: mount path does not exist: ${opts.mount}`);
				process.exit(1);
			}
			if (!fs.statSync(opts.mount).isDirectory()) {
				console.error(`Error: mount path is not a directory: ${opts.mount}`);
				process.exit(1);
			}
			mountPath = opts.mount;
		} else {
			mountPath = fs.mkdtempSync(path.join(os.tmpdir(), 'lifo-'));
			isTempMount = true;
		}

		try {
			const id = await startDaemon(mountPath, opts.port, undefined, undefined, opts.expose);
			const portSuffix = opts.port !== undefined ? `, TCP port: ${opts.port}` : '';
			if (isTempMount) {
				console.log(`Started VM ${id} (temp mount: ${mountPath}${portSuffix})`);
			} else {
				console.log(`Started VM ${id} (mounted: ${mountPath}${portSuffix})`);
			}
		} catch (err: any) {
			console.error(`Failed to start daemon: ${err.message}`);
			process.exit(1);
		}
		return;
	}

	// ── Default: ephemeral interactive shell ───────────────────────────────────
	await runInteractive(opts);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
