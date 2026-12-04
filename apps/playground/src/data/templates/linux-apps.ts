/**
 * Three small apps that use real Linux packages from a Lifo box. Each server.js runs in the box
 * (Node.js), serves a page on port 3000, and calls a distro's program for the heavy lifting:
 * Alpine's ffmpeg, Debian's sqlite3, or nixpkgs' qrencode, in a Linux kernel compiled to
 * WebAssembly (lifo-pkg-nix). Every command in the READMEs was run against these files.
 */

const SALES = 'region,product,units,price\nEU,lamp,12,40\nUS,lamp,30,38\nEU,desk,4,320\nAPAC,chair,18,95\nUS,desk,9,310\n';
const HELLO_C = '#include <stdio.h>\nint main(void) { printf("hello from C, compiled in the box\\n"); return 0; }\n';
const REPORT_PY =
  'import csv, platform\n' +
  'rows = list(csv.DictReader(open("sales.csv")))\n' +
  'print(platform.python_implementation(), platform.python_version(), platform.machine())\n' +
  'print(sum(int(r["units"]) * int(r["price"]) for r in rows))\n';

/** Tone studio: a page that makes tones and their waveforms with Alpine's ffmpeg. */
export function toneStudioFiles(root: string): Record<string, string> {
  return {
    [`${root}/server.js`]: `// Tone studio: this server runs in the Lifo box; ffmpeg runs in Alpine, on the box's files.
const http = require('http');
const fs = require('fs');
const { exec } = require('child_process');

const sh = (cmd) =>
  new Promise((resolve, reject) => {
    console.log('$ ' + cmd);
    exec(cmd, (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout)));
  });

async function ensureFfmpeg() {
  try {
    await sh('alpine -c "command -v ffmpeg"');
  } catch {
    await sh('apk add ffmpeg');
  }
}

async function makeTone(hz) {
  fs.mkdirSync('out', { recursive: true });
  await sh(\`alpine ffmpeg -loglevel error -y -f lavfi -i sine=frequency=\${hz}:duration=2 -af volume=6,afade=t=in:d=0.3,afade=t=out:st=1.2:d=0.8 out/tone-\${hz}.wav\`);
  await sh(\`alpine ffmpeg -loglevel error -y -i out/tone-\${hz}.wav -filter_complex showwavespic=s=640x120:colors=7aa2f7 -frames:v 1 out/tone-\${hz}.png\`);
}

const page = (hz) => {
  const tones = fs.existsSync('out') ? fs.readdirSync('out').filter((f) => f.endsWith('.wav')).sort() : [];
  return \`<!doctype html><meta charset="utf-8"><title>Tone studio</title>
<style>body{font:15px system-ui;background:#0b0c10;color:#e6e6e6;max-width:720px;margin:40px auto;padding:0 16px}input,button{font:inherit;padding:6px 10px}img{display:block;margin:10px 0;border-radius:8px;background:#11131a}code{color:#9ece6a}</style>
<h1>Tone studio</h1>
<p>This page and its server run in a Lifo box. Each tone is made by <code>ffmpeg</code> from Alpine Linux, running in a Linux kernel compiled to WebAssembly, writing into the box's <code>out/</code> folder.</p>
<form action="/tone"><input name="hz" type="number" min="50" max="2000" value="\${hz || 440}"> Hz <button>Make a tone</button></form>
\${tones.reverse().map((f) => \`<h3>\${f}</h3><img src="/out/\${f.replace('.wav', '.png')}" width="640" height="120"><audio controls src="/out/\${f}"></audio>\`).join('')}\`;
};

const server = http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/tone') {
        const hz = Math.max(50, Math.min(2000, Math.round(Number(url.searchParams.get('hz')) || 440)));
        await makeTone(hz);
        res.writeHead(302, { location: '/' });
        return res.end();
      }
      if (url.pathname.startsWith('/out/') && fs.existsSync('.' + url.pathname)) {
        const type = url.pathname.endsWith('.png') ? 'image/png' : 'audio/wav';
        res.writeHead(200, { 'content-type': type });
        return res.end(fs.readFileSync('.' + url.pathname));
      }
      if (url.pathname !== '/') {
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('Not found');
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page());
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(String(e.message || e));
    }
  })
  ;

// Install ffmpeg and make a first tone, then serve; the preview shows the page once the server is listening.
ensureFfmpeg()
  .then(() => makeTone(440))
  .then(() => server.listen(3000, () => console.log('Tone studio on http://localhost:3000')));
`,
    [`${root}/README.md`]: `# Tone studio (Alpine)

server.js runs in this Lifo box. It installs ffmpeg from Alpine (apk) on first start, makes a
2-second tone and its waveform in out/, and serves a page that makes more.

    node server.js          # then open the preview

More to try in the terminal (each one was run against these files):

    alpine -c 'cat /etc/alpine-release; uname -m'
    apk add python3 && alpine python3 report.py         # CPython itself, not Pyodide
    apk add gcc musl-dev && alpine gcc hello.c -o hello && alpine ./hello
    alpine                                              # a shell in Alpine; exit to leave
`,
    [`${root}/sales.csv`]: SALES,
    [`${root}/hello.c`]: HELLO_C,
    [`${root}/report.py`]: REPORT_PY,
  };
}

