import { describe, expect, it } from 'vitest';
import { Sandbox, type VirtualRequestHandler } from '@lifo-sh/core';
import {
  CLOSE_REASON,
  RouterSocket,
  WispRouter,
  connectFrame,
  resolveBox,
  wispFrame,
  type LocalNetworkBox,
  type RelaySocket,
} from '../src/firefox/local-network.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const DATA = 2;
const CLOSE = 4;
const tick = () => new Promise((r) => setTimeout(r, 0));

interface Frame { type: number; id: number; payload: Uint8Array }
const parse = (f: Uint8Array): Frame => ({ type: f[0], id: new DataView(f.buffer, f.byteOffset).getUint32(1, true), payload: f.slice(5) });

/** A box with a server on port 3000 and an /etc/hosts that the test can edit. */
function fakeBox(hosts = '127.0.0.1 localhost\n::1 localhost\n') {
  const portRegistry = new Map<number, VirtualRequestHandler>();
  portRegistry.set(3000, (req, res) => {
    res.statusCode = 200;
    res.headers = { 'content-type': 'text/plain' };
    res.body = req.url === '/big' ? 'x'.repeat(200_000) : `hello from the box (${req.headers.host} ${req.url})`;
  });
  const box = { portRegistry, hosts, vfs: { readFileString: (p: string) => { if (p !== '/etc/hosts') throw new Error('ENOENT'); return box.hosts; } } };
  return box;
}

/** Stands in for the relay's WebSocket: records frames, opens and drops on request. */
class FakeRelay implements RelaySocket {
  binaryType = 'blob';
  sent: Frame[] = [];
  closed = false;
  private ls = new Map<string, ((ev: { data?: unknown }) => void)[]>();
  addEventListener(type: string, fn: (ev: { data?: unknown }) => void) {
    this.ls.set(type, [...(this.ls.get(type) ?? []), fn]);
  }
  send(data: Uint8Array) { this.sent.push(parse(data)); }
  close() { this.closed = true; }
  fire(type: string, data?: unknown) { for (const fn of this.ls.get(type) ?? []) fn({ data }); }
  open() { this.fire('open'); }
  /** A frame from the relay, as the ArrayBuffer a socket delivers. */
  reply(frame: Uint8Array) { this.fire('message', frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength)); }
  drop() { this.fire('close'); }
}

function setup(opts: { box?: LocalNetworkBox | null; relay?: () => FakeRelay | null } = {}) {
  const toClient: Frame[] = [];
  const relays: FakeRelay[] = [];
  const box = opts.box === undefined ? fakeBox() : opts.box;
  const router = new WispRouter({
    box: () => box,
    openRelay: async () => {
      const r = opts.relay ? opts.relay() : new FakeRelay();
      if (r) relays.push(r);
      return r;
    },
    toClient: (f) => toClient.push(parse(f)),
  });
  /** Everything the box sent on a stream, as text, once it closed. */
  const textOf = (id: number) => dec.decode(Buffer.concat(toClient.filter((f) => f.id === id && f.type === DATA).map((f) => f.payload)));
  const closeOf = (id: number) => toClient.find((f) => f.id === id && f.type === CLOSE);
  const until = async (test: () => boolean) => {
    for (let i = 0; i < 200 && !test(); i++) await tick();
    expect(test()).toBe(true);
  };
  return { router, toClient, relays, box, textOf, closeOf, until };
}

const get = (path: string, host: string) => enc.encode(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);

