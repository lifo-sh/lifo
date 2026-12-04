/**
 * port-stream.ts: a raw TCP connection to an in-VM server, as bytes in and
 * bytes out.
 *
 * In-VM servers are handlers in the port registry, not sockets. A client that
 * brings its own TCP stack (a browser engine compiled to WebAssembly, a relay
 * carrying someone's connection) has only a byte stream to offer, so this plays
 * the server's side of that stream: it parses HTTP/1.1 requests out of the
 * client's bytes (keep-alive, pipelining, chunked or sized bodies), dispatches
 * each one through `dispatchRequest`, and writes the serialized response back.
 * An upgrade request (WebSocket: Vite HMR, Metro, realtime) is handed to the
 * server's upgrade handler, after which bytes pass through untouched both ways.
 *
 * `expose.ts` does the same on a Node host, where `node:http` parses for it.
 * This is the version for hosts without one.
 */

import { dispatchRequest, type DispatchOptions } from './dispatch.js';
import { deliverUpgrade, type VirtualUpgradeSocket } from './ws-pipe.js';
import { STATUS_CODES } from '../../node-compat/http.js';
import { Buffer } from '../../node-compat/buffer.js';
import type { VirtualRequestHandler } from '../index.js';

/** What the stream says to the client. */
export interface PortStreamPeer {
	/** Bytes for the client: serialized responses, or the upgraded protocol's bytes. */
	onData(bytes: Uint8Array): void;
	/** The server side is done (fires once); the client should close its end. */
	onClose(): void;
}

/** The client's side of the connection. */
export interface PortStream {
	/** Bytes from the client. */
	write(bytes: Uint8Array): void;
	/** The client closed its end. An in-flight response is still written first. */
	end(): void;
	readonly closed: boolean;
}

export type PortStreamOptions = DispatchOptions & {
	/** Largest request head accepted before answering 431 (default 64 KiB). */
	maxHeaderBytes?: number;
};

const CRLF2 = [13, 10, 13, 10];
const enc = new TextEncoder();
const latin1 = new TextDecoder('latin1');

interface ParsedHead {
	method: string;
	url: string;
	version: string;
	headers: Record<string, string>;
}

function indexOfSeq(buf: Uint8Array, seq: number[], from = 0): number {
	outer: for (let i = from; i <= buf.length - seq.length; i++) {
		for (let j = 0; j < seq.length; j++) if (buf[i + j] !== seq[j]) continue outer;
		return i;
	}
	return -1;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
	if (!a.length) return b;
	if (!b.length) return a;
	const out = new Uint8Array(a.length + b.length);
	out.set(a);
	out.set(b, a.length);
	return out;
}

function join(chunks: Uint8Array[]): Uint8Array {
	if (chunks.length === 1) return chunks[0];
	let total = 0;
	for (const c of chunks) total += c.length;
	const out = new Uint8Array(total);
	let off = 0;
	for (const c of chunks) {
		out.set(c, off);
		off += c.length;
	}
	return out;
}

function parseHead(text: string): ParsedHead | null {
	const lines = text.split('\r\n');
	const m = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+) (\S+) HTTP\/(1\.[01])$/.exec(lines[0]);
	if (!m) return null;
	const headers: Record<string, string> = {};
	for (const line of lines.slice(1)) {
		const colon = line.indexOf(':');
		if (colon <= 0) return null;
		const name = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		if (headers[name] === undefined) headers[name] = value;
		else headers[name] += name === 'cookie' ? `; ${value}` : `, ${value}`;
	}
	// A proxy-style absolute URL ("GET http://host/path") reaches the server as its path.
	let url = m[2];
	if (/^https?:\/\//i.test(url)) {
		try {
			const u = new URL(url);
			url = u.pathname + u.search;
			headers.host ??= u.host;
		} catch {
			return null;
		}
	}
	return { method: m[1], url, version: m[3], headers };
}

function hasToken(value: string | undefined, token: string): boolean {
	return !!value && value.toLowerCase().split(',').some((t) => t.trim() === token);
}

/** Response headers that describe the connection, not the response: this side owns them. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length']);

/**
 * Serialize one response. The body is always sent whole with a content-length
 * (dispatch hands back a buffered body), so a server's own chunked encoding is
 * dropped. `set-cookie`, which the VM flattens with commas, is split back into
 * one header per cookie.
 */
