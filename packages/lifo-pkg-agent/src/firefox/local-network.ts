// Local networking for Firefox: its connections resolve the way they would on a Linux machine
// running the box.
//
// Gecko brings its own TCP stack and carries every connection over one WebSocket to a WISP relay
// (a CONNECT frame per stream naming a host and port, then DATA and CLOSE frames). Instead of the
// relay's socket, its WISP client gets a RouterSocket, answered by a WispRouter in this page that
// decides per stream:
//
//   - localhost, *.localhost, 127.0.0.0/8, ::1, 0.0.0.0, and names the box's /etc/hosts maps to a
//     loopback address: the box. If a box server listens on the port, the stream's bytes go to it
//     (HTTP/1.1 and WebSocket upgrades, through core's openPortStream); if not, the stream is
//     closed at once, as a loopback connect() is refused. Never the relay, which refuses loopback.
//   - a name /etc/hosts maps to another address: the relay, connecting to that address.
//   - everything else: the relay, unchanged.
//
// /etc/hosts is read from the box on every CONNECT, so an edit applies to the next connection. The
// relay connection opens on the first outside stream and, if it drops, again on the next one (with
// a fresh URL from wispUrl), so box streams never depend on it.
import { openPortStream, resolveHost, type PortStream, type VirtualRequestHandler } from '@lifo-sh/core';

/** The slice of a box this needs. A Kernel has both. */
export interface LocalNetworkBox {
  portRegistry: Map<number, VirtualRequestHandler>;
  vfs: { readFileString(path: string): string };
}

type BoxLike = LocalNetworkBox | { kernel: LocalNetworkBox };

/**
 * Whose servers Firefox reaches on localhost: a Kernel, a Sandbox (anything with `kernel`), or a
 * getter for one, since a page may boot its box after Firefox. Read on every connection.
 */
export type BoxSource = BoxLike | (() => BoxLike | null | undefined);

export function resolveBox(src: BoxSource | undefined): LocalNetworkBox | null {
  const b = typeof src === 'function' ? src() : src;
  if (!b) return null;
  return 'kernel' in b ? b.kernel : b;
}

/** What the router needs of a relay connection: a browser WebSocket satisfies it. */
export interface RelaySocket {
  binaryType: string;
  send(data: Uint8Array): void;
  close(): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', fn: (ev: { data?: unknown }) => void): void;
}

// WISP v1 packet types and the close reasons used here.
const CONNECT = 1;
const DATA = 2;
const CLOSE = 4;
const TCP = 1;
export const CLOSE_REASON = { voluntary: 0x02, networkError: 0x03, unreachable: 0x42, refused: 0x44 } as const;

/** Largest DATA payload sent to Firefox in one frame. */
const MAX_PAYLOAD = 64 * 1024;

const enc = new TextEncoder();
const dec = new TextDecoder();

/** A frame from either side as a Uint8Array of this realm (Gecko's arrive from the iframe's). */
export function frameBytes(data: unknown): Uint8Array | null {
  if (ArrayBuffer.isView(data)) {
    const out = new Uint8Array(data.byteLength);
    out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return out;
  }
  if (data && typeof data === 'object' && 'byteLength' in data) return new Uint8Array(data as ArrayBuffer);
  return null;
}

export function wispFrame(type: number, id: number, payload?: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + (payload?.length ?? 0));
  out[0] = type;
  new DataView(out.buffer).setUint32(1, id >>> 0, true);
  if (payload) out.set(payload, 5);
  return out;
}

export function connectFrame(id: number, host: string, port: number, streamType = TCP): Uint8Array {
  const h = enc.encode(host);
  const payload = new Uint8Array(3 + h.length);
  payload[0] = streamType;
  new DataView(payload.buffer).setUint16(1, port, true);
  payload.set(h, 3);
  return wispFrame(CONNECT, id, payload);
}