describe('WispRouter: the box', () => {
  it('sends a localhost stream to the box server on that port', async () => {
    const t = setup();
    t.router.fromClient(connectFrame(1, 'localhost', 3000));
    t.router.fromClient(wispFrame(DATA, 1, get('/', 'localhost:3000')));
    await t.until(() => !!t.closeOf(1));
    expect(t.textOf(1)).toMatch(/^HTTP\/1\.1 200 OK\r\n[\s\S]*\r\n\r\nhello from the box \(localhost:3000 \/\)$/);
    expect(t.closeOf(1)!.payload[0]).toBe(CLOSE_REASON.voluntary);
    expect(t.relays).toHaveLength(0);
  });

  it('treats 127.0.0.0/8, 0.0.0.0 and ::1 as the box too', async () => {
    const t = setup();
    ['127.0.0.1', '127.3.2.1', '0.0.0.0', '::1', '[::1]'].forEach((host, i) => {
      t.router.fromClient(connectFrame(10 + i, host, 3000));
      t.router.fromClient(wispFrame(DATA, 10 + i, get('/', host)));
    });
    await t.until(() => [10, 11, 12, 13, 14].every((id) => t.closeOf(id)));
    for (const id of [10, 11, 12, 13, 14]) expect(t.textOf(id)).toContain('hello from the box');
    expect(t.relays).toHaveLength(0);
  });

  it('refuses a loopback port nothing listens on at once, without the relay', () => {
    const t = setup();
    t.router.fromClient(connectFrame(2, '127.0.0.1', 4999));
    expect(t.closeOf(2)!.payload[0]).toBe(CLOSE_REASON.refused);
    expect(t.textOf(2)).toBe('');
    expect(t.relays).toHaveLength(0);
  });

  it('refuses loopback while there is no box yet', () => {
    const t = setup({ box: null });
    t.router.fromClient(connectFrame(3, 'localhost', 3000));
    expect(t.closeOf(3)!.payload[0]).toBe(CLOSE_REASON.refused);
    expect(t.relays).toHaveLength(0);
  });

  it('splits a large response into frames of at most 64 KiB', async () => {
    const t = setup();
    t.router.fromClient(connectFrame(4, 'localhost', 3000));
    t.router.fromClient(wispFrame(DATA, 4, get('/big', 'localhost:3000')));
    await t.until(() => !!t.closeOf(4));
    const frames = t.toClient.filter((f) => f.id === 4 && f.type === DATA);
    expect(frames.length).toBeGreaterThan(3);
    expect(Math.max(...frames.map((f) => f.payload.length))).toBeLessThanOrEqual(64 * 1024);
    expect(t.textOf(4).endsWith('x'.repeat(1000))).toBe(true);
  });

  it('passes a WebSocket upgrade through to the box server', async () => {
    const box = fakeBox();
    // What the VM's http module registers for a server with an 'upgrade' listener.
    (box.portRegistry as unknown as Record<symbol, Map<number, unknown>>)[Symbol.for('lifo.http.upgradeHandlers')] = new Map([
      [3000, (_req: unknown, socket: { write(s: string | Uint8Array): void; on(e: string, fn: (d: Uint8Array) => void): void }) => {
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
        socket.on('data', (d) => socket.write(`echo:${dec.decode(d)}`));
        return true;
      }],
    ]);
    const t = setup({ box });
    t.router.fromClient(connectFrame(5, 'localhost', 3000));
    t.router.fromClient(wispFrame(DATA, 5, enc.encode('GET /hmr HTTP/1.1\r\nHost: localhost:3000\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')));
    await t.until(() => t.textOf(5).includes('\r\n\r\n'));
    t.router.fromClient(wispFrame(DATA, 5, enc.encode('frame-bytes')));
    await t.until(() => t.textOf(5).endsWith('echo:frame-bytes'));
    expect(t.textOf(5)).toMatch(/^HTTP\/1\.1 101 /);
    t.router.fromClient(wispFrame(CLOSE, 5, new Uint8Array([CLOSE_REASON.voluntary])));
    expect(t.relays).toHaveLength(0);
  });
});

