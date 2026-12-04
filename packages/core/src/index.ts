// Sandbox (high-level API)
export { Sandbox, WorkerSandbox, serveSandbox, lockDownCredentials, RpcChannel, openBoxFrame, serveBoxFrame, serveSandboxWhenConnected } from './sandbox/index.js';
export type { WorkerSandboxOptions, HostCommand, HostCommandContext, ServeSandboxOptions, RpcEndpoint, BoxFrame, BoxFrameOptions, ServeBoxFrameOptions } from './sandbox/index.js';
export type {
	SandboxOptions,
	RunOptions,
	CommandResult,
	SandboxCommands,
	SandboxFs,
	SnapshotOptions,
	SandboxShell,
} from './sandbox/index.js';

export type { SandboxFetchInit } from './sandbox/Sandbox.js';

// Kernel
export { Kernel } from './kernel/index.js';
export type { VirtualRequest, VirtualResponse, VirtualRequestHandler } from './kernel/index.js';

// In-VM HTTP dispatch — the primitive behind sandbox.fetch() and every
// transport (service worker, blob preview, curl, tunnel).
export {
	dispatchRequest,
	waitForPort,
	LIFO_HEADER,
	DEFAULT_DISPATCH_TIMEOUT_MS,
} from './kernel/network/dispatch.js';
export type { DispatchInit, DispatchOptions, DispatchedResponse } from './kernel/network/dispatch.js';

// In-VM WebSocket: the primitive behind sandbox.connect(), shared by the
// service-worker/preview transport and the tunnel's socket stand-in.
export { openWsPipe, VirtualUpgradeSocket } from './kernel/network/ws-pipe.js';
export type { WsPipe, WsPipeHooks, WsPipeOptions } from './kernel/network/ws-pipe.js';

// Publish an in-VM port on a real host port (Node hosts — the CLI). `node:http`
// is injected rather than imported so this entry stays browser-safe.
export { exposePort } from './kernel/network/expose.js';
export type { ExposePortOptions, ExposedPort, HostHttpModule, HostHttpServer } from './kernel/network/expose.js';

// A raw TCP connection to an in-VM server (HTTP/1.1 and upgrades, as bytes) and
// name resolution against the box's /etc/hosts, for clients that bring their own
// TCP stack, like a browser engine compiled to WebAssembly.
export { openPortStream } from './kernel/network/port-stream.js';
export type { PortStream, PortStreamPeer, PortStreamOptions } from './kernel/network/port-stream.js';
export { resolveHost, parseHosts, isLoopbackAddress } from './kernel/network/hosts.js';
export type { HostResolution } from './kernel/network/hosts.js';
export type {
	VmWebSocket,
	VmMessageEvent,
	VmCloseEvent,
	SandboxConnectOptions,
} from './sandbox/vm-websocket.js';

// Network Stack
export { NetworkStack } from './kernel/network/index.js';
export type {
	IPAddress,
	SocketType,
	SocketAddress,
	NetworkInterface as INetworkInterface,
	RouteEntry,
	NetworkTunnel,
	TunnelType,
} from './kernel/network/index.js';

// Tunnels
export { VETHPair } from './kernel/network/tunnel/VETHPair.js';
export { WebSocketTunnel } from './kernel/network/tunnel/WebSocketTunnel.js';

// Bridge
export { Bridge } from './kernel/network/Bridge.js';

// VFS
export { VFS, VFSError, ErrorCode } from './kernel/vfs/index.js';
export { getMimeType, getFileCategory, isBinaryMime } from './kernel/vfs/index.js';
export { NativeFsProvider } from './kernel/vfs/index.js';
export { SqliteMountProvider, nodeSqlite, durableObjectSql } from './kernel/vfs/index.js';
export type {
  SqliteMountOptions,
  SyncSql,
  SyncSqlCursor,
  SqlValue,
  SqlRow,
  NodeSqliteDatabase,
  NodeSqliteOptions,
  DurableObjectSqlStorage,
} from './kernel/vfs/index.js';
export type {
	INode,
	Stat,
	Dirent,
	FileType,
	ErrorCodeType,
	VirtualProvider,
	MountProvider,
	NativeFsModule,
	VFSWatchEvent,
	VFSWatchListener,
	VFSEventType,
} from './kernel/vfs/index.js';

