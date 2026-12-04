// Activity Monitor: what's running, laid out like the Mac's. A unified toolbar with Stop (the
// octagon) and Inspect buttons that act on the selected row, the views on the right (Apps,
// Processes, Servers, Memory) and a search field. Rows select on click, open on double-click
// (show the app or window, inspect a process, open a server), have a context menu, and follow
// the arrow keys; Delete stops the selection after asking. The Apps view follows the desktop's
// window events; the others refresh every second.

import type { AppContext, AppInstance, MenuCategory } from '../../types';
import type { DesktopWindow } from '../../core/Window';
import { GLYPHS } from '../../icons';
import { h, svg, choiceDialog, infoDialog, showContextMenu, type MenuEntry } from '../../core/ui';
import type { WindowInfo } from '../../api/types';
import { formatBytes, formatDuration } from '../../core/box';

type Tab = 'apps' | 'processes' | 'servers' | 'memory';
const TABS: { id: Tab; label: string; subtitle: string }[] = [
  { id: 'apps', label: 'Apps', subtitle: 'Apps and Windows' },
  { id: 'processes', label: 'Processes', subtitle: 'All Processes' },
  { id: 'servers', label: 'Servers', subtitle: 'Listening Ports' },
  { id: 'memory', label: 'Memory', subtitle: 'Memory and Disk' },
];

/** A row: what it stands for (the key says which: app:<id>, win:<id>, pid:<n>, port:<n>) and its cells. */
interface Row {
  key: string;
  cells: (string | Node)[];
  cls?: string;
}

const STOP_GLYPH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" xmlns="http://www.w3.org/2000/svg"><path d="M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z"/><path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6"/></svg>`;
const INSPECT_GLYPH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.6" r=".6" fill="currentColor"/></svg>`;

class ActivityInstance implements AppInstance {
  readonly appId = 'activity';
  private tab: Tab = 'apps';
  /** The selected row's key (see Row). */
  private selected: string | null = null;
  private rows: Row[] = [];
  private filter = '';
  private timer = 0;
  private offEvents: (() => void)[] = [];
  private seg!: HTMLElement;
  private subtitle!: HTMLElement;
  private stopBtn!: HTMLButtonElement;
  private inspectBtn!: HTMLButtonElement;
  private body!: HTMLElement;
  private head!: HTMLElement;
  /** The rows, one element for the window's life: it keeps focus and scroll across redraws. */
  private list!: HTMLElement;
  private footer!: HTMLElement;
  private lastSig = '';
  private disk: { files: number; bytes: number; partial: boolean; at: number } | null = null;

  constructor(private ctx: AppContext) {}