describe('WispRouter: /etc/hosts', () => {
  it('sends a name mapped to loopback to the box', async () => {
    const t = setup({ box: fakeBox('127.0.0.1 localhost\n127.0.0.1\tmyapp.test api.test # local apps\n') });
    t.router.fromClient(connectFrame(1, 'myapp.test', 3000));
    t.router.fromClient(wispFrame(DATA, 1, get('/x', 'myapp.test:3000')));
    await t.until(() => !!t.closeOf(1));
    expect(t.textOf(1)).toContain('hello from the box (myapp.test:3000 /x)');
    expect(t.relays).toHaveLength(0);
  });

  it('reads the file on every connection, so an edit applies to the next one', async () => {
    const box = fakeBox();
    const t = setup({ box });
    t.router.fromClient(connectFrame(1, 'later.test', 3000));
    await tick();
    expect(t.relays).toHaveLength(1); // not in the file yet: the relay
    box.hosts += '127.0.0.1 later.test\n';
    t.router.fromClient(connectFrame(2, 'later.test', 3000));
    t.router.fromClient(wispFrame(DATA, 2, get('/', 'later.test:3000')));
    await t.until(() => !!t.closeOf(2));
    expect(t.textOf(2)).toContain('hello from the box');
  });

  it('connects a name mapped to another address to that address, through the relay', async () => {
    const t = setup({ box: fakeBox('127.0.0.1 localhost\n93.184.215.14 example.test\n2001:db8::5 v6.test\n') });
    t.router.fromClient(connectFrame(7, 'example.test', 80));
    t.router.fromClient(connectFrame(8, 'v6.test', 443));
    await tick();
    t.relays[0].open();
    const [a, b] = t.relays[0].sent;
    expect(a.id).toBe(7);
    expect(dec.decode(a.payload.subarray(3))).toBe('93.184.215.14');
    expect(a.payload[1] | (a.payload[2] << 8)).toBe(80);
    expect(dec.decode(b.payload.subarray(3))).toBe('2001:db8::5');
  });
});

describe('WispRouter: the relay', () => {
  it('forwards outside streams as they are, queued until the relay opens, and relays its answers back', async () => {
    const t = setup();
    const connect = connectFrame(9, 'example.com', 443);
    t.router.fromClient(connect);
    t.router.fromClient(wispFrame(DATA, 9, enc.encode('client hello')));
    await tick();
    expect(t.relays).toHaveLength(1);
    expect(t.relays[0].binaryType).toBe('arraybuffer');
    expect(t.relays[0].sent).toHaveLength(0);
    t.relays[0].open();
    expect(t.relays[0].sent.map((f) => f.type)).toEqual([1, DATA]);
    expect(dec.decode(t.relays[0].sent[0].payload.subarray(3))).toBe('example.com');
    t.relays[0].reply(wispFrame(DATA, 9, enc.encode('server hello')));
    t.relays[0].reply(wispFrame(CLOSE, 9, new Uint8Array([CLOSE_REASON.voluntary])));
    expect(t.textOf(9)).toBe('server hello');
    expect(t.closeOf(9)).toBeTruthy();
    // A second outside stream reuses the open relay connection.
    t.router.fromClient(connectFrame(11, 'example.org', 80));
    await tick();
    expect(t.relays).toHaveLength(1);
    expect(t.relays[0].sent.at(-1)!.id).toBe(11);
  });

  it('closes the relay streams when the relay drops, and opens a new relay for the next one', async () => {
    const t = setup();
    t.router.fromClient(connectFrame(1, 'example.com', 443));
    t.router.fromClient(connectFrame(2, 'localhost', 3000));
    await tick();
    t.relays[0].open();
    t.relays[0].drop();
    expect(t.closeOf(1)!.payload[0]).toBe(CLOSE_REASON.networkError);
    expect(t.closeOf(2)).toBeUndefined(); // the box stream doesn't care
    t.router.fromClient(connectFrame(3, 'example.com', 443));
    await tick();
    expect(t.relays).toHaveLength(2);
    t.relays[1].open();
    expect(t.relays[1].sent[0].id).toBe(3);
  });

  it('fails outside streams when there is no relay, while the box keeps working', async () => {
    const t = setup({ relay: () => null });
    t.router.fromClient(connectFrame(1, 'example.com', 443));
    await t.until(() => !!t.closeOf(1));
    expect(t.closeOf(1)!.payload[0]).toBe(CLOSE_REASON.unreachable);
    t.router.fromClient(connectFrame(2, 'localhost', 3000));
    t.router.fromClient(wispFrame(DATA, 2, get('/', 'localhost')));
    await t.until(() => !!t.closeOf(2));
    expect(t.textOf(2)).toContain('hello from the box');
  });

  it('close() ends the relay connection', async () => {
    const t = setup();
    t.router.fromClient(connectFrame(1, 'example.com', 443));
    await tick();
    t.router.close();
    expect(t.relays[0].closed).toBe(true);
  });
});