// VFS sync (full dump, incremental change stream, wire encoding)
export {
	dumpChanges,
	applyChanges,
	applyChange,
	watchChanges,
	serializeChange,
	deserializeChange,
	isExcluded,
} from './kernel/vfs/sync.js';
export type { VfsChange, SyncOptions } from './kernel/vfs/sync.js';

// VFS snapshot (tar.gz), operable on any VFS — non-blocking (yields)
export { exportVfsSnapshot, importVfsSnapshot, readSnapshotMetadata, SNAPSHOT_MANIFEST_ENTRY } from './kernel/vfs/snapshot.js';
export type { SnapshotMetadata } from './kernel/vfs/snapshot.js';
export { pruneExpoModules } from './sandbox/prune.js';
export type { PruneOptions, PruneResult } from './sandbox/prune.js';
export type { VfsSnapshotOptions } from './kernel/vfs/snapshot.js';

// Blob storage & content store
export { MemoryBlobStore, IndexedDBBlobStore, hashBytes } from './kernel/storage/index.js';
export { ContentStore, CHUNK_THRESHOLD, CHUNK_SIZE } from './kernel/storage/index.js';
export type { BlobStore } from './kernel/storage/index.js';

// Persistence
export { PersistenceManager } from './kernel/persistence/index.js';
export { IndexedDBPersistenceBackend, MemoryPersistenceBackend } from './kernel/persistence/index.js';
export type { PersistenceBackend } from './kernel/persistence/index.js';
export { serialize, deserialize } from './kernel/persistence/index.js';
export type { SerializedNode } from './kernel/persistence/index.js';

// Commands
export { CommandRegistry, createDefaultRegistry } from './commands/registry.js';
export type { CommandFallback } from './commands/registry.js';
export type {
	Command,
	CommandContext,
	CommandOutputStream,
	CommandInputStream,
} from './commands/types.js';

// Factory commands
export { createPsCommand } from './commands/system/ps.js';
export { createTopCommand } from './commands/system/top.js';
export { createKillCommand } from './commands/system/kill.js';
export { createWatchCommand } from './commands/system/watch.js';
export { createHelpCommand } from './commands/system/help.js';
export { createNodeCommand, transformEsmToCjs } from './commands/system/node.js';
export { createCurlCommand } from './commands/net/curl.js';
export { createTunnelCommandV2 } from './commands/net/tunnel-v2.js';
export { ServiceWorkerBridge } from './kernel/network/ServiceWorkerBridge.js';
export { createIfconfigCommand } from './commands/net/ifconfig.js';
export { createRouteCommand } from './commands/net/route.js';
export { createNetstatCommand } from './commands/net/netstat.js';
export { createHostCommand } from './commands/net/host.js';
export { createIPCommand } from './commands/net/ip.js';
export { createTunnelCommand } from './commands/net/tunnel.js';
export { createForwardCommand, createUnforwardCommand } from './commands/net/forward.js';
export { createPortsCommand } from './commands/net/ports.js';
export { createTestRegistryCommand } from './commands/net/test-registry.js';
export { createLifoPkgCommand, bootLifoPackages, rehydrateGlobalPackages } from './commands/system/lifo.js';
export { createNpmCommand, createNpxCommand } from './commands/system/npm.js';
export { createLogoutCommand } from './commands/system/logout.js';
export { createSystemctlCommand } from './commands/system/systemctl.js';
export { createNewtabCommand } from './commands/system/newtab.js';

// Service manager
export { ServiceManager } from './kernel/ServiceManager.js';
export type { ServiceInfo } from './kernel/ServiceManager.js';
export type { UnitFile } from './kernel/unit-parser.js';
export { parseUnitFile } from './kernel/unit-parser.js';