  mount(container: HTMLElement, _win: DesktopWindow): void {
    const tbBtn = (glyph: string, label: string, onclick: () => void) =>
      h('button', { class: 'lf-tb-btn lf-act-tb', title: label, 'aria-label': label, onclick }, h('span', { class: 'lf-glyph', html: glyph, 'aria-hidden': 'true' })) as HTMLButtonElement;
    this.stopBtn = tbBtn(STOP_GLYPH, 'Stop', () => void this.stop());
    this.inspectBtn = tbBtn(INSPECT_GLYPH, 'Inspect', () => this.inspect());
    this.seg = h('div', { class: 'lf-segmented text', role: 'tablist', 'data-nodrag': '' }, ...TABS.map((t) => h('button', { 'data-tab': t.id, role: 'tab', onclick: () => this.setTab(t.id) }, t.label)));
    const search = h('input', { class: 'lf-search', placeholder: 'Search', 'aria-label': 'Search' }) as HTMLInputElement;
    search.addEventListener('input', () => {
      this.filter = search.value.toLowerCase();
      this.render();
    });
    this.subtitle = h('small', {});
    const toolbar = h(
      'div',
      { class: 'lf-toolbar lf-act-toolbar', 'data-drag': '' },
      h('div', { class: 'lf-act-titles' }, h('b', {}, 'Activity Monitor'), this.subtitle),
      h('div', { class: 'lf-tb-group lf-act-buttons' }, this.stopBtn, this.inspectBtn),
      h('div', { class: 'lf-tb-spacer' }),
      this.seg,
      h('div', { class: 'lf-search-wrap' }, svg(GLYPHS.search), search),
    );
    this.head = h('div', { class: 'lf-table-head' });
    this.list = h('div', { class: 'lf-table-rows', tabindex: 0, role: 'listbox', 'aria-label': 'Activity' });
    this.body = h('div', { class: 'lf-activity-body' }, h('div', { class: 'lf-table' }, this.head, this.list));
    this.footer = h('div', { class: 'lf-activity-footer' });
    container.append(h('div', { class: 'lf-activity' }, toolbar, this.body, this.footer));

    // Rows are redrawn while you use them, so their events are handled here, on the list.
    const keyOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key ?? null;
    this.list.addEventListener('pointerdown', (e) => {
      const key = keyOf(e);
      if (e.button === 2 && key && key === this.selected) return;
      this.select(key);
    });
    this.list.addEventListener('dblclick', (e) => {
      const key = keyOf(e);
      if (key) this.open(key);
    });
    this.list.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const key = keyOf(e);
      if (!key) return;
      this.select(key);
      showContextMenu(this.rowMenu(key), e.clientX, e.clientY);
    });
    this.list.addEventListener('keydown', (e) => this.onKey(e));

    this.render();
    this.timer = window.setInterval(() => (this.tab === 'apps' ? this.renderFooter() : this.render()), 1000);
    const live = ['window:open', 'window:close', 'window:focus', 'window:title', 'window:minimize', 'window:restore', 'window:maximize', 'window:unmaximize', 'window:resize', 'app:register', 'app:unregister'] as const;
    for (const ev of live) this.offEvents.push(this.ctx.desktop.on(ev, () => this.tab === 'apps' && this.render()));
  }

  private setTab(t: Tab): void {
    if (this.tab === t) return;
    this.tab = t;
    this.selected = null;
    this.lastSig = '';
    this.list.scrollTop = 0;
    this.render();
  }

  // ─── Rendering ───

  private render(): void {
    const tab = TABS.find((t) => t.id === this.tab)!;
    for (const b of this.seg.querySelectorAll<HTMLElement>('button')) {
      const on = b.dataset.tab === this.tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    }
    this.subtitle.textContent = tab.subtitle;
    if (this.tab === 'memory') {
      this.renderMemory();
    } else {
      const { head, rows, cls } = this.tab === 'apps' ? this.appRows() : this.tab === 'processes' ? this.processRows() : this.serverRows();
      this.rows = rows;
      if (this.selected && !rows.some((r) => r.key === this.selected)) this.selected = null;
      this.drawTable(head, rows, cls);
    }
    this.updateButtons();
    this.renderFooter();
  }

  private drawTable(head: string[], rows: Row[], cls: string): void {
    const table = this.body.querySelector('.lf-table');
    if (!table) this.body.replaceChildren(h('div', { class: 'lf-table' }, this.head, this.list));
    (this.body.firstElementChild as HTMLElement).className = `lf-table ${cls}`;
    // Only touch the DOM when something changed: a click mid-redraw would be lost otherwise.
    const sig = JSON.stringify([head, rows.map((r) => [r.key, r.cls, r.cells.map((c) => (typeof c === 'string' ? c : (c as HTMLElement).textContent))])]);
    if (sig !== this.lastSig) {
      this.lastSig = sig;
      this.head.replaceChildren(...head.map((x) => h('span', {}, x)));
      this.list.replaceChildren(
        ...rows.map((r) => h('div', { class: `lf-table-row${r.cls ? ' ' + r.cls : ''}`, 'data-key': r.key, role: 'option' }, ...r.cells.map((c) => h('span', {}, c)))),
        ...(rows.length ? [] : [h('div', { class: 'lf-empty' }, this.filter ? 'No matches' : 'Nothing here')]),
      );
    }
    this.paintSelection();
  }

  private paintSelection(): void {
    for (const el of this.list.querySelectorAll<HTMLElement>('.lf-table-row')) {
      const on = el.dataset.key === this.selected;
      el.classList.toggle('selected', on);
      el.setAttribute('aria-selected', String(on));
    }
  }

  private select(key: string | null): void {
    this.selected = key;
    this.paintSelection();
    this.updateButtons();
    this.list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key ?? '')}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  private updateButtons(): void {
    const k = this.selected;
    const stoppable = !!k && !k.startsWith('port:');
    this.stopBtn.disabled = !stoppable;
    this.inspectBtn.disabled = !k;
    this.stopBtn.title = !k ? 'Stop' : k.startsWith('app:') ? 'Quit the selected app' : k.startsWith('win:') ? 'Close the selected window' : 'Quit the selected process';
  }

  /** Running apps, each followed by its windows, frontmost first. */
  private appRows(): { head: string[]; rows: Row[]; cls: string } {
    const api = this.ctx.desktop;
    const f = this.filter;
    const wins = api.windows.list().filter((w) => !f || `${w.title} ${w.appName} ${w.appId} ${w.id}`.toLowerCase().includes(f));
    const byApp = new Map<string, WindowInfo[]>();
    for (const w of wins) byApp.set(w.appId, [...(byApp.get(w.appId) ?? []), w]);
    const state = (w: WindowInfo) => (w.focused ? 'Front' : w.minimized ? 'Minimized' : w.maximized ? 'Zoomed' : 'Open');
    const rows: Row[] = [];
    for (const [appId, list] of byApp) {
      const def = this.ctx.appRegistry.get(appId);
      rows.push({
        key: `app:${appId}`,
        cls: 'app-row',
        cells: [h('span', { class: 'lf-act-app' }, h('span', { class: 'lf-act-icon', html: def?.icon ?? '' }), h('b', {}, def?.name ?? appId)), appId, `${list.length} window${list.length === 1 ? '' : 's'}`, ''],
      });
      for (const w of list) rows.push({ key: `win:${w.id}`, cls: 'win-row', cells: [w.title || '(untitled)', w.id, state(w), `${w.width}×${w.height}`] });
    }
    return { head: ['Name', 'ID', 'State', 'Size'], rows, cls: 'apps' };
  }

  private processRows(): { head: string[]; rows: Row[]; cls: string } {
    const procs = this.ctx.box.processes
      .getAll()
      .filter((p) => p.status !== 'zombie')
      .filter((p) => !this.filter || `${p.command} ${p.args.join(' ')}`.toLowerCase().includes(this.filter))
      .sort((a, b) => a.pid - b.pid);
    return {
      head: ['PID', 'Process', 'State', 'Kind', 'Running for'],
      rows: procs.map((p) => ({
        key: `pid:${p.pid}`,
        cells: [String(p.pid), this.processName(p), p.status, p.isForeground ? 'foreground' : 'background', formatDuration(Date.now() - p.startTime)],
      })),
      cls: 'procs',
    };
  }

  private processName(p: { command: string; args: string[] }): string {
    return p.command === 'shell' ? 'shell (Terminal)' : [p.command, ...p.args.slice(p.args[0] === p.command ? 1 : 0)].join(' ').slice(0, 80);
  }

  private serverRows(): { head: string[]; rows: Row[]; cls: string } {
    const ports = this.ctx.box.ports().filter((p) => !this.filter || String(p).includes(this.filter));
    return { head: ['Port', 'Address'], rows: ports.map((p) => ({ key: `port:${p}`, cells: [String(p), `localhost:${p}`] })), cls: 'servers' };
  }

  private renderMemory(): void {
    this.rows = [];
    this.selected = null;
    this.lastSig = '';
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

  // ─── Actions on the selected row ───

  /** Double-click or Enter: show the app or window, inspect a process, open a server. */
  private open(key: string): void {
    const [kind, id] = split(key);
    if (kind === 'app') this.ctx.windowManager.activateApp(id);
    else if (kind === 'win') this.ctx.desktop.windows.focus(id);
    else if (kind === 'port') this.ctx.launch('browser', id);
    else this.inspect(key);
  }

  /** Stop: quit the app, close the window or end the process, after asking (Force skips the app's own "save changes?"). */
  private async stop(key = this.selected, force?: boolean): Promise<void> {
    if (!key || key.startsWith('port:')) return;
    const [kind, id] = split(key);
    const api = this.ctx.desktop;
    if (force === undefined) {
      const what = this.describe(key);
      const choice = await choiceDialog(
        kind === 'win' ? `Close “${what}”?` : `Do you want to quit “${what}”?`,
        kind === 'app'
          ? 'Its windows close. An app with unsaved changes asks about them first; Force Quit closes it anyway.'
          : kind === 'win'
            ? 'The window closes. If it has unsaved changes, its app asks about them first; Force Close closes it anyway.'
            : this.ctx.box.processes.get(Number(id))?.command === 'shell'
              ? 'This ends a Terminal tab’s shell.'
              : 'The process is stopped.',
        [{ label: 'Cancel' }, { label: kind === 'win' ? 'Force Close' : 'Force Quit', danger: true }, { label: kind === 'win' ? 'Close' : 'Quit', primary: true }],
      );
      if (choice <= 0) return;
      force = choice === 1;
    }
    if (kind === 'app') await api.apps.quit(id, { force });
    else if (kind === 'win') await api.windows.close(id, { force });
    else this.ctx.box.processes.kill(Number(id));
    this.render();
  }

  private describe(key: string): string {
    const [kind, id] = split(key);
    if (kind === 'app') return this.ctx.appRegistry.get(id)?.name ?? id;
    if (kind === 'win') return this.ctx.desktop.windows.get(id)?.title ?? id;
    if (kind === 'pid') return this.ctx.box.processes.get(Number(id))?.command ?? `PID ${id}`;
    return `localhost:${id}`;
  }

  /** Inspect: the selection's details. */
  private inspect(key = this.selected): void {
    if (!key) return;
    const [kind, id] = split(key);
    const row = (k: string, v: string | null | undefined) => (v ? h('div', { class: 'lf-info-row' }, h('span', {}, k), h('span', {}, v)) : null);
    let title = '';
    let rows: (HTMLElement | null)[] = [];
    if (kind === 'app') {
      const a = this.ctx.desktop.apps.get(id);
      const def = this.ctx.appRegistry.get(id);
      if (!a || !def) return;
      title = a.name;
      rows = [
        row('App ID', a.id),
        row('Kind', a.source === 'builtin' ? 'Comes with Lifo Desktop' : a.source === 'installed' ? 'Installed package' : 'Added for this session'),
        row('Package', a.package ? `${a.package} ${a.version}` : null),
        row('Bundle', def.packageDir ?? (a.source === 'builtin' && !a.hidden ? `/Applications/${a.name}.app` : null)),
        row('Windows', String(a.windows)),
        row('Opens', a.extensions.length ? a.extensions.join(' ') : null),
        row('URL schemes', def.schemes?.length ? def.schemes.map((s) => `${s}:`).join(' ') : null),
        row('Commands', Object.keys(def.manifest?.commands ?? {}).join(' ') || null),
        row('In the Dock', a.pinned ? 'Yes' : 'No'),
        row('Opens at login', a.launchAtStartup ? 'Yes' : 'No'),
      ];
    } else if (kind === 'win') {
      const w = this.ctx.desktop.windows.get(id);
      if (!w) return;
      title = w.title || id;
      rows = [row('Window', w.id), row('App', `${w.appName} (${w.appId})`), row('State', w.focused ? 'Front' : w.minimized ? 'Minimized' : w.maximized ? 'Zoomed' : 'Open'), row('Position', `${w.x}, ${w.y}`), row('Size', `${w.width} × ${w.height}`)];
    } else if (kind === 'pid') {
      const p = this.ctx.box.processes.get(Number(id));
      if (!p) return;
      title = p.command;
      rows = [
        row('PID', String(p.pid)),
        row('Parent', p.ppid !== undefined ? String(p.ppid) : null),
        row('Command', [p.command, ...p.args.slice(p.args[0] === p.command ? 1 : 0)].join(' ')),
        row('Folder', p.cwd),
        row('State', p.status),
        row('Kind', p.isForeground ? 'Foreground' : 'Background'),
        row('Started', new Date(p.startTime).toLocaleTimeString()),
        row('Running for', formatDuration(Date.now() - p.startTime)),
      ];
    } else {
      title = `localhost:${id}`;
      rows = [row('Port', id), row('Address', `localhost:${id}`), row('Open it', 'double-click the row, or: desktop open :' + id)];
    }
    infoDialog(title, h('div', { class: 'lf-info' }, ...rows));
  }

  private rowMenu(key: string): MenuEntry[] {
    const [kind, id] = split(key);
    const inspect: MenuEntry = { label: 'Inspect', shortcut: '⌘I', action: () => this.inspect(key) };
    if (kind === 'app')
      return [
        { label: 'Show', action: () => this.open(key) },
        { separator: true, label: '' },
        { label: 'Quit', action: () => void this.stop(key, false) },
        { label: 'Force Quit', action: () => void this.stop(key, true) },
        { separator: true, label: '' },
        inspect,
      ];
    if (kind === 'win')
      return [
        { label: 'Show', action: () => this.open(key) },
        { separator: true, label: '' },
        { label: 'Close', action: () => void this.stop(key, false) },
        { label: 'Force Close', action: () => void this.stop(key, true) },
        { separator: true, label: '' },
        inspect,
      ];
    if (kind === 'pid')
      return [
        { label: 'Quit', action: () => void this.stop(key, false) },
        { label: 'Force Quit', action: () => void this.stop(key, true) },
        { separator: true, label: '' },
        inspect,
      ];
    return [{ label: 'Open in Browser', action: () => this.ctx.launch('browser', id) }, { separator: true, label: '' }, inspect];
  }

  private onKey(e: KeyboardEvent): void {
    const cmd = e.metaKey || e.ctrlKey;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!this.rows.length) return;
      const i = this.rows.findIndex((r) => r.key === this.selected);
      const next = i < 0 ? (e.key === 'ArrowDown' ? 0 : this.rows.length - 1) : Math.max(0, Math.min(this.rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      this.select(this.rows[next].key);
    } else if (e.key === 'Enter' && this.selected) {
      e.preventDefault();
      this.open(this.selected);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected) {
      e.preventDefault();
      void this.stop();
    } else if (cmd && e.key.toLowerCase() === 'i' && this.selected) {
      e.preventDefault();
      this.inspect();
    } else if (e.key === 'Escape') {
      this.select(null);
    }
  }

  // ─── AppInstance ───

  unmount(): void {
    clearInterval(this.timer);
    this.offEvents.forEach((off) => off());
  }

  focus(): void {
    this.list?.focus({ preventScroll: true });
  }

  getTitle(): string {
    return 'Activity Monitor';
  }

  /** The session keeps the view it shows. */
  saveState(): unknown {
    return { tab: this.tab };
  }

  restoreState(state: unknown): void {
    const tab = (state as { tab?: unknown } | undefined)?.tab;
    if (typeof tab === 'string') this.openArg(tab);
  }

  /** `desktop open activity processes`: show that view. */
  openArg(arg: string): void {
    if (TABS.some((t) => t.id === arg)) {
      if (this.seg) this.setTab(arg as Tab);
      else this.tab = arg as Tab;
    }
  }

  getMenus(): MenuCategory[] {
    const k = this.selected;
    return [
      {
        label: 'View',
        items: TABS.map((t) => ({ label: t.subtitle, checked: this.tab === t.id, action: () => this.setTab(t.id) })),
      },
      {
        label: 'Process',
        items: [
          { label: k?.startsWith('win:') ? 'Close Window' : 'Quit', shortcut: '⌫', disabled: !k || k.startsWith('port:'), action: () => void this.stop() },
          { label: 'Inspect', shortcut: '⌘I', disabled: !k, action: () => this.inspect() },
        ],
      },
    ];
  }
}

const split = (key: string): [string, string] => {
  const i = key.indexOf(':');
  return [key.slice(0, i), key.slice(i + 1)];
};

/** The app's entry (its package.json's lifo.app.entry): a window's instance. */
export function createInstance(ctx: AppContext, arg?: string): AppInstance {
  const inst = new ActivityInstance(ctx);
  if (arg) inst.openArg(arg);
  return inst;
}