describe('RouterSocket', () => {
  it('looks like an open binary WebSocket to the WISP client', async () => {
    const box = fakeBox();
    const ws = new RouterSocket('wss://local-network.lifo.invalid/wisp/', { box: () => box, openRelay: async () => null });
    const events: string[] = [];
    const messages: Frame[] = [];
    ws.binaryType = 'arraybuffer';
    ws.addEventListener('open', () => events.push('open'));
    ws.addEventListener('message', (ev) => {
      expect(ev.data).toBeInstanceOf(ArrayBuffer);
      messages.push(parse(new Uint8Array(ev.data as ArrayBuffer)));
    });
    expect(ws.readyState).toBe(0);
    await tick();
    expect(events).toEqual(['open']);
    expect(ws.readyState).toBe(1);
    // Gecko hands over views of its own buffers; a frame at an offset must still parse.
    const backing = new Uint8Array(64 + 200);
    const frame = connectFrame(1, 'localhost', 3000);
    backing.set(frame, 64);
    ws.send(backing.subarray(64, 64 + frame.length));
    ws.send(wispFrame(DATA, 1, get('/', 'localhost')));
    for (let i = 0; i < 100 && !messages.some((m) => m.type === CLOSE); i++) await tick();
    expect(dec.decode(Buffer.concat(messages.filter((m) => m.type === DATA).map((m) => m.payload)))).toContain('hello from the box');
    ws.close();
    expect(ws.readyState).toBe(3);
  });

  it('accepts a Kernel or a Sandbox (or a getter for either) as the box', () => {
    const k = fakeBox();
    expect(resolveBox(k)).toBe(k);
    expect(resolveBox({ kernel: k })).toBe(k);
    expect(resolveBox(() => ({ kernel: k }))).toBe(k);
    expect(resolveBox(() => null)).toBeNull();
    expect(resolveBox(undefined)).toBeNull();
  });
});

describe('WispRouter with a real box', () => {
  it('reaches a server started with node in a box, by localhost and by an /etc/hosts name', async () => {
    const sandbox = await Sandbox.create({ persist: false });
    try {
      sandbox.shell.execute(`node -e "require('http').createServer((q,s)=>s.end('hello from the box')).listen(3000)"`, { env: sandbox.env }).catch(() => {});
      await sandbox.waitForPort(3000, { timeout: 15_000 });
      await sandbox.fs.writeFile('/etc/hosts', (await sandbox.fs.readFile('/etc/hosts')) + '127.0.0.1 myapp.test\n');
      const t = setup({ box: resolveBox(sandbox) });
      t.router.fromClient(connectFrame(1, 'localhost', 3000));
      t.router.fromClient(wispFrame(DATA, 1, get('/', 'localhost:3000')));
      t.router.fromClient(connectFrame(2, 'myapp.test', 3000));
      t.router.fromClient(wispFrame(DATA, 2, get('/', 'myapp.test:3000')));
      t.router.fromClient(connectFrame(3, 'myapp.test', 3999));
      await t.until(() => !!t.closeOf(1) && !!t.closeOf(2));
      expect(t.textOf(1)).toMatch(/\r\n\r\nhello from the box$/);
      expect(t.textOf(2)).toMatch(/\r\n\r\nhello from the box$/);
      expect(t.closeOf(3)!.payload[0]).toBe(CLOSE_REASON.refused);
      expect(t.relays).toHaveLength(0);
    } finally {
      sandbox.destroy();
    }
  }, 30_000);
});