// Shell
export { Shell } from './shell/Shell.js';
export { JobTable } from './shell/jobs.js';
export { ProcessRegistry } from './shell/ProcessRegistry.js';
export type { Process, SpawnOptions } from './shell/ProcessRegistry.js';

// Terminal
export type { ITerminal } from './terminal/ITerminal.js';
export { HeadlessTerminal } from './sandbox/HeadlessTerminal.js';

// Lifo runtime
export { createLifoCommand, readLifoManifest } from './pkg/lifo-runtime.js';
export { registerPackageAdapter, type PackageAdapter } from './commands/system/package-adapters.js';
export type { LifoAPI, LifoPackageManifest } from './pkg/lifo-runtime.js';
export { linkPackage, unlinkPackage, loadDevLinks } from './pkg/lifo-dev.js';
export type { DevLink, DevLinksMap } from './pkg/lifo-dev.js';

// Node compatibility
export { createModuleMap, ProcessExitError } from './node-compat/index.js';
export type { NodeContext } from './node-compat/index.js';
export { Buffer } from './node-compat/buffer.js';

// Path utilities
export { resolve, dirname, join, normalize, basename, extname } from './utils/path.js';

// Color utilities
export {
	RESET,
	BOLD,
	DIM,
	ITALIC,
	UNDERLINE,
	RED,
	GREEN,
	YELLOW,
	BLUE,
	MAGENTA,
	CYAN,
	WHITE,
	BRIGHT_RED,
	BRIGHT_GREEN,
	BRIGHT_YELLOW,
	BRIGHT_BLUE,
	BRIGHT_MAGENTA,
	BRIGHT_CYAN,
	red,
	green,
	yellow,
	blue,
	magenta,
	cyan,
	bold,
	dim,
} from './utils/colors.js';

// lifo.sh account and tunnels, shared by the `lifo` command in a box and the host CLI
export {
	DEFAULT_BASE_URL,
	normalizeBaseUrl,
	loadAuth,
	resolveBaseUrl,
	saveSession,
	removeSession,
	createPkce,
	loginUrl,
	exchangeCode,
	fetchMe,
	revokeToken,
	fetchCliConfig,
} from './cloud/auth.js';
export type { AuthFile, AuthStore, Session, Pkce, CliConfig } from './cloud/auth.js';
export { runTunnel, bytesToBase64, base64ToBytes } from './cloud/tunnel-client.js';
export type {
	TunnelForwarder,
	TunnelOptions,
	TunnelPipe,
	TunnelHttpRequest,
	TunnelHttpResponse,
} from './cloud/tunnel-client.js';
export { createVmForwarder, localHeaders } from './cloud/vm-forwarder.js';
export { LifoCloud, cloudSafeEnv, CLOUD_ALWAYS_EXCLUDE } from './cloud/cloud-client.js';
export { LifoServices, ServiceError } from './cloud/services-client.js';
export type { ServiceTool, ServiceJob, ServiceResult, ServiceFile, ServiceUsage, ServicesUsage, BrowserSession } from './cloud/services-client.js';
export { setLocalTool, createRemoteToolCommand, connectServices } from './commands/system/remote-tool.js';
export type { LocalTool } from './commands/system/remote-tool.js';
export { createShellEscape } from './cloud/shell-escape.js';
export { pageAuth, setBoxAuth } from './cloud/box-auth.js';
export type { BoxAuth } from './cloud/box-auth.js';
export { setBoxNet } from './node-compat/net.js';
export type { BoxNet, BoxSocket, BoxNetConnectOptions } from './node-compat/net.js';
export type {
	CloudBoxInfo,
	CloudRuntime,
	CloudPushOptions,
	CloudExecResult,
	SnapshotSource,
	CloudShell,
	WebSocketLike,
	WebSocketConstructor,
	CloudMetrics,
	CloudMetricsPoint,
	CloudMetricsRange,
	CloudEvent,
	CloudUsage,
	CloudUsageTotals,
} from './cloud/cloud-client.js';
