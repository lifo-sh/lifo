import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';
import { openPortStream, type PortStream } from '../../src/kernel/network/port-stream.js';
import { createHttp } from '../../src/node-compat/http.js';
import { encodeFrame, FrameDecoder, OPCODE, splitHandshake } from '../../src/kernel/network/ws-frame.js';
import { Sandbox } from '../../src/sandbox/Sandbox.js';
import type { VirtualRequestHandler } from '../../src/kernel/index.js';

/**
 * openPortStream plays the server side of a raw TCP connection, so these tests
 * write the bytes a browser would and parse the bytes that come back, with no
 * HTTP library in between.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

interface Seen { method: string; url: string; headers: Record<string, string>; body: string }

/** A box server (the VM's own http module) that echoes what it received as JSON. */
function echoBox(port = 3000) {
  const registry = new Map<number, VirtualRequestHandler>();
  const http = createHttp(registry);
  const server = http.createServer((req: any, res: any) => {
    const chunks: Uint8Array[] = [];
    req.on('data', (c: Uint8Array) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/binary') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return res.end(new Uint8Array([0, 1, 2, 250, 255]));
      }
      if (req.url === '/cookies') {
        res.setHeader('set-cookie', ['a=1; Path=/', 'b=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT; HttpOnly']);
        return res.end('ok');
      }
      // Async, like Express or Vite: the response is written after the handler returns.
      setTimeout(() => {
        const seen: Seen = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(seen));
      }, 2);
    });
  });
  server.listen(port);
  return { registry, server, http };
}

