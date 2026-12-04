// Activity Monitor: what's running. Apps and their windows (with Show and Close, updated live
// from the desktop's window events), the box's processes (with Quit), servers listening on ports,
// and memory and disk use. Refreshes every second while open.

import type { AppDefinition, AppContext, AppInstance, MenuCategory } from '../../types';
import type { DesktopWindow } from '../../core/Window';
import { APP_ICONS, GLYPHS } from '../../icons';
import { h, svg, confirmDialog } from '../../core/ui';
import type { WindowInfo } from '../../api/types';
import { formatBytes, formatDuration } from '../../core/box';

type Tab = 'apps' | 'processes' | 'servers' | 'memory';

class ActivityInstance implements AppInstance {
  readonly appId = 'activity';
  private tab: Tab = 'apps';
  private selected: number | null = null;
  /** The selected window in the Apps view (a window id). */
  private selectedWin: string | null = null;
  private offEvents: (() => void)[] = [];
  private filter = '';
  private timer = 0;
  private body!: HTMLElement;
  private seg!: HTMLElement;
  private quitBtn!: HTMLButtonElement;
  private footer!: HTMLElement;
  private disk: { files: number; bytes: number; partial: boolean; at: number } | null = null;

  constructor(private ctx: AppContext) {}

  mount(container: HTMLElement, _win: DesktopWindow): void {
    this.quitBtn = h('button', { class: 'lf-tb-btn', title: 'Quit', 'aria-label': 'Quit', onclick: () => void this.quit() }, svg(GLYPHS.stop)) as HTMLButtonElement;
    const tabBtn = (t: Tab, label: string) => h('button', { 'data-tab': t, onclick: () => this.setTab(t) }, label);
    this.seg = h('div', { class: 'lf-segmented text', 'data-nodrag': '' }, tabBtn('apps', 'Apps'), tabBtn('processes', 'Processes'), tabBtn('servers', 'Servers'), tabBtn('memory', 'Memory'));
    const search = h('input', { class: 'lf-search', placeholder: 'Search', 'aria-label': 'Filter' }) as HTMLInputElement;
    search.addEventListener('input', () => ((this.filter = search.value.toLowerCase()), this.render()));
    const toolbar = h(
      'div',
      { class: 'lf-toolbar', 'data-drag': '' },
      h('div', { class: 'lf-toolbar-title' }, 'Activity Monitor'),
      this.quitBtn,
      h('div', { class: 'lf-tb-spacer' }),
      this.seg,
      h('div', { class: 'lf-tb-spacer' }),
      h('div', { class: 'lf-search-wrap' }, svg(GLYPHS.search), search),
    );
    this.body = h('div', { class: 'lf-activity-body' });
    this.footer = h('div', { class: 'lf-activity-footer' });
    container.append(h('div', { class: 'lf-activity' }, toolbar, this.body, this.footer));
    this.render();
    // The Apps view redraws on window events (below), so a click on it isn't lost to a timed redraw.
    this.timer = window.setInterval(() => (this.tab === 'apps' ? this.renderFooter() : this.render()), 1000);
    // The Apps view follows windows as they open, close, move to the front or change title.
    const live = ['window:open', 'window:close', 'window:focus', 'window:title', 'window:minimize', 'window:restore', 'window:maximize', 'window:unmaximize', 'window:resize', 'app:register', 'app:unregister'] as const;
    for (const ev of live) this.offEvents.push(this.ctx.desktop.on(ev, () => this.tab === 'apps' && this.render()));
  }

  private setTab(t: Tab): void {
    this.tab = t;
    this.selected = null;
    this.selectedWin = null;
    this.render();
  }

  private render(): void {
    for (const b of this.seg.querySelectorAll<HTMLElement>('button')) b.classList.toggle('active', b.dataset.tab === this.tab);
    this.quitBtn.disabled = this.tab === 'apps' ? this.selectedWin === null : this.tab !== 'processes' || this.selected === null;
    this.quitBtn.title = this.tab === 'apps' ? 'Close window' : 'Quit process';
    if (this.tab === 'apps') this.renderApps();
    else if (this.tab === 'processes') this.renderProcesses();
    else if (this.tab === 'servers') this.renderServers();
    else this.renderMemory();
    this.renderFooter();
  }