export function serializeResponse(
	status: number,
	headers: Record<string, string>,
	body: Uint8Array,
	opts: { head?: boolean; keepAlive: boolean },
): Uint8Array {
	const clean = (s: string) => s.replace(/[\r\n]+/g, ' ');
	const lines = [`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}`.trimEnd()];
	let serverLength: string | undefined;
	for (const [rawName, rawValue] of Object.entries(headers)) {
		const name = rawName.toLowerCase();
		if (name === 'content-length') serverLength = rawValue;
		if (HOP_BY_HOP.has(name)) continue;
		if (name === 'set-cookie') {
			for (const cookie of String(rawValue).split(/,\s*(?=[^;,=\s]+=)/)) lines.push(`set-cookie: ${clean(cookie)}`);
			continue;
		}
		lines.push(`${clean(rawName)}: ${clean(String(rawValue))}`);
	}
	const noBody = status === 204 || status === 304 || (status >= 100 && status < 200);
	if (opts.head) {
		lines.push(`content-length: ${serverLength ?? body.length}`);
	} else if (!noBody) {
		lines.push(`content-length: ${body.length}`);
	}
	lines.push(`connection: ${opts.keepAlive ? 'keep-alive' : 'close'}`);
	const headBytes = enc.encode(lines.join('\r\n') + '\r\n\r\n');
	return opts.head || noBody ? headBytes : concat(headBytes, body);
}

/** One request whose head is parsed and whose body is being read. */
interface Pending {
	head: ParsedHead;
	/** Content-length still to read, or -1 for a chunked body. */
	remaining: number;
	chunks: Uint8Array[];
	/** Chunked decoding: bytes left in the current chunk, or -1 between chunks. */
	chunkLeft: number;
	trailers: boolean;
}

/**
 * Open a raw connection to the in-VM server on `port`. Returns null when
 * nothing listens there, the way connect() is refused on a real loopback.
 * The registry is read at connect time and again for each request.
 */