/** Collects what the stream sends to the client. */
function client() {
  let bytes = new Uint8Array(0);
  let closed = false;
  const waiters: (() => void)[] = [];
  const wake = () => waiters.splice(0).forEach((w) => w());
  return {
    peer: {
      onData(b: Uint8Array) {
        const next = new Uint8Array(bytes.length + b.length);
        next.set(bytes);
        next.set(b, bytes.length);
        bytes = next;
        wake();
      },
      onClose() {
        closed = true;
        wake();
      },
    },
    get bytes() { return bytes; },
    get closed() { return closed; },
    /** Resolves once `test` holds, checked after each delivery. */
    until(test: () => boolean, ms = 3000): Promise<void> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out; got ${JSON.stringify(dec.decode(bytes))}`)), ms);
        const check = () => (test() ? (clearTimeout(timer), resolve()) : waiters.push(check));
        check();
      });
    },
  };
}

interface Parsed { status: number; headers: [string, string][]; body: Uint8Array }

/** Split a byte stream into the HTTP/1.1 responses in it (content-length bodies). */
function responses(bytes: Uint8Array, headMethods: boolean[] = []): Parsed[] {
  const out: Parsed[] = [];
  let off = 0;
  while (off < bytes.length) {
    const text = dec.decode(bytes.subarray(off));
    const end = text.indexOf('\r\n\r\n');
    if (end === -1) break;
    const [statusLine, ...lines] = text.slice(0, end).split('\r\n');
    const headers = lines.map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()] as [string, string]);
    const status = Number(statusLine.split(' ')[1]);
    const len = Number(headers.find(([k]) => k === 'content-length')?.[1] ?? 0);
    const bodyStart = off + enc.encode(text.slice(0, end + 4)).length;
    const isHead = headMethods[out.length] ?? false;
    const bodyLen = isHead || status === 204 || status === 304 ? 0 : len;
    if (bodyStart + bodyLen > bytes.length) break;
    out.push({ status, headers, body: bytes.slice(bodyStart, bodyStart + bodyLen) });
    off = bodyStart + bodyLen;
  }
  return out;
}

const header = (r: Parsed, name: string) => r.headers.find(([k]) => k === name)?.[1];
const json = (r: Parsed) => JSON.parse(dec.decode(r.body)) as Seen;

function open(registry: Map<number, VirtualRequestHandler>, port = 3000) {
  const c = client();
  const stream = openPortStream(registry, port, c.peer) as PortStream;
  expect(stream).not.toBeNull();
  return { c, stream };
}

describe('openPortStream: HTTP/1.1', () => {
  it('is refused (null) when nothing listens on the port', () => {
    const { registry } = echoBox(3000);
    expect(openPortStream(registry, 3001, client().peer)).toBeNull();
  });

  it('answers a GET with a sized response and keeps the connection open', async () => {
    const { registry } = echoBox();
    const { c, stream } = open(registry);
    stream.write(enc.encode('GET /hello?x=1 HTTP/1.1\r\nHost: myapp.test:3000\r\nAccept: */*\r\n\r\n'));
    await c.until(() => responses(c.bytes).length === 1);
    const [r] = responses(c.bytes);
    expect(r.status).toBe(200);
    expect(header(r, 'connection')).toBe('keep-alive');
    expect(Number(header(r, 'content-length'))).toBe(r.body.length);
    const seen = json(r);
    expect(seen.method).toBe('GET');
    expect(seen.url).toBe('/hello?x=1');
    expect(seen.headers.host).toBe('myapp.test:3000');
    expect(c.closed).toBe(false);
  });

  it('serves several requests on one connection, and pipelined requests in order', async () => {
    const { registry } = echoBox();
    const { c, stream } = open(registry);
    stream.write(enc.encode('GET /one HTTP/1.1\r\nHost: localhost\r\n\r\n'));
    await c.until(() => responses(c.bytes).length === 1);
    stream.write(enc.encode('GET /two HTTP/1.1\r\nHost: localhost\r\n\r\nGET /three HTTP/1.1\r\nHost: localhost\r\n\r\n'));
    await c.until(() => responses(c.bytes).length === 3);
    expect(responses(c.bytes).map((r) => json(r).url)).toEqual(['/one', '/two', '/three']);
    expect(c.closed).toBe(false);
  });

  it('parses a request that arrives one byte at a time', async () => {
    const { registry } = echoBox();
    const { c, stream } = open(registry);
    const raw = enc.encode('POST /drip HTTP/1.1\r\nHost: localhost\r\nContent-Length: 5\r\n\r\nhello');
    for (const b of raw) stream.write(new Uint8Array([b]));
    await c.until(() => responses(c.bytes).length === 1);
    const seen = json(responses(c.bytes)[0]);
    expect(seen.url).toBe('/drip');
    expect(seen.body).toBe('hello');
  });

  it('reads a chunked body across writes and hands the server a sized one', async () => {
    const { registry } = echoBox();
    const { c, stream } = open(registry);
    stream.write(enc.encode('POST /chunked HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel'));
    stream.write(enc.encode('lo\r\n7;ext=1\r\n, world\r\n0\r\nX-Trailer: t\r\n'));
    stream.write(enc.encode('\r\nGET /after HTTP/1.1\r\nHost: localhost\r\n\r\n'));
    await c.until(() => responses(c.bytes).length === 2);
    const [post, after] = responses(c.bytes).map(json);
    expect(post.body).toBe('hello, world');
    expect(post.headers['content-length']).toBe('12');
    expect(post.headers['transfer-encoding']).toBeUndefined();
    expect(after.url).toBe('/after');
  });

  it('closes after a response when the client asks (Connection: close, or HTTP/1.0)', async () => {
    const { registry } = echoBox();
    const a = open(registry);
    a.stream.write(enc.encode('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'));
    await a.c.until(() => a.c.closed);
    expect(header(responses(a.c.bytes)[0], 'connection')).toBe('close');

    const b = open(registry);
    b.stream.write(enc.encode('GET / HTTP/1.0\r\n\r\n'));
    await b.c.until(() => b.c.closed);
    expect(responses(b.c.bytes)[0].status).toBe(200);
  });

  it('finishes an in-flight response when the client half-closes, then closes', async () => {
    const { registry } = echoBox();
    const { c, stream } = open(registry);
    stream.write(enc.encode('GET /last HTTP/1.1\r\nHost: localhost\r\n\r\n'));
    stream.end();
    await c.until(() => c.closed);
    expect(json(responses(c.bytes)[0]).url).toBe('/last');
  });

  it('closes an idle connection when the client ends it', async () => {
    const { registry } = echoBox();
    const { c, stream } = open(registry);
    stream.end();
    expect(c.closed).toBe(true);
    expect(c.bytes.length).toBe(0);
  });

  it('sends no body for HEAD', async () => {
    const { registry } = echoBox();
    const { c, stream } = open(registry);
    stream.write(enc.encode('HEAD / HTTP/1.1\r\nHost: localhost\r\n\r\nGET /next HTTP/1.1\r\nHost: localhost\r\n\r\n'));
    await c.until(() => responses(c.bytes, [true]).length === 2);
    const [head, next] = responses(c.bytes, [true]);
    expect(head.status).toBe(200);
    expect(head.body.length).toBe(0);
    expect(json(next).url).toBe('/next');
  });

  it('keeps a binary body byte for byte and splits set-cookie back into one header each', async () => {
    const { registry } = echoBox();
    const { c, stream } = open(registry);
    stream.write(enc.encode('GET /binary HTTP/1.1\r\nHost: localhost\r\n\r\nGET /cookies HTTP/1.1\r\nHost: localhost\r\n\r\n'));
    await c.until(() => responses(c.bytes).length === 2);
    const [bin, cookies] = responses(c.bytes);
    expect(Array.from(bin.body)).toEqual([0, 1, 2, 250, 255]);
    expect(cookies.headers.filter(([k]) => k === 'set-cookie').map(([, v]) => v)).toEqual([
      'a=1; Path=/',
      'b=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT; HttpOnly',
    ]);
  });

  it('refuses bytes that are not HTTP (a TLS hello) right away', async () => {
    const { registry } = echoBox();
    const { c, stream } = open(registry);
    stream.write(new Uint8Array([0x16, 0x03, 0x01, 0x02, 0x00, 0x01, 0x00, 0x01, 0xfc, 0x03, 0x03]));
    expect(c.closed).toBe(true);
    expect(responses(c.bytes)[0].status).toBe(400);
  });

  it('drops the connection when the server stopped since it opened', async () => {
    const { registry, server } = echoBox();
    const { c, stream } = open(registry);
    server.close();
    stream.write(enc.encode('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n'));
    await c.until(() => c.closed);
    expect(c.bytes.length).toBe(0);
  });
});

describe('openPortStream: upgrades', () => {
  /** A box server whose upgrade handler answers 101 and then echoes raw bytes, uppercased. */
  function upgradeBox(withListener = true) {
    const registry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(registry);
    const server = http.createServer((_req: any, res: any) => res.end('plain response'));
    if (withListener) {
      server.on('upgrade', (req: any, socket: any) => {
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\nX-Url: ${req.url}\r\n\r\n`);
        socket.on('data', (d: Uint8Array) => {
          const s = dec.decode(d);
          if (s === 'bye') return socket.end();
          socket.write(s.toUpperCase());
        });
      });
    }
    server.listen(3000);
    return registry;
  }

  it('hands the connection to the upgrade handler, then passes bytes both ways', async () => {
    const registry = upgradeBox();
    const { c, stream } = open(registry);
    stream.write(enc.encode('GET /socket HTTP/1.1\r\nHost: localhost:3000\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n'));
    await c.until(() => dec.decode(c.bytes).includes('\r\n\r\n'));
    expect(dec.decode(c.bytes)).toMatch(/^HTTP\/1\.1 101 Switching Protocols\r\n[\s\S]*X-Url: \/socket\r\n\r\n$/);
    const before = c.bytes.length;
    stream.write(enc.encode('ping'));
    await c.until(() => c.bytes.length > before);
    expect(dec.decode(c.bytes.subarray(before))).toBe('PING');
    stream.write(enc.encode('bye'));
    await c.until(() => c.closed);
  });

  it('answers an upgrade nobody handles as a plain request, then closes', async () => {
    const registry = upgradeBox(false);
    const { c, stream } = open(registry);
    stream.write(enc.encode('GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));
    await c.until(() => c.closed);
    const [r] = responses(c.bytes);
    expect(dec.decode(r.body)).toBe('plain response');
    expect(header(r, 'connection')).toBe('close');
  });

  // The real `ws` package, mounted into the box: the same server library as Vite's HMR.
  it('carries a real WebSocket to a ws server in a box', async () => {
    const require = createRequire(import.meta.url);
    const wsDir = path.dirname(require.resolve('ws/package.json'));
    const box = await Sandbox.create({ persist: false, mounts: [{ virtualPath: '/home/user/node_modules/ws', hostPath: wsDir, readOnly: true }] });
    try {
      await box.fs.writeFile('/home/user/srv.cjs', `
const http = require('http');
const { WebSocketServer } = require('ws');
const server = http.createServer((q, s) => s.end('page'));
new WebSocketServer({ server }).on('connection', (s, req) => {
  s.send('hello ' + req.url);
  s.on('message', (m) => s.send('echo:' + m));
});
server.listen(4710);
`);
      box.shell.execute('node srv.cjs', { cwd: '/home/user', env: box.env }).catch(() => {});
      await box.waitForPort(4710, { timeout: 15_000 });

      const { c, stream } = open(box.kernel.portRegistry, 4710);
      // A page load and then the socket, on one keep-alive connection, the way a browser may.
      stream.write(enc.encode('GET / HTTP/1.1\r\nHost: localhost:4710\r\n\r\n'));
      await c.until(() => responses(c.bytes).length === 1);
      expect(dec.decode(responses(c.bytes)[0].body)).toBe('page');
      const afterPage = c.bytes.length;
      stream.write(enc.encode(
        'GET /hmr?token=abc HTTP/1.1\r\nHost: localhost:4710\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: http://localhost:4710\r\n\r\n',
      ));
      const decoder = new FrameDecoder();
      const messages: string[] = [];
      let handshake = '';
      let seen = afterPage;
      const pull = () => {
        let fresh: Uint8Array = c.bytes.subarray(seen);
        seen = c.bytes.length;
        if (!handshake) {
          const split = splitHandshake(fresh);
          if (!split) { seen -= fresh.length; return; }
          handshake = dec.decode(fresh.subarray(0, fresh.length - split.rest.length));
          fresh = split.rest;
        }
        for (const f of decoder.push(fresh)) if (f.opcode === OPCODE.text) messages.push(dec.decode(f.payload));
      };
      await c.until(() => (pull(), messages.length === 1), 10_000);
      // RFC 6455's sample key, so the accept value is known.
      expect(handshake).toContain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
      expect(messages[0]).toBe('hello /hmr?token=abc');
      const mask = (out: Uint8Array) => out.fill(7);
      stream.write(encodeFrame(OPCODE.text, enc.encode('marco'), mask));
      await c.until(() => (pull(), messages.length === 2), 10_000);
      expect(messages[1]).toBe('echo:marco');
      stream.end();
      await c.until(() => c.closed);
    } finally {
      box.destroy();
    }
  }, 60_000);
});
