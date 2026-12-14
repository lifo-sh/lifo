// lifo-sh/lifo#181: the request body was emitted in a microtask after 'request' — whether or
// not anyone was listening — so any consumer that started after even a single await lost it:
// a late `for await`, a late `on('data')` (which never saw 'end' either), a `Readable.toWeb(req)`
// built late, or a `new Request(url, { body: req })` built late all got an empty body. The body
// is now held until a consumer actually starts the flow (lazy start), as the issue suggests.
import { describe, it, expect } from 'vitest';
import { createHttp } from '../../src/node-compat/http.js';
import { Readable } from '../../src/node-compat/stream.js';
import type { VirtualRequestHandler } from '../../src/kernel/index.js';

function setup() {
  const portRegistry = new Map<number, VirtualRequestHandler>();
  return { portRegistry, http: createHttp(portRegistry) };
}

/** POST `body` to the server on `port` and return what the handler wrote back. */
async function post(portRegistry: Map<number, VirtualRequestHandler>, port: number, body = 'hello'): Promise<string> {
  const vRes: any = { statusCode: 200, headers: {}, body: '' };
  portRegistry.get(port)!({ method: 'POST', url: '/', headers: {}, body } as any, vRes);
  await vRes._donePromise;
  return vRes.bodyBytes ? new TextDecoder().decode(vRes.bodyBytes) : vRes.body;
}

describe('http compat — the request body survives a late reader (#181)', () => {
  it('for await…of started after a macrotask still sees the body', async () => {
    const { portRegistry, http } = setup();
    http.createServer(async (req: any, res: any) => {
      await new Promise((r) => setTimeout(r, 5));
      let body = '';
      for await (const chunk of req) body += new TextDecoder().decode(chunk as Uint8Array);
      res.end('got:' + body);
    }).listen(5300);
    expect(await post(portRegistry, 5300)).toBe('got:hello');
  });

  it('for await…of started after two microtask turns still sees the body', async () => {
    // The issue's minimal case: `await null; await null;` is already one microtask too many.
    const { portRegistry, http } = setup();
    http.createServer(async (req: any, res: any) => {
      await null;
      await null;
      let body = '';
      for await (const chunk of req) body += new TextDecoder().decode(chunk as Uint8Array);
      res.end('got:' + body);
    }).listen(5301);
    expect(await post(portRegistry, 5301)).toBe('got:hello');
  });

  it("on('data') attached late receives the body and its 'end'", async () => {
    const { portRegistry, http } = setup();
    http.createServer(async (req: any, res: any) => {
      await null;
      await null;
      let body = '';
      req.on('data', (c: Uint8Array | string) => (body += typeof c === 'string' ? c : new TextDecoder().decode(c)));
      req.on('end', () => res.end('got:' + body));
    }).listen(5302);
    expect(await post(portRegistry, 5302)).toBe('got:hello');
  });

  it('Readable.toWeb(req) built late delivers the body to the web stream', async () => {
    const { portRegistry, http } = setup();
    http.createServer(async (req: any, res: any) => {
      await new Promise((r) => setTimeout(r, 5));
      const web = Readable.toWeb(req);
      const bytes = new Uint8Array(await new Response(web).arrayBuffer());
      res.end('got:' + new TextDecoder().decode(bytes));
    }).listen(5303);
    expect(await post(portRegistry, 5303)).toBe('got:hello');
  });

  it('new Request(url, { body: req }) built late carries the body', async () => {
    const { portRegistry, http } = setup();
    http.createServer(async (req: any, res: any) => {
      await new Promise((r) => setTimeout(r, 5));
      const upstream = new Request('http://upstream.test/x', { method: 'POST', body: req, duplex: 'half' } as RequestInit);
      res.end('got:' + (await upstream.text()));
    }).listen(5304);
    expect(await post(portRegistry, 5304)).toBe('got:hello');
  });

  it("on('readable') + read() (paused mode) sees the body", async () => {
    const { portRegistry, http } = setup();
    http.createServer((req: any, res: any) => {
      let body = '';
      req.on('readable', () => {
        let chunk: Uint8Array | string | null = null;
        while ((chunk = req.read()) !== null) body += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
      });
      req.on('end', () => res.end('got:' + body));
    }).listen(5305);
    expect(await post(portRegistry, 5305)).toBe('got:hello');
  });

  it('responds even when the handler never reads the body at all', async () => {
    // The held body must not keep the request (or the server) waiting on anyone.
    const { portRegistry, http } = setup();
    http.createServer((_req: any, res: any) => {
      res.end('ok');
    }).listen(5306);
    expect(await post(portRegistry, 5306)).toBe('ok');
  });

  it('is complete once the body has arrived, and readable until it is consumed', async () => {
    // on-finished (body-parser) treats complete && !readable as "already parsed".
    const { portRegistry, http } = setup();
    http.createServer(async (req: any, res: any) => {
      await null;
      const before = `${req.complete},${req.readable}`;
      let body = '';
      req.on('data', (c: Uint8Array) => (body += new TextDecoder().decode(c)));
      req.on('end', () => res.end(`${before},${req.readable},${body}`));
    }).listen(5307);
    expect(await post(portRegistry, 5307)).toBe('true,true,false,hello');
  });

  it("a 'readable' handler that reads one chunk per event still gets 'end'", async () => {
    const { portRegistry, http } = setup();
    http.createServer((req: any, res: any) => {
      let body = '';
      req.on('readable', () => {
        const chunk = req.read();
        if (chunk !== null) body += new TextDecoder().decode(chunk);
      });
      req.on('end', () => res.end('got:' + body));
    }).listen(5308);
    expect(await post(portRegistry, 5308)).toBe('got:hello');
  });

  it('setEncoding() applies to a body read late', async () => {
    const { portRegistry, http } = setup();
    http.createServer(async (req: any, res: any) => {
      await null;
      req.setEncoding('utf8');
      const kinds: string[] = [];
      for await (const chunk of req) kinds.push(typeof chunk + ':' + chunk);
      res.end(kinds.join());
    }).listen(5309);
    expect(await post(portRegistry, 5309)).toBe('string:hello');
  });

  it("emits 'end' when the response finishes without the body having been read", async () => {
    // Node discards an unconsumed body once the response is done.
    const { portRegistry, http } = setup();
    let ended = false;
    http.createServer((req: any, res: any) => {
      req.on('end', () => (ended = true));
      res.end('ok');
    }).listen(5310);
    await post(portRegistry, 5310);
    await new Promise((r) => setTimeout(r, 5));
    expect(ended).toBe(true);
  });
});