/** Shop report: a page over a SQLite database, read and written with Debian's sqlite3. */
export function shopReportFiles(root: string): Record<string, string> {
  return {
    [`${root}/server.js`]: `// Shop report: this server runs in the Lifo box; sqlite3 runs in Debian, on the box's shop.db.
const http = require('http');
const fs = require('fs');
const { exec } = require('child_process');

const sh = (cmd) =>
  new Promise((resolve, reject) => {
    console.log('$ ' + cmd);
    exec(cmd, (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout)));
  });
const sql = async (query) => JSON.parse((await sh(\`debian sqlite3 -json shop.db "\${query.replace(/"/g, '""')}"\`)) || '[]');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function setup() {
  try {
    await sh('debian -c "command -v sqlite3"');
  } catch {
    await sh('apt install sqlite3');
  }
  if (!fs.existsSync('shop.db')) await sh('debian sqlite3 shop.db < schema.sql');
}

async function page() {
  const totals = await sql('select customer, count(*) as orders, sum(total) as spent from orders group by customer order by spent desc');
  const recent = await sql('select id, customer, total from orders order by id desc limit 5');
  const version = [(await sh('debian sqlite3 --version')).split(' ')[0], (await sh('debian cat /etc/debian_version')).trim()];
  return \`<!doctype html><meta charset="utf-8"><title>Shop report</title>
<style>body{font:15px system-ui;background:#0b0c10;color:#e6e6e6;max-width:720px;margin:40px auto;padding:0 16px}table{border-collapse:collapse;width:100%;margin:8px 0 24px}td,th{border-bottom:1px solid #2a2d38;padding:6px 8px;text-align:left}input,button{font:inherit;padding:6px 10px}code{color:#9ece6a}</style>
<h1>Shop report</h1>
<p>This page and its server run in a Lifo box. The numbers come from <code>sqlite3</code> \${esc(version[0])} on Debian \${esc(version[1])}, running in a Linux kernel compiled to WebAssembly, reading the box's <code>shop.db</code>.</p>
<h2>By customer</h2><table><tr><th>Customer</th><th>Orders</th><th>Spent</th></tr>\${totals.map((r) => \`<tr><td>\${esc(r.customer)}</td><td>\${r.orders}</td><td>\${Number(r.spent).toFixed(2)}</td></tr>\`).join('')}</table>
<h2>Add an order</h2><form method="post" action="/order"><input name="customer" placeholder="customer" required> <input name="total" type="number" step="0.01" placeholder="total" required> <button>Add</button></form>
<h2>Latest orders</h2><table><tr><th>#</th><th>Customer</th><th>Total</th></tr>\${recent.map((r) => \`<tr><td>\${r.id}</td><td>\${esc(r.customer)}</td><td>\${Number(r.total).toFixed(2)}</td></tr>\`).join('')}</table>\`;
}

const server = http
  .createServer(async (req, res) => {
    try {
      if (req.method === 'POST' && req.url === '/order') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const form = new URLSearchParams(body);
        const customer = (form.get('customer') || '').replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0, 40) || 'someone';
        const total = Number(form.get('total')) || 0;
        await sh(\`debian sqlite3 shop.db "insert into orders(id, customer, total) values ((select coalesce(max(id), 0) + 1 from orders), '\${customer}', \${total})"\`);
        res.writeHead(303, { location: '/' });
        return res.end();
      }
      if (new URL(req.url, 'http://localhost').pathname !== '/') {
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('Not found');
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(await page());
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(String(e.message || e));
    }
  })
  ;

// Install sqlite3 and seed shop.db first; the preview shows the page once the server is listening.
setup().then(() => server.listen(3000, () => console.log('Shop report on http://localhost:3000')));
`,
    [`${root}/schema.sql`]:
      "create table orders(id int, customer text, total real);\n" +
      "insert into orders values (1,'ada',42.5),(2,'linus',310),(3,'grace',95),(4,'ada',18);\n",
    [`${root}/README.md`]: `# Shop report (Debian)

server.js runs in this Lifo box. It installs sqlite3 from Debian (apt) on first start, creates
shop.db from schema.sql, and serves a report you can add orders to.

    node server.js          # then open the preview

More to try in the terminal (each one was run against these files):

    debian -c 'cat /etc/debian_version; uname -m'
    debian sqlite3 shop.db 'select * from orders'
    apt install ripgrep && debian rg -n orders server.js
    debian                                              # a shell in Debian; exit to leave
`,
  };
}