export interface WispRouterOptions {
  /** The box, or null while there is none (loopback is then refused). */
  box: () => LocalNetworkBox | null;
  /** Opens a connection to the real relay, or resolves null when there is none. */
  openRelay: () => Promise<RelaySocket | null>;
  /** Hands a frame to Firefox's WISP client. */
  toClient: (frame: Uint8Array) => void;
}

type Route = { kind: 'box'; stream: PortStream } | { kind: 'relay'; relay: Relay };

interface Relay {
  ws: RelaySocket | null;
  open: boolean;
  queue: Uint8Array[];
  streams: Set<number>;
  dead: boolean;
}

/** Routes the streams of one Firefox WISP connection between the box and the relay. */
export class WispRouter {
  private readonly routes = new Map<number, Route>();
  private relay: Relay | null = null;
  private closed = false;

  constructor(private readonly opts: WispRouterOptions) {}

  /** A frame from Firefox. */
  fromClient(frame: Uint8Array): void {
    if (this.closed || frame.length < 5) return;
    const type = frame[0];
    const id = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1, true);
    if (type === CONNECT) return this.connect(id, frame);
    const route = this.routes.get(id);
    if (!route) return;
    if (type === DATA) {
      if (route.kind === 'box') route.stream.write(frame.subarray(5));
      else this.toRelay(route.relay, frame);
    } else if (type === CLOSE) {
      this.routes.delete(id);
      if (route.kind === 'box') route.stream.end();
      else {
        route.relay.streams.delete(id);
        this.toRelay(route.relay, frame);
      }
    }
  }

  /** Ends every stream and the relay connection (Firefox went away). */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const route of this.routes.values()) if (route.kind === 'box') route.stream.end();
    this.routes.clear();
    if (this.relay) this.dropRelay(this.relay, false);
  }

  private connect(id: number, frame: Uint8Array): void {
    if (frame.length < 8) return;
    const streamType = frame[5];
    const port = frame[6] | (frame[7] << 8);
    const host = dec.decode(frame.subarray(8));
    const box = this.opts.box();
    const target = streamType === TCP ? resolveHost(host, readHosts(box)) : null;
    if (target?.kind === 'loopback') return this.connectBox(id, port, box);
    // To the relay; a name /etc/hosts maps to an address connects to that address.
    const relay = this.relay && !this.relay.dead ? this.relay : this.openRelay();
    relay.streams.add(id);
    this.routes.set(id, { kind: 'relay', relay });
    this.toRelay(relay, target?.kind === 'address' ? connectFrame(id, target.address, port, streamType) : frame);
  }

  private connectBox(id: number, port: number, box: LocalNetworkBox | null): void {
    let route: Route | undefined;
    const stream = box
      ? openPortStream(box.portRegistry, port, {
          onData: (bytes) => {
            for (let i = 0; i < bytes.length; i += MAX_PAYLOAD) this.send(wispFrame(DATA, id, bytes.subarray(i, i + MAX_PAYLOAD)));
          },
          onClose: () => {
            if (this.routes.get(id) !== route) return;
            this.routes.delete(id);
            this.send(wispFrame(CLOSE, id, new Uint8Array([CLOSE_REASON.voluntary])));
          },
        })
      : null;
    if (!stream) {
      // Nothing listens there: refused, the way a real loopback refuses.
      this.send(wispFrame(CLOSE, id, new Uint8Array([CLOSE_REASON.refused])));
      return;
    }
    route = { kind: 'box', stream };
    this.routes.set(id, route);
  }

  private send(frame: Uint8Array): void {
    if (!this.closed) this.opts.toClient(frame);
  }

  private openRelay(): Relay {
    const relay: Relay = { ws: null, open: false, queue: [], streams: new Set(), dead: false };
    this.relay = relay;
    this.opts.openRelay().then(
      (ws) => {
        if (relay.dead) return ws?.close();
        if (!ws) return this.dropRelay(relay, true, CLOSE_REASON.unreachable);
        relay.ws = ws;
        ws.binaryType = 'arraybuffer';
        ws.addEventListener('open', () => {
          relay.open = true;
          for (const f of relay.queue.splice(0)) ws.send(f);
        });
        ws.addEventListener('message', (ev) => this.fromRelay(relay, ev.data));
        ws.addEventListener('close', () => this.dropRelay(relay, true));
        ws.addEventListener('error', () => {}); // a close follows
      },
      () => this.dropRelay(relay, true, CLOSE_REASON.unreachable),
    );
    return relay;
  }

  private toRelay(relay: Relay, frame: Uint8Array): void {
    if (relay.dead) return;
    if (relay.open && relay.ws) relay.ws.send(frame);
    else relay.queue.push(frame);
  }

  /** Frames from the relay go to Firefox as they are; a CLOSE also ends the route. */
  private fromRelay(relay: Relay, data: unknown): void {
    const frame = frameBytes(data);
    if (!frame || frame.length < 5) return;
    if (frame[0] === CLOSE) {
      const id = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1, true);
      relay.streams.delete(id);
      if (this.routes.get(id)?.kind === 'relay') this.routes.delete(id);
    }
    this.send(frame);
  }

  /** The relay connection ended: close its streams; the next outside stream opens a new one. */
  private dropRelay(relay: Relay, tellClient: boolean, reason: number = CLOSE_REASON.networkError): void {
    if (relay.dead) return;
    relay.dead = true;
    if (this.relay === relay) this.relay = null;
    try {
      relay.ws?.close();
    } catch {
      /* already closed */
    }
    for (const id of relay.streams) {
      const route = this.routes.get(id);
      if (route?.kind === 'relay' && route.relay === relay) this.routes.delete(id);
      if (tellClient) this.send(wispFrame(CLOSE, id, new Uint8Array([reason])));
    }
    relay.streams.clear();
    relay.queue.length = 0;
  }
}