export function openPortStream(
	portRegistry: Map<number, VirtualRequestHandler>,
	port: number,
	peer: PortStreamPeer,
	options: PortStreamOptions = {},
): PortStream | null {
	if (!portRegistry.has(port)) return null;
	const maxHeaderBytes = options.maxHeaderBytes ?? 64 * 1024;

	let buf: Uint8Array = new Uint8Array(0);
	let pending: Pending | null = null;
	/** Complete requests waiting their turn (pipelining), answered in order. */
	const queue: { head: ParsedHead; body: Uint8Array | undefined; upgrade?: boolean }[] = [];
	let busy = false;
	let clientEnded = false;
	let closed = false;
	/** An upgrade request is queued: later bytes belong to the new protocol, not to HTTP. */
	let upgradeQueued = false;
	let upgraded: VirtualUpgradeSocket | null = null;

	const close = () => {
		if (closed) return;
		closed = true;
		buf = new Uint8Array(0);
		queue.length = 0;
		peer.onClose();
	};
	const send = (bytes: Uint8Array) => {
		if (!closed) peer.onData(bytes);
	};
	const fail = (status: number) => {
		send(serializeResponse(status, { 'content-type': 'text/plain' }, enc.encode(`${STATUS_CODES[status]}\n`), { keepAlive: false }));
		close();
	};

	/** Parse as many complete requests out of `buf` as there are. */
	function parse(): void {
		while (!closed && !upgraded && !upgradeQueued) {
			if (!pending) {
				// Blank lines before a request line are allowed; anything else that
				// can't start a method (a TLS hello from an https:// attempt) is
				// refused now rather than waited on.
				let skip = 0;
				while (skip < buf.length && (buf[skip] === 13 || buf[skip] === 10)) skip++;
				if (skip) buf = buf.subarray(skip);
				if (!buf.length) break;
				if (!/[!#$%&'*+.^_`|~0-9A-Za-z-]/.test(String.fromCharCode(buf[0]))) return fail(400);
				const end = indexOfSeq(buf, CRLF2);
				if (end === -1) {
					if (buf.length > maxHeaderBytes) return fail(431);
					break;
				}
				if (end > maxHeaderBytes) return fail(431);
				const head = parseHead(latin1.decode(buf.subarray(0, end)));
				buf = buf.subarray(end + 4);
				if (!head) return fail(400);
				const te = head.headers['transfer-encoding'];
				const cl = head.headers['content-length'];
				let remaining = 0;
				if (te) {
					if (!hasToken(te, 'chunked')) return fail(501);
					remaining = -1;
				} else if (cl !== undefined) {
					if (!/^\d+$/.test(cl)) return fail(400);
					remaining = Number(cl);
				}
				if (hasToken(head.headers.expect, '100-continue') && remaining !== 0) {
					send(enc.encode('HTTP/1.1 100 Continue\r\n\r\n'));
				}
				if (isUpgrade(head)) {
					// Everything after an upgrade's head belongs to the new protocol:
					// it stays in `buf` until the upgrade's turn comes.
					queue.push({ head, body: undefined, upgrade: true });
					upgradeQueued = true;
					break;
				}
				pending = { head, remaining, chunks: [], chunkLeft: -1, trailers: false };
			}
			if (!readBody(pending)) break;
			const { head, chunks } = pending;
			const body = chunks.length ? join(chunks) : undefined;
			if (head.headers['transfer-encoding']) {
				// The server gets the body whole, so it is described by its length.
				delete head.headers['transfer-encoding'];
				head.headers['content-length'] = String(body?.length ?? 0);
			}
			queue.push({ head, body });
			pending = null;
		}
		if (!closed) void pump();
	}

	/** Advance the pending request's body; true once it is complete. */
	function readBody(p: Pending): boolean {
		if (p.remaining >= 0) {
			const take = Math.min(p.remaining, buf.length);
			if (take) p.chunks.push(buf.slice(0, take));
			buf = buf.subarray(take);
			p.remaining -= take;
			return p.remaining === 0;
		}
		for (;;) {
			if (p.trailers) {
				// Trailer fields end with an empty line; they're read and dropped.
				const eol = indexOfSeq(buf, [13, 10]);
				if (eol === -1) return false;
				buf = buf.subarray(eol + 2);
				if (eol === 0) return true;
				continue;
			}
			if (p.chunkLeft === -1) {
				const eol = indexOfSeq(buf, [13, 10]);
				if (eol === -1) return false;
				const size = parseInt(latin1.decode(buf.subarray(0, eol)).split(';')[0].trim(), 16);
				buf = buf.subarray(eol + 2);
				if (Number.isNaN(size)) {
					fail(400);
					return false;
				}
				if (size === 0) {
					p.trailers = true;
					continue;
				}
				p.chunkLeft = size;
			}
			const take = Math.min(p.chunkLeft, buf.length);
			if (take) p.chunks.push(buf.slice(0, take));
			buf = buf.subarray(take);
			p.chunkLeft -= take;
			if (p.chunkLeft > 0) return false;
			if (buf.length < 2) return false; // the CRLF after the chunk data
			buf = buf.subarray(2);
			p.chunkLeft = -1;
		}
	}

	function isUpgrade(head: ParsedHead): boolean {
		return !!head.headers.upgrade && hasToken(head.headers.connection, 'upgrade');
	}

	function keepAliveFor(head: ParsedHead): boolean {
		const conn = head.headers.connection;
		if (hasToken(conn, 'close')) return false;
		return head.version === '1.1' || hasToken(conn, 'keep-alive');
	}

	/** Answer queued requests one at a time, in arrival order. */
	async function pump(): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			while (!closed && queue.length) {
				const { head, body, upgrade } = queue.shift()!;
				if (upgrade && startUpgrade(head)) return;
				if (!portRegistry.has(port)) {
					// The server stopped since this connection opened: drop the
					// connection the way a closed listener would.
					close();
					return;
				}
				const res = await dispatchRequest(portRegistry, port, { method: head.method, url: head.url, headers: head.headers, body }, options);
				if (closed) return;
				// An upgrade nobody took was answered as a plain request; its connection
				// can't go back to HTTP, so it closes.
				const keepAlive = keepAliveFor(head) && !upgrade && !(clientEnded && !queue.length && !pending && !buf.length);
				send(serializeResponse(res.statusCode, res.headers, res.bodyBytes, { head: head.method === 'HEAD', keepAlive }));
				if (!keepAlive) {
					close();
					return;
				}
			}
			if (clientEnded && !pending) close();
		} finally {
			busy = false;
		}
	}

	/** Hand the connection to the server's upgrade handler. False when it has none. */
	function startUpgrade(head: ParsedHead): boolean {
		const socket = deliverUpgrade(
			portRegistry,
			port,
			{ method: head.method, url: head.url, headers: head.headers },
			new Uint8Array(0),
			{ write: (bytes) => send(bytes), close: () => close() },
		);
		if (!socket) return false;
		upgraded = socket;
		// Bytes the client sent behind the request (rare: clients wait for the 101).
		const rest = buf;
		buf = new Uint8Array(0);
		if (rest.length) queueMicrotask(() => socket.emit('data', Buffer.from(rest)));
		if (clientEnded) queueMicrotask(() => socket.destroy());
		return true;
	}

	return {
		write(bytes: Uint8Array): void {
			if (closed || !bytes.length) return;
			if (upgraded) {
				// Emit a Buffer: in-VM ws servers read frames with Buffer methods.
				upgraded.emit('data', Buffer.from(bytes));
				return;
			}
			buf = concat(buf, bytes.slice());
			parse();
		},
		end(): void {
			if (closed || clientEnded) return;
			clientEnded = true;
			if (upgraded) {
				upgraded.destroy();
				return;
			}
			if (!busy && !queue.length) close();
		},
		get closed() {
			return closed;
		},
	};
}
