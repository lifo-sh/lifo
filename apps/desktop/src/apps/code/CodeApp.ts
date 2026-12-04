// Code: a simple code editor for the box. A file tree of the project on the left, files in tabs
// on the right, in Monaco with syntax colouring (src/apps/code/monaco.ts, loaded on first use).
// ⌘S (or Ctrl+S) saves. Opening a file from Finder, `desktop open file.js` or an example shows it
// here, with its project (the nearest folder with a package.json or .git) in the tree. Files
// changed on disk (by a Terminal, say) reload when you haven't edited them.

import type * as Monaco from 'monaco-editor';
import type { AppContext, AppInstance, MenuCategory } from '../../types';
import type { DesktopWindow } from '../../core/Window';
import { APP_ICONS, GLYPHS, fileGlyphColor } from '../../icons';
import { h, svg, showContextMenu, choiceDialog, promptDialog, type MenuEntry } from '../../core/ui';
import { HOME, basename, dirname, joinPath } from '../../core/box';
import { loadMonaco, languageFor, monacoTheme, LANGUAGE_NAMES, type MonacoApi } from './monaco';

interface Tab {
  path: string;
  model: Monaco.editor.ITextModel;
  /** The model's alternative version id when it was last saved: dirty is "differs from this". */
  saved: number;
  view: Monaco.editor.ICodeEditorViewState | null;
  unwatch: () => void;
  el: HTMLElement;
}

/** The folder a file belongs to: the nearest one up with a package.json or .git, else its own folder. */
export function projectRoot(path: string, exists: (p: string) => boolean): string {
  const start = dirname(path);
  for (let dir = start; dir !== '/' && dir !== HOME && dir.startsWith('/'); dir = dirname(dir)) {
    if (exists(joinPath(dir, 'package.json')) || exists(joinPath(dir, '.git'))) return dir;
  }
  return start;
}

const SKIP_EXPAND = new Set(['node_modules', '.git', '.next', 'dist', '.vite']);

class CodeInstance implements AppInstance {
  readonly appId = 'code';
  private win!: DesktopWindow;
  private monaco: MonacoApi | null = null;
  private editor: Monaco.editor.IStandaloneCodeEditor | null = null;
  private root = HOME;
  private expanded = new Set<string>();
  private tabs: Tab[] = [];
  private active: Tab | null = null;
  private pending: string[] = [];
  private unwatchRoot: (() => void) | null = null;
  private treeTimer = 0;
  private offTheme: (() => void) | null = null;
  private els!: { tree: HTMLElement; rootName: HTMLElement; tabs: HTMLElement; host: HTMLElement; empty: HTMLElement; status: HTMLElement };

  /** Reopened from a session: the project folder and the file that was in front. */
  private restored: { root: string | null; active: string | null } | null = null;

  constructor(private ctx: AppContext, arg?: string) {
    if (arg) this.pending.push(arg);
  }

  /** The session keeps the project folder, the open files (their paths: edits not saved are not kept) and the one in front. */
  saveState(): unknown {
    const files = [...this.tabs.map((t) => t.path), ...this.pending.filter((p) => !this.isDir(p))];
    return { root: this.root, files: [...new Set(files)], ...(this.active && { active: this.active.path }) };
  }

  restoreState(state: unknown): void {
    const s = (state ?? {}) as { root?: unknown; files?: unknown; active?: unknown };
    const vfs = this.ctx.box.vfs;
    const files = Array.isArray(s.files) ? s.files.filter((p): p is string => typeof p === 'string' && vfs.exists(p) && !this.isDir(p)) : [];
    if (!files.length && typeof s.root !== 'string') return;
    this.pending = files;
    const root = typeof s.root === 'string' && this.isDir(s.root) ? s.root : null;
    this.restored = { root, active: typeof s.active === 'string' && files.includes(s.active) ? s.active : null };
  }