function readHosts(box: LocalNetworkBox | null): string | null {
  if (!box) return null;
  try {
    return box.vfs.readFileString('/etc/hosts');
  } catch {
    return null;
  }
}

type Listener = (ev: { type: string; data?: unknown; code?: number; reason?: string; wasClean?: boolean }) => void;

/**
 * What Gecko's WISP client gets from `new WebSocket(url)` in place of the relay's socket: frames it
 * sends go to a WispRouter, frames the router answers arrive as message events (ArrayBuffers, as
 * with binaryType "arraybuffer"), each in a later microtask, the way a socket delivers them.
 */
export class RouterSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = 'blob';
  readonly protocol = '';
  readonly extensions = '';
  readonly bufferedAmount = 0;
  onopen: Listener | null = null;
  onmessage: Listener | null = null;
  onclose: Listener | null = null;
  onerror: Listener | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();
  readonly router: WispRouter;

  constructor(
    readonly url: string,
    opts: Omit<WispRouterOptions, 'toClient'>,
  ) {
    this.router = new WispRouter({ ...opts, toClient: (frame) => queueMicrotask(() => this.deliver(frame)) });
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.fire({ type: 'open' });
    });
  }

  send(data: unknown): void {
    if (this.readyState > 1) return;
    const frame = frameBytes(data);
    if (frame) this.router.fromClient(frame);
  }

  close(): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.router.close();
    queueMicrotask(() => this.fire({ type: 'close', code: 1000, reason: '', wasClean: true }));
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  private deliver(frame: Uint8Array): void {
    if (this.readyState !== 1) return;
    const data = frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength);
    this.fire({ type: 'message', data });
  }

  private fire(ev: Parameters<Listener>[0]): void {
    const handler = (this as unknown as Record<string, Listener | null>)[`on${ev.type}`];
    const event = { ...ev, target: this, currentTarget: this };
    try {
      handler?.call(this, event);
    } catch (e) {
      console.error(e);
    }
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) {
      try {
        fn.call(this, event);
      } catch (e) {
        console.error(e);
      }
    }
  }
}