  private table(head: string[], rows: { key: string | number; cells: (string | Node)[]; onclick?: () => void; ondbl?: () => void; selected?: boolean; cls?: string }[], cls: string): HTMLElement {
    const t = h('div', { class: `lf-table ${cls}` }, h('div', { class: 'lf-table-head' }, ...head.map((x) => h('span', {}, x))));
    const scroll = this.body.querySelector('.lf-table-rows')?.scrollTop ?? 0;
    const rowsEl = h('div', { class: 'lf-table-rows' });
    for (const r of rows) {
      const row = h('div', { class: `lf-table-row${r.selected ? ' selected' : ''}${r.cls ? ' ' + r.cls : ''}`, 'data-key': String(r.key) }, ...r.cells.map((c) => h('span', {}, c)));
      if (r.onclick) row.addEventListener('click', r.onclick);
      if (r.ondbl) row.addEventListener('dblclick', r.ondbl);
      rowsEl.append(row);
    }
    if (!rows.length) rowsEl.append(h('div', { class: 'lf-empty' }, 'Nothing here'));
    t.append(rowsEl);
    this.body.replaceChildren(t);
    rowsEl.scrollTop = scroll;
    return t;
  }

  /** Running apps, each followed by its windows (frontmost first), from the desktop API. */
  private renderApps(): void {
    const api = this.ctx.desktop;
    const f = this.filter;
    const wins = api.windows.list().filter((w) => !f || `${w.title} ${w.appName} ${w.appId} ${w.id}`.toLowerCase().includes(f));
    if (this.selectedWin && !wins.some((w) => w.id === this.selectedWin)) this.selectedWin = null;
    const byApp = new Map<string, WindowInfo[]>();
    for (const w of wins) byApp.set(w.appId, [...(byApp.get(w.appId) ?? []), w]);
    const state = (w: WindowInfo) => (w.focused ? 'Focused' : w.minimized ? 'Minimized' : w.maximized ? 'Zoomed' : 'Open');
    const btn = (label: string, title: string, onclick: () => void) =>
      h('button', { class: 'lf-btn small', title, onclick: (e: Event) => (e.stopPropagation(), onclick()) }, label);
    const rows: Parameters<ActivityInstance['table']>[1] = [];
    for (const [appId, list] of byApp) {
      const def = this.ctx.appRegistry.get(appId);
      rows.push({
        key: `app:${appId}`,
        cls: 'app-row',
        cells: [
          h(
            'span',
            { class: 'lf-act-app' },
            h('span', { class: 'lf-act-icon', html: def?.icon ?? '' }),
            h('b', {}, def?.name ?? appId),
            h('small', { class: 'lf-muted' }, `${list.length} window${list.length === 1 ? '' : 's'}`),
          ),
          '',
          '',
          '',
          h('span', { class: 'lf-act-actions' }, btn('Quit', `Quit ${def?.name ?? appId} (close all its windows)`, () => void api.apps.quit(appId))),
        ],
        ondbl: () => this.ctx.windowManager.activateApp(appId),
      });
      for (const w of list) {
        rows.push({
          key: w.id,
          cls: 'win-row',
          selected: w.id === this.selectedWin,
          cells: [
            h('span', { class: 'lf-act-title', title: w.title }, w.title || '(untitled)'),
            w.id,
            state(w),
            `${w.width}×${w.height}`,
            h('span', { class: 'lf-act-actions' }, btn('Show', 'Bring to the front', () => api.windows.focus(w.id)), btn('Close', 'Close this window', () => void api.windows.close(w.id))),
          ],
          onclick: () => {
            this.selectedWin = w.id;
            this.render();
          },
          ondbl: () => api.windows.focus(w.id),
        });
      }
    }
    this.table(['App / Window', 'ID', 'State', 'Size', ''], rows, 'apps');
  }

  private renderProcesses(): void {
    const procs = this.ctx.box.processes
      .getAll()
      .filter((p) => p.status !== 'zombie')
      .filter((p) => !this.filter || `${p.command} ${p.args.join(' ')}`.toLowerCase().includes(this.filter))
      .sort((a, b) => a.pid - b.pid);
    if (this.selected !== null && !procs.some((p) => p.pid === this.selected)) this.selected = null;
    this.table(
      ['PID', 'Process', 'State', 'Kind', 'Running for'],
      procs.map((p) => ({
        key: p.pid,
        selected: p.pid === this.selected,
        cells: [String(p.pid), p.command === 'shell' ? 'shell (Terminal)' : [p.command, ...p.args.slice(p.args[0] === p.command ? 1 : 0)].join(' ').slice(0, 80), p.status, p.isForeground ? 'foreground' : 'background', formatDuration(Date.now() - p.startTime)],
        onclick: () => {
          this.selected = p.pid;
          this.render();
        },
        ondbl: () => void this.quit(),
      })),
      'procs',
    );
  }