  mount(container: HTMLElement, win: DesktopWindow): void {
    this.win = win;
    const btn = (glyph: string, title: string, onclick: () => void) => h('button', { class: 'lf-tb-btn', title, 'aria-label': title, onclick }, svg(glyph));
    const rootName = h('div', { class: 'lf-code-root', title: '' });
    const tree = h('div', { class: 'lf-code-tree', role: 'tree', 'aria-label': 'Files' });
    const side = h(
      'div',
      { class: 'lf-sidebar lf-code-side' },
      h('div', { class: 'lf-sidebar-spacer', 'data-drag': '' }),
      h(
        'div',
        { class: 'lf-code-side-head' },
        rootName,
        btn(GLYPHS.plus, 'New File', () => void this.newFile(this.root)),
        btn(GLYPHS.folderPlus, 'New Folder', () => void this.newFolder(this.root)),
        btn(GLYPHS.open, 'Open Folder…', () => void this.openFolder()),
      ),
      tree,
    );
    const tabs = h('div', { class: 'lf-code-tabs', 'data-drag': '', role: 'tablist' });
    const host = h('div', { class: 'lf-code-editor' });
    const empty = h('div', { class: 'lf-code-empty' });
    const status = h('div', { class: 'lf-statusbar lf-code-status' });
    container.append(h('div', { class: 'lf-code' }, side, h('div', { class: 'lf-code-main' }, tabs, h('div', { class: 'lf-code-stage' }, host, empty), status)));
    this.els = { tree, rootName, tabs, host, empty, status };
    // ⌘S or Ctrl+S anywhere in the window saves (caught before Monaco, whose own keybinding
    // depends on its focus context and missed it after Escape closed a suggestion).
    container.addEventListener(
      'keydown',
      (e) => {
        if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
          e.preventDefault();
          e.stopPropagation();
          void (e.shiftKey ? this.saveAll() : this.save());
        }
      },
      true,
    );
    tree.addEventListener('contextmenu', (e) => {
      if ((e.target as HTMLElement).closest('[data-path]')) return;
      e.preventDefault();
      showContextMenu(this.folderMenu(this.root), e.clientX, e.clientY);
    });

