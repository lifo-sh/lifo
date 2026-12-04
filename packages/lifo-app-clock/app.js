// Clock: an example Lifo Desktop app. The entry module of an app package: plain ES, no build
// step, no imports. The desktop calls mount() with the window's content element, a handle on the
// window and the app context (ctx.desktop is window.lifo.desktop), and calls the function it
// returns when the window closes.

const NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (parent) parent.append(e);
  return e;
}

export function mount(container, win, ctx) {
  const dark = ctx.settings?.theme?.() !== 'light';
  container.style.cssText = `display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;height:100%;font:13px system-ui;background:${dark ? '#1c1d2b' : '#f6f6f8'};color:${dark ? '#ececf1' : '#1d1d22'}`;

  const face = el('svg', { viewBox: '0 0 200 200', width: 190, height: 190 });
  el('circle', { cx: 100, cy: 100, r: 94, fill: dark ? '#26283a' : '#fff', stroke: dark ? '#3a3d55' : '#d9dbe3', 'stroke-width': 4 }, face);
  for (let i = 0; i < 60; i++) {
    const long = i % 5 === 0;
    el('line', { x1: 100, y1: 12, x2: 100, y2: long ? 26 : 19, stroke: dark ? '#8d90a8' : '#6b6e7d', 'stroke-width': long ? 3 : 1.2, 'stroke-linecap': 'round', transform: `rotate(${i * 6} 100 100)` }, face);
  }
  const hour = el('line', { x1: 100, y1: 108, x2: 100, y2: 56, stroke: dark ? '#ececf1' : '#1d1d22', 'stroke-width': 6, 'stroke-linecap': 'round' }, face);
  const minute = el('line', { x1: 100, y1: 112, x2: 100, y2: 30, stroke: dark ? '#ececf1' : '#1d1d22', 'stroke-width': 4, 'stroke-linecap': 'round' }, face);
  const second = el('line', { x1: 100, y1: 120, x2: 100, y2: 24, stroke: '#ff8a1f', 'stroke-width': 1.8, 'stroke-linecap': 'round' }, face);
  el('circle', { cx: 100, cy: 100, r: 4.5, fill: '#ff8a1f' }, face);

  const digital = document.createElement('div');
  digital.style.cssText = 'font-size:22px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.02em';
  const note = document.createElement('div');
  note.style.cssText = 'font-size:12px;opacity:.6';
  note.textContent = win.arg ? `Opened with ${win.arg}` : 'An app package installed into this box';
  container.append(face, digital, note);

  const tick = () => {
    const now = new Date();
    const s = now.getSeconds();
    const m = now.getMinutes() + s / 60;
    const h = (now.getHours() % 12) + m / 60;
    hour.setAttribute('transform', `rotate(${h * 30} 100 100)`);
    minute.setAttribute('transform', `rotate(${m * 6} 100 100)`);
    second.setAttribute('transform', `rotate(${s * 6} 100 100)`);
    digital.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    win.setTitle(`Clock · ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
  };
  tick();
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}