/** QR codes: a page that draws QR codes with qrencode from nixpkgs. */
export function qrCodesFiles(root: string): Record<string, string> {
  return {
    [`${root}/server.js`]: `// QR codes: this server runs in the Lifo box; qrencode comes from nixpkgs, run in a Linux guest.
const http = require('http');
const { exec } = require('child_process');

const sh = (cmd) =>
  new Promise((resolve, reject) => {
    console.log('$ ' + cmd.slice(0, 120));
    exec(cmd, { maxBuffer: 1 << 20 }, (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout)));
  });
const quote = (s) => "'" + String(s).replace(/'/g, "'\\\\''") + "'";
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const qr = (text) => sh(\`nix shell nixpkgs#qrencode -c qrencode -t SVG -m 2 -s 8 -o - \${quote(text)}\`);

let version = 'qrencode';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/') {
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('Not found');
  }
  const text = (url.searchParams.get('text') || 'https://lifo.sh').slice(0, 300);
  try {
    const svg = await qr(text);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(\`<!doctype html><meta charset="utf-8"><title>QR codes</title>
<style>body{font:15px system-ui;background:#0b0c10;color:#e6e6e6;max-width:720px;margin:40px auto;padding:0 16px}input,button{font:inherit;padding:6px 10px;width:auto}.qr{background:#fff;display:inline-block;border-radius:10px;padding:8px;margin-top:16px}code{color:#9ece6a}</style>
<h1>QR codes</h1>
<p>This page and its server run in a Lifo box. Each code is drawn by <code>\${esc(version)}</code> from nixpkgs (fetched from cache.nixos.org, its signature checked), running in a Linux kernel compiled to WebAssembly.</p>
<form><input name="text" size="40" value="\${esc(text)}"> <button>Make a QR code</button></form>
<div class="qr">\${svg.slice(svg.indexOf('<svg'))}</div>\`);
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end(String(e.message || e));
  }
});

// Fetch qrencode (and what it needs) from cache.nixos.org first; the preview shows the page once
// the server is listening.
sh('nix shell nixpkgs#qrencode -c qrencode --version 2>&1')
  .then((out) => (version = out.split('\\n').find((line) => line.startsWith('qrencode version')) || version))
  .then(() => server.listen(3000, () => console.log('QR codes on http://localhost:3000')));
`,
    [`${root}/README.md`]: `# QR codes (Nix)

server.js runs in this Lifo box. Each request draws a QR code with qrencode from nixpkgs,
fetched from cache.nixos.org on first use (its signature checked).

    node server.js          # then open the preview

More to try in the terminal (each one was run):

    nix run nixpkgs#hello
    nix shell nixpkgs#qrencode -c qrencode -t UTF8 'https://lifo.sh'
    nix-shell -p cowsay --run 'cowsay hello from nixpkgs'
    nix shell nixpkgs#python3                           # a shell with python3; exit to leave
`,
  };
}
