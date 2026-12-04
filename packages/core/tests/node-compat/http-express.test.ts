import { describe, it, expect } from 'vitest';
import { createHttp } from '../../src/node-compat/http.js';
import { VFS } from '../../src/kernel/vfs/index.js';
import { createFs } from '../../src/node-compat/fs.js';
import { StringDecoder } from '../../src/node-compat/string_decoder.js';
import type { VirtualRequestHandler } from '../../src/kernel/index.js';

/**
 * Regression tests for the gaps that broke real Express (`express.static`) in
 * the VM: the request/response `socket` must be an EventEmitter (on-finished /
 * ee-first attach 'close'/'error' listeners), and fs must expose ReadStream /
 * WriteStream constructors (the `destroy` module does `x instanceof fs.ReadStream`).
 */
describe('http compat — socket is an EventEmitter (Express on-finished)', () => {
  it('req.socket and res.socket expose .on / .once / .emit', async () => {
    const portRegistry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(portRegistry);
    let captured: { reqOn: string; resOn: string; attachOk: boolean } | null = null;

    const server = http.createServer((req: any, res: any) => {
      // on-finished attaches to res.socket for 'close'/'error' — must not throw.
      let attachOk = true;
      try {
        res.socket.on('close', () => {});
        req.socket.once('error', () => {});
      } catch {
        attachOk = false;
      }
      captured = { reqOn: typeof req.socket.on, resOn: typeof res.socket.on, attachOk };
      res.end('ok');
    });
    server.listen(3100);

    const handler = portRegistry.get(3100)!;
    const vRes: any = { statusCode: 200, headers: {}, body: '' };
    handler({ method: 'GET', url: '/', headers: {}, body: '' } as any, vRes);
    await vRes._donePromise;

    expect(captured).not.toBeNull();
    expect(captured!.reqOn).toBe('function');
    expect(captured!.resOn).toBe('function');
    expect(captured!.attachOk).toBe(true);
  });
});

describe('http compat — request body is delivered as bytes (express.json)', () => {
  it("emits the request body as a Buffer/ArrayBufferView, not a string", async () => {
    const portRegistry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(portRegistry);
    let chunkIsString: boolean | null = null;
    let received = '';

    const server = http.createServer((req: any, res: any) => {
      req.on('data', (c: unknown) => {
        chunkIsString = typeof c === 'string';
        received += new TextDecoder().decode(c as Uint8Array);
      });
      req.on('end', () => res.end('ok'));
    });
    server.listen(3101);

    const handler = portRegistry.get(3101)!;
    const vRes: any = { statusCode: 200, headers: {}, body: '' };
    handler({ method: 'POST', url: '/', headers: { 'content-type': 'application/json' }, body: '{"text":"hi"}' } as any, vRes);
    await vRes._donePromise;

    expect(chunkIsString).toBe(false);
    expect(received).toBe('{"text":"hi"}');
  });
});

describe('http compat — request is async-iterable (for await…of req)', () => {
  it('streams the request body via Symbol.asyncIterator', async () => {
    const portRegistry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(portRegistry);
    const server = http.createServer(async (req: any, res: any) => {
      let body = '';
      for await (const chunk of req) body += new TextDecoder().decode(chunk as Uint8Array);
      res.end('got:' + body);
    });
    server.listen(3102);
    const handler = portRegistry.get(3102)!;
    const vRes: any = { statusCode: 200, headers: {}, body: '' };
    handler({ method: 'POST', url: '/', headers: { 'content-length': '5' }, body: 'hello' } as any, vRes);
    await vRes._donePromise;
    const out = vRes.bodyBytes ? new TextDecoder().decode(vRes.bodyBytes) : vRes.body;
    expect(out).toBe('got:hello');
  });
});

describe('string_decoder — callable without new (iconv-lite / raw-body)', () => {
  it('works with new, and via legacy prototype inheritance (iconv-lite style)', () => {
    const bytes = new TextEncoder().encode('héllo');
    // new StringDecoder(enc)
    expect(new (StringDecoder as any)('utf-8').write(bytes)).toBe('héllo');

    // iconv-lite's InternalDecoder pattern: inherit the prototype, then call the
    // parent constructor as a plain function. An ES class would throw here.
    function Inherited(this: any, enc: string) { (StringDecoder as any).call(this, enc); }
    Inherited.prototype = Object.create((StringDecoder as any).prototype);
    const d: any = new (Inherited as any)('utf-8');
    expect(d.decoder).toBeTruthy();
    expect(d.write(bytes)).toBe('héllo');
  });
});

describe('fs compat — ReadStream / WriteStream constructors (Express send/destroy)', () => {
  it('exposes fs.ReadStream and fs.WriteStream', () => {
    const fs = createFs(new VFS(), '/');
    expect(typeof fs.ReadStream).toBe('function');
    expect(typeof fs.WriteStream).toBe('function');
  });

  it('createReadStream returns an instance of fs.ReadStream', () => {
    const vfs = new VFS();
    vfs.mkdir('/tmp');
    vfs.writeFile('/tmp/f.txt', 'hi');
    const fs = createFs(vfs, '/');
    const stream = fs.createReadStream('/tmp/f.txt');
    expect(stream instanceof fs.ReadStream).toBe(true);
  });
});