  private renderServers(): void {
    const ports = this.ctx.box.ports().filter((p) => !this.filter || String(p).includes(this.filter));
    this.table(
      ['Port', 'Address', ''],
      ports.map((p) => ({
        key: p,
        cells: [String(p), `localhost:${p}`, h('button', { class: 'lf-btn small', onclick: () => this.ctx.launch('browser', String(p)) }, 'Open in Browser')],
      })),
      'servers',
    );
  }

  private renderMemory(): void {
    const mem = (performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
    if (!this.disk || Date.now() - this.disk.at > 5000) this.disk = { ...this.ctx.box.usage('/'), at: Date.now() };
    const stat = (label: string, value: string, sub = '') => h('div', { class: 'lf-stat' }, h('small', {}, label), h('b', {}, value), sub ? h('small', {}, sub) : null);
    const pct = mem ? Math.round((mem.usedJSHeapSize / mem.jsHeapSizeLimit) * 100) : 0;
    this.body.replaceChildren(
      h(
        'div',
        { class: 'lf-stats' },
        stat('JavaScript heap', mem ? formatBytes(mem.usedJSHeapSize) : 'n/a', mem ? `of ${formatBytes(mem.jsHeapSizeLimit)} (${pct}%)` : 'This browser does not report it'),
        stat('Files in the box', `${this.disk.files.toLocaleString()}${this.disk.partial ? '+' : ''}`, formatBytes(this.disk.bytes)),
        stat('Processes', String(this.ctx.box.processes.getAll().filter((p) => p.status !== 'zombie').length)),
        stat('Servers', String(this.ctx.box.ports().length)),
        stat('Uptime', formatDuration(Date.now() - this.ctx.box.bootedAt)),
      ),
      ...(mem ? [h('div', { class: 'lf-meter' }, h('div', { style: `width:${pct}%` }))] : []),
    );
  }

  private renderFooter(): void {
    const n = this.ctx.box.processes.getAll().filter((p) => p.status !== 'zombie').length;
    const wins = this.ctx.windowManager.getAllWindows().length;
    const apps = this.ctx.windowManager.runningApps().length;
    this.footer.textContent = `${apps} app${apps === 1 ? '' : 's'} · ${wins} window${wins === 1 ? '' : 's'} · ${n} processes · ${this.ctx.box.ports().length} servers · up ${formatDuration(Date.now() - this.ctx.box.bootedAt)}`;
  }

  private async quit(): Promise<void> {
    if (this.tab === 'apps') {
      if (this.selectedWin) void this.ctx.desktop.windows.close(this.selectedWin);
      return;
    }
    if (this.selected === null) return;
    const p = this.ctx.box.processes.get(this.selected);
    if (!p) return;
    const ok = await confirmDialog(`Quit “${p.command}” (PID ${p.pid})?`, p.command === 'shell' ? 'This ends a Terminal tab’s shell.' : 'The process is stopped.', 'Quit', true);
    if (!ok) return;
    this.ctx.box.processes.kill(p.pid);
    this.selected = null;
    this.render();
  }

  unmount(): void {
    clearInterval(this.timer);
    this.offEvents.forEach((off) => off());
  }

  getTitle(): string {
    return 'Activity Monitor';
  }

  /** `desktop open activity processes`: show that view. */
  openArg(arg: string): void {
    if (arg === 'apps' || arg === 'processes' || arg === 'servers' || arg === 'memory') {
      if (this.seg) this.setTab(arg);
      else this.tab = arg;
    }
  }

  getMenus(): MenuCategory[] {
    return [
      {
        label: 'View',
        items: [
          { label: 'Apps and Windows', checked: this.tab === 'apps', action: () => this.setTab('apps') },
          { label: 'Processes', checked: this.tab === 'processes', action: () => this.setTab('processes') },
          { label: 'Servers', checked: this.tab === 'servers', action: () => this.setTab('servers') },
          { label: 'Memory', checked: this.tab === 'memory', action: () => this.setTab('memory') },
          { separator: true, label: '' },
          { label: 'Close Window', disabled: this.tab !== 'apps' || this.selectedWin === null, action: () => void this.quit() },
          { label: 'Quit Process', disabled: this.tab !== 'processes' || this.selected === null, action: () => void this.quit() },
        ],
      },
    ];
  }
}

export const activityDefinition: AppDefinition = {
  id: 'activity',
  name: 'Activity Monitor',
  icon: APP_ICONS.activity,
  chrome: 'unified',
  singleton: true,
  size: { width: 720, height: 440 },
  minSize: { width: 480, height: 260 },
  createInstance: (ctx, arg) => {
    const inst = new ActivityInstance(ctx);
    if (arg === 'apps' || arg === 'processes' || arg === 'servers' || arg === 'memory') inst.openArg(arg);
    return inst;
  },
};