    const first = this.pending[0];
    this.setRoot(this.restored?.root ?? (first && this.ctx.box.vfs.exists(first) ? (this.isDir(first) ? first : projectRoot(first, (p) => this.ctx.box.vfs.exists(p))) : HOME));
    this.renderEmpty('Loading the editor…');
    void loadMonaco().then(
      (monaco) => this.ready(monaco),
      (e) => this.renderEmpty(`The editor could not load: ${(e as Error)?.message ?? e}`),
    );
  }

  private isDir(p: string): boolean {
    try {
      return this.ctx.box.vfs.stat(p).type === 'directory';
    } catch {
      return false;
    }
  }

  private ready(monaco: MonacoApi): void {
    if (!this.els) return;
    this.monaco = monaco;
    this.editor = monaco.editor.create(this.els.host, {
      model: null,
      theme: monacoTheme(this.ctx.settings.theme()),
      fontFamily: "'SF Mono', Menlo, 'Cascadia Code', 'JetBrains Mono', ui-monospace, monospace",
      fontSize: 13,
      lineHeight: 20,
      minimap: { enabled: false },
      automaticLayout: true,
      scrollBeyondLastLine: false,
      tabSize: 2,
      renderLineHighlight: 'line',
      padding: { top: 10, bottom: 10 },
      overviewRulerBorder: false,
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
      fixedOverflowWidgets: true,
    });
    this.editor.onDidChangeModelContent(() => this.refreshDirty());
    this.editor.onDidChangeCursorPosition(() => this.renderStatus());
    this.offTheme = this.ctx.settings.onChange(() => monaco.editor.setTheme(monacoTheme(this.ctx.settings.theme())));
    // Files handed over before the editor loaded: tabs first, then one switch of the editor to the
    // one in front (switching models several times in a row leaves Monaco "Canceled" errors).
    const queued = this.pending.splice(0);
    for (const p of queued) this.openPath(p, false);
    const want = this.restored?.active ?? queued.filter((p) => !this.isDir(p)).at(-1);
    const front = this.tabs.find((t) => t.path === want) ?? this.tabs.at(-1);
    this.restored = null;
    if (front) {
      this.activate(front);
      this.reveal(front.path);
    } else this.renderEmpty();
  }

  // ─── The tree ───

  private setRoot(dir: string): void {
    this.root = dir;
    this.expanded = new Set([dir]);
    this.unwatchRoot?.();
    this.unwatchRoot = this.ctx.box.vfs.watch(dir, () => {
      clearTimeout(this.treeTimer);
      this.treeTimer = window.setTimeout(() => this.renderTree(), 250);
    });
    this.els.rootName.textContent = dir === HOME ? 'Home' : basename(dir);
    this.els.rootName.title = dir;
    this.renderTree();
    this.updateTitle();
  }

  private renderTree(): void {
    const vfs = this.ctx.box.vfs;
    const scroll = this.els.tree.scrollTop;
    const rows: HTMLElement[] = [];
    const walk = (dir: string, depth: number) => {
      let entries;
      try {
        entries = vfs.readdirStat(dir);
      } catch {
        return;
      }
      entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'directory' ? -1 : 1));
      for (const e of entries) {
        if (e.name === '.git' || e.name === '.DS_Store') continue;
        const path = joinPath(dir, e.name);
        const isDir = e.type === 'directory';
        const open = isDir && this.expanded.has(path);
        const row = h(
          'div',
          {
            class: `lf-code-row${this.active?.path === path ? ' active' : ''}${e.name.startsWith('.') ? ' dim' : ''}`,
            'data-path': path,
            role: 'treeitem',
            'aria-expanded': isDir ? String(open) : undefined,
            style: `padding-left:${8 + depth * 14}px`,
            title: path,
          },
          h('span', { class: `lf-code-chev${isDir ? '' : ' none'}${open ? ' open' : ''}` }, isDir ? '›' : ''),
          isDir ? svg(GLYPHS.folder, 'lf-glyph lf-code-folder') : h('span', { class: 'lf-code-dot', style: `background:${fileGlyphColor(e.name)}` }),
          h('span', { class: 'lf-code-name' }, e.name),
        );
        row.addEventListener('click', () => {
          if (isDir) {
            if (open) this.expanded.delete(path);
            else this.expanded.add(path);
            this.renderTree();
          } else this.openPath(path);
        });
        row.addEventListener('contextmenu', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          showContextMenu(isDir ? this.folderMenu(path) : this.fileMenu(path), ev.clientX, ev.clientY);
        });
        rows.push(row);
        if (open) walk(path, depth + 1);
      }
    };
    walk(this.root, 0);
    this.els.tree.replaceChildren(...rows);
    this.els.tree.scrollTop = scroll;
  }

  /** Show `path` in the tree: expand its folders (not node_modules and the like unless asked). */
  private reveal(path: string): void {
    for (let dir = dirname(path); dir.startsWith(this.root) && dir !== this.root; dir = dirname(dir)) {
      if (SKIP_EXPAND.has(basename(dir)) && !this.expanded.has(dir)) continue;
      this.expanded.add(dir);
    }
    this.renderTree();
  }

  private fileMenu(path: string): MenuEntry[] {
    return [
      { label: 'Open', action: () => this.openPath(path) },
      { label: 'Open With Default App', action: () => this.ctx.open(path) },
      { separator: true, label: '' },
      { label: 'Rename…', action: () => void this.ctx.files.rename(path) },
      { label: 'Duplicate', action: () => this.ctx.files.duplicate(path) },
      { label: 'Copy Path', action: () => void navigator.clipboard?.writeText(path).catch(() => {}) },
      { separator: true, label: '' },
      { label: 'Show in Finder', action: () => this.ctx.launch('finder', path) },
      { label: 'Open in Terminal', action: () => this.ctx.launch('terminal', dirname(path)) },
      { separator: true, label: '' },
      { label: 'Move to Trash', action: () => this.ctx.files.moveToTrash([path]) },
    ];
  }

  private folderMenu(dir: string): MenuEntry[] {
    return [
      { label: 'New File…', action: () => void this.newFile(dir) },
      { label: 'New Folder…', action: () => void this.newFolder(dir) },
      { separator: true, label: '' },
      ...(dir !== this.root ? [{ label: 'Open as Project', action: () => this.setRoot(dir) }] : []),
      { label: 'Show in Finder', action: () => this.ctx.launch('finder', dir) },
      { label: 'Open in Terminal', action: () => this.ctx.launch('terminal', dir) },
      ...(dir !== this.root ? [{ separator: true, label: '' }, { label: 'Move to Trash', action: () => this.ctx.files.moveToTrash([dir]) }] : []),
    ];
  }

  private async newFile(dir: string): Promise<void> {
    const p = await this.ctx.files.newFile(dir);
    if (p) {
      this.expanded.add(dir);
      this.openPath(p);
    }
  }

  private async newFolder(dir: string): Promise<void> {
    const p = await this.ctx.files.newFolder(dir);
    if (p) {
      this.expanded.add(dir);
      this.expanded.add(p);
      this.renderTree();
    }
  }

  private async openFolder(): Promise<void> {
    const p = await promptDialog('Open Folder', 'A folder in the box', this.root.replace(HOME, '~'), 'Open');
    if (!p) return;
    const dir = p.replace(/^~/, HOME);
    if (this.isDir(dir)) this.setRoot(dir);
  }

  // ─── Tabs and the editor ───

  /** Open a file in a tab (or a folder as the project); `show` brings the tab to the front. */
  openPath(path: string, show = true): void {
    const vfs = this.ctx.box.vfs;
    if (!vfs.exists(path)) return;
    if (this.isDir(path)) return this.setRoot(path);
    if (!path.startsWith(this.root + '/')) this.setRoot(projectRoot(path, (p) => vfs.exists(p)));
    if (!this.monaco || !this.editor) {
      this.pending.push(path);
      return;
    }
    let tab = this.tabs.find((t) => t.path === path);
    if (!tab) {
      let text = '';
      try {
        text = vfs.readFileString(path);
      } catch {
        /* unreadable: open empty */
      }
      const model = this.monaco.editor.createModel(text, languageFor(path));
      const el = h('div', { class: 'lf-code-tab', role: 'tab', title: path, 'data-nodrag': '' });
      const t: Tab = { path, model, saved: model.getAlternativeVersionId(), view: null, unwatch: () => {}, el };
      t.unwatch = vfs.watch(path, () => this.onDiskChange(t));
      el.append(
        h('span', { class: 'lf-code-dot', style: `background:${fileGlyphColor(path)}` }),
        h('span', { class: 'lf-code-tab-name' }, basename(path)),
        h('button', { class: 'lf-code-tab-close', 'aria-label': `Close ${basename(path)}`, onclick: (e: Event) => (e.stopPropagation(), void this.closeTab(t)) }, '×'),
      );
      el.addEventListener('click', () => this.activate(t));
      el.addEventListener('auxclick', (e) => (e as MouseEvent).button === 1 && void this.closeTab(t));
      this.tabs.push(t);
      this.els.tabs.append(el);
      tab = t;
    }
    if (!show) return;
    this.activate(tab);
    this.reveal(path);
  }

  private activate(tab: Tab): void {
    if (!this.editor) return;
    if (this.active && this.active !== tab) this.active.view = this.editor.saveViewState();
    this.active = tab;
    this.editor.setModel(tab.model);
    if (tab.view) this.editor.restoreViewState(tab.view);
    for (const t of this.tabs) t.el.classList.toggle('active', t === tab);
    tab.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.els.empty.classList.remove('visible');
    this.els.host.classList.add('visible');
    this.editor.focus();
    for (const r of this.els.tree.querySelectorAll<HTMLElement>('.lf-code-row')) r.classList.toggle('active', r.dataset.path === tab.path);
    this.refreshDirty();
  }

  private dirty(t: Tab): boolean {
    return t.model.getAlternativeVersionId() !== t.saved;
  }

  private refreshDirty(): void {
    for (const t of this.tabs) t.el.classList.toggle('dirty', this.dirty(t));
    this.win.el.classList.toggle('edited', this.tabs.some((t) => this.dirty(t)));
    this.updateTitle();
    this.renderStatus();
  }

  /** The file changed on disk: take the new text unless you've edited it here. */
  private onDiskChange(t: Tab): void {
    const vfs = this.ctx.box.vfs;
    if (this.dirty(t) || !vfs.exists(t.path)) return;
    let text: string;
    try {
      text = vfs.readFileString(t.path);
    } catch {
      return;
    }
    if (text === t.model.getValue()) return;
    t.model.pushEditOperations([], [{ range: t.model.getFullModelRange(), text }], () => null);
    t.saved = t.model.getAlternativeVersionId();
    this.refreshDirty();
  }

  async save(tab = this.active): Promise<boolean> {
    if (!tab) return false;
    const vfs = this.ctx.box.vfs;
    const dir = dirname(tab.path);
    if (!vfs.exists(dir)) vfs.mkdir(dir, { recursive: true });
    vfs.writeFile(tab.path, tab.model.getValue());
    tab.saved = tab.model.getAlternativeVersionId();
    this.refreshDirty();
    return true;
  }

  private async saveAll(): Promise<void> {
    for (const t of this.tabs) if (this.dirty(t)) await this.save(t);
  }

  private async closeTab(tab: Tab): Promise<void> {
    if (this.dirty(tab)) {
      const choice = await choiceDialog(`Save changes to “${basename(tab.path)}”?`, "Your changes will be lost if you don't save them.", [
        { label: "Don't Save", danger: true },
        { label: 'Cancel' },
        { label: 'Save', primary: true },
      ]);
      if (choice === 1 || choice === -1) return;
      if (choice === 2) await this.save(tab);
    }
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    tab.unwatch();
    tab.el.remove();
    if (this.active === tab) {
      this.active = null;
      const next = this.tabs[Math.max(0, i - 1)];
      if (next) this.activate(next);
      else {
        this.editor?.setModel(null);
        this.renderEmpty();
      }
    }
    tab.model.dispose();
    this.refreshDirty();
  }

  private renderEmpty(message?: string): void {
    this.els.host.classList.remove('visible');
    this.els.empty.classList.add('visible');
    this.els.empty.replaceChildren(
      h('div', { class: 'lf-code-empty-icon', html: APP_ICONS.code }),
      h('p', {}, message ?? 'Pick a file in the tree to edit it.'),
      ...(message ? [] : [h('p', { class: 'lf-muted' }, 'From a Terminal: ', h('code', {}, 'desktop open code server.js'))]),
    );
    this.renderStatus();
  }

  private renderStatus(): void {
    const t = this.active;
    if (!t || !this.editor) {
      this.els.status.textContent = this.root.replace(HOME, '~');
      return;
    }
    const pos = this.editor.getPosition();
    const lang = LANGUAGE_NAMES[t.model.getLanguageId()] ?? t.model.getLanguageId();
    this.els.status.replaceChildren(
      h('span', { class: 'lf-code-status-path' }, t.path.replace(HOME, '~')),
      h('span', {}, this.dirty(t) ? 'Edited' : 'Saved'),
      h('span', {}, `Ln ${pos?.lineNumber ?? 1}, Col ${pos?.column ?? 1}`),
      h('span', {}, lang),
    );
  }

  private updateTitle(): void {
    if (!this.win) return;
    this.ctx.windowManager.setTitle(this.win.state.id, this.getTitle());
  }

  // ─── AppInstance ───

  getTitle(): string {
    const project = this.root === HOME ? 'Home' : basename(this.root);
    return this.active ? `${basename(this.active.path)} · ${project}` : project;
  }

  openArg(arg: string): void {
    this.openPath(arg);
  }

  focus(): void {
    this.editor?.focus();
  }

  async canClose(): Promise<boolean> {
    const dirty = this.tabs.filter((t) => this.dirty(t));
    if (!dirty.length) return true;
    const names = dirty.map((t) => basename(t.path)).join(', ');
    const choice = await choiceDialog(`Save changes to ${dirty.length === 1 ? `“${names}”` : `${dirty.length} files`}?`, dirty.length === 1 ? "Your changes will be lost if you don't save them." : names, [
      { label: "Don't Save", danger: true },
      { label: 'Cancel' },
      { label: dirty.length === 1 ? 'Save' : 'Save All', primary: true },
    ]);
    if (choice === 2) await this.saveAll();
    return choice === 0 || choice === 2;
  }

  unmount(): void {
    clearTimeout(this.treeTimer);
    this.unwatchRoot?.();
    this.offTheme?.();
    for (const t of this.tabs) {
      t.unwatch();
      t.model.dispose();
    }
    this.tabs = [];
    this.editor?.dispose();
    this.editor = null;
  }

  getMenus(): MenuCategory[] {
    const t = this.active;
    return [
      {
        label: 'File',
        items: [
          { label: 'New File…', action: () => void this.newFile(t ? dirname(t.path) : this.root) },
          { label: 'Open Folder…', action: () => void this.openFolder() },
          { separator: true, label: '' },
          { label: 'Save', shortcut: '⌘S', disabled: !t, action: () => void this.save() },
          { label: 'Save All', disabled: !this.tabs.some((x) => this.dirty(x)), action: () => void this.saveAll() },
          { label: 'Close Tab', disabled: !t, action: () => t && void this.closeTab(t) },
          { separator: true, label: '' },
          { label: 'Show in Finder', disabled: !t, action: () => t && this.ctx.launch('finder', t.path) },
          { label: 'Open Project in Terminal', action: () => this.ctx.launch('terminal', this.root) },
        ],
      },
      {
        label: 'View',
        items: [
          { label: 'Find', shortcut: '⌘F', disabled: !t, action: () => this.editor?.getAction('actions.find')?.run() },
          { label: 'Replace', disabled: !t, action: () => this.editor?.getAction('editor.action.startFindReplaceAction')?.run() },
          { label: 'Go to Line…', disabled: !t, action: () => this.editor?.getAction('editor.action.gotoLine')?.run() },
          { separator: true, label: '' },
          { label: 'Bigger Text', action: () => this.font(1) },
          { label: 'Smaller Text', action: () => this.font(-1) },
          { label: 'Wrap Lines', checked: this.wrap, action: () => this.toggleWrap() },
        ],
      },
    ];
  }

  private fontSize = 13;
  private wrap = false;

  private font(d: number): void {
    this.fontSize = Math.min(24, Math.max(10, this.fontSize + d));
    this.editor?.updateOptions({ fontSize: this.fontSize, lineHeight: Math.round(this.fontSize * 1.55) });
  }

  private toggleWrap(): void {
    this.wrap = !this.wrap;
    this.editor?.updateOptions({ wordWrap: this.wrap ? 'on' : 'off' });
  }
}

/** The app's entry (its package.json's lifo.app.entry): a window's instance. */
export function createInstance(ctx: AppContext, arg?: string): AppInstance {
  return new CodeInstance(ctx, arg);
}