describe('http compat: req.pipe() (proxies: Vite server.proxy, http-proxy)', () => {
  const collector = () => {
    const out = { chunks: [] as string[], ended: false, piped: false };
    const dest = {
      write: (c: Uint8Array | string) => void out.chunks.push(typeof c === 'string' ? c : new TextDecoder().decode(c)),
      end: () => void (out.ended = true),
      emit: (ev: string) => void (ev === 'pipe' && (out.piped = true)),
    };
    return { out, dest };
  };

  it('pipes the body into the destination and ends it', async () => {
    const portRegistry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(portRegistry);
    const { out, dest } = collector();
    let returned: unknown = null;
    http.createServer((req: any, res: any) => {
      returned = req.pipe(dest);
      req.on('end', () => res.end('ok'));
    }).listen(3110);
    const vRes: any = { statusCode: 200, headers: {}, body: '' };
    portRegistry.get(3110)!({ method: 'POST', url: '/', headers: {}, body: '{"a":1}' } as any, vRes);
    await vRes._donePromise;
    expect(returned).toBe(dest);
    expect(out).toEqual({ chunks: ['{"a":1}'], ended: true, piped: true });
  });

  it('still delivers the body when the handler pipes after an await (it has already gone by)', async () => {
    const portRegistry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(portRegistry);
    const post = collector();
    const get = collector();
    http.createServer(async (req: any, res: any) => {
      await new Promise((r) => setTimeout(r, 5));
      req.pipe(req.method === 'POST' ? post.dest : get.dest);
      res.end('ok');
    }).listen(3111);
    const r1: any = { statusCode: 200, headers: {}, body: '' };
    portRegistry.get(3111)!({ method: 'POST', url: '/', headers: {}, body: 'late body' } as any, r1);
    const r2: any = { statusCode: 200, headers: {}, body: '' };
    portRegistry.get(3111)!({ method: 'GET', url: '/', headers: {}, body: '' } as any, r2);
    await Promise.all([r1._donePromise, r2._donePromise]);
    expect(post.out).toMatchObject({ chunks: ['late body'], ended: true });
    expect(get.out).toMatchObject({ chunks: [], ended: true });
  });

  it('leaves the destination open with { end: false }', async () => {
    const portRegistry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(portRegistry);
    const { out, dest } = collector();
    http.createServer((req: any, res: any) => {
      req.pipe(dest, { end: false });
      req.on('end', () => res.end('ok'));
    }).listen(3112);
    const vRes: any = { statusCode: 200, headers: {}, body: '' };
    portRegistry.get(3112)!({ method: 'POST', url: '/', headers: {}, body: 'x' } as any, vRes);
    await vRes._donePromise;
    expect(out.chunks).toEqual(['x']);
    expect(out.ended).toBe(false);
  });
});

describe('http compat: a client request is sent on end(), with everything written by then', () => {
  it('delivers a body written after http.request() returned (after an await)', async () => {
    const portRegistry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(portRegistry);
    let got = '';
    http.createServer((req: any, res: any) => {
      req.on('data', (c: Uint8Array | string) => (got += typeof c === 'string' ? c : new TextDecoder().decode(c)));
      req.on('end', () => res.end('ok'));
    }).listen(3120);
    const status = await new Promise<number>((resolve) => {
      const req = http.request({ host: 'localhost', port: 3120, method: 'POST', path: '/' }, (res: any) => resolve(res.statusCode));
      setTimeout(() => {
        req.write('{"later":');
        req.end('true}');
      }, 5);
    });
    expect(status).toBe(200);
    expect(got).toBe('{"later":true}');
  });

  it('proxies a POST body through req.pipe(proxyReq) and proxyRes.pipe(res), like http-proxy', async () => {
    const portRegistry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(portRegistry);
    // The upstream echoes what it received.
    http.createServer((req: any, res: any) => {
      let b = '';
      req.on('data', (c: Uint8Array | string) => (b += typeof c === 'string' ? c : new TextDecoder().decode(c)));
      req.on('end', () => res.end(`echo:${b}`));
    }).listen(3121);
    // The proxy creates the upstream request and pipes into it in the same tick.
    http.createServer((req: any, res: any) => {
      const up = http.request({ host: '127.0.0.1', port: 3121, method: req.method, path: req.url, headers: req.headers }, (upRes: any) => upRes.pipe(res));
      req.pipe(up);
    }).listen(3122);
    const vRes: any = { statusCode: 200, headers: {}, body: '' };
    portRegistry.get(3122)!({ method: 'POST', url: '/rest/v1/profiles', headers: { 'content-type': 'application/json' }, body: '{"id":1}' } as any, vRes);
    await vRes._donePromise;
    await new Promise((r) => setTimeout(r, 20));
    const body = typeof vRes.body === 'string' ? vRes.body : new TextDecoder().decode(vRes.body);
    expect(body).toBe('echo:{"id":1}');
  });

  it('is not sent before end(), and only once', async () => {
    const portRegistry = new Map<number, VirtualRequestHandler>();
    const http = createHttp(portRegistry);
    let hits = 0;
    http.createServer((_req: any, res: any) => {
      hits++;
      res.end('ok');
    }).listen(3123);
    const req = http.request({ host: 'localhost', port: 3123, method: 'GET', path: '/' });
    await new Promise((r) => setTimeout(r, 10));
    expect(hits).toBe(0);
    req.end();
    req.end();
    await new Promise((r) => setTimeout(r, 10));
    expect(hits).toBe(1);
  });
});

