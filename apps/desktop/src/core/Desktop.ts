// The desktop surface: the wallpaper, icons for the box's disk and the files in ~/Desktop, and
// its right-click menu. Clicking it unfocuses every window. Icons are selected like a Mac's:
// click, ⌘ or Ctrl-click to toggle, Shift-click to add, or drag a rectangle over them
// (./marquee.ts); the selection opens, moves to the Trash and drags together.

import { h, showContextMenu, type MenuEntry } from './ui';
import { DISK_ICON, FOLDER_ICON, fileIcon } from '../icons';
import { wallpaperCss, type Settings } from './settings';
import { HOME, joinPath } from './box';
import type { DesktopBox } from './box';
import type { FileOps } from './files';
import { DRAG_MIME } from './Dock';
import { installMarquee } from './marquee';

const DESKTOP = `${HOME}/Desktop`;

export interface DesktopDeps {
  box: DesktopBox;
  settings: Settings;
  files: FileOps;
  open: (path: string) => void;
  launch: (appId: string, arg?: string) => void;
  blur: () => void;
}

export class Desktop {
  readonly el: HTMLElement;
  readonly windowLayer: HTMLElement;
  private wallpaper: HTMLElement;
  private iconsEl: HTMLElement;
  private selected = new Set<string>();

  constructor(root: HTMLElement, private d: DesktopDeps) {
    this.wallpaper = h('div', { class: 'lf-wallpaper' });
    this.iconsEl = h('div', { class: 'lf-desktop-icons', tabindex: -1, role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Desktop' });
    this.windowLayer = h('div', { class: 'lf-window-layer' });
    this.el = h('div', { class: 'lf-desktop' }, this.wallpaper, this.iconsEl, this.windowLayer);
    root.append(this.el);

    const onSurface = (e: Event) => e.target === this.wallpaper || e.target === this.iconsEl || e.target === this.el;
    this.el.addEventListener('pointerdown', (e) => {
      if (onSurface(e)) d.blur();
    });
    // Drag on empty space: a selection rectangle (a plain click clears the selection).
    installMarquee({
      container: this.el,
      before: this.windowLayer,
      canStart: onSurface,
      items: () =>
        [...this.iconsEl.querySelectorAll<HTMLElement>('.lf-desktop-icon')].map((el) => ({
          key: el.dataset.path!,
          els: [el.querySelector('.lf-desktop-icon-img')!, el.querySelector('.lf-desktop-icon-name')!],
        })),
      selection: () => this.selected,
      select: (paths) => this.select(paths),
      onEnd: () => this.selected.size && this.iconsEl.focus({ preventScroll: true }),
    });
    this.iconsEl.addEventListener('keydown', (e) => this.onKey(e));
    this.el.addEventListener('contextmenu', (e) => {
      if (!onSurface(e)) return;
      e.preventDefault();
      showContextMenu(this.surfaceMenu(), e.clientX, e.clientY);
    });
    this.el.addEventListener('dragover', (e) => {
      if (onSurface(e) && e.dataTransfer?.types.includes(DRAG_MIME)) e.preventDefault();
    });
    this.el.addEventListener('drop', (e) => {
      if (!onSurface(e)) return;
      const raw = e.dataTransfer?.getData(DRAG_MIME);
      if (!raw) return;
      e.preventDefault();
      d.files.move(JSON.parse(raw), DESKTOP);
    });

    d.settings.onChange(() => this.applySettings());
    d.box.vfs.watch(DESKTOP, () => this.renderIcons());
    this.applySettings();
    this.renderIcons();
  }

  private applySettings(): void {
    this.wallpaper.style.background = wallpaperCss(this.d.settings.get('wallpaper'));
    this.iconsEl.style.display = this.d.settings.get('showDesktopIcons') ? '' : 'none';
  }

  private select(paths: string[]): void {
    this.selected = new Set(paths);
    for (const el of this.iconsEl.querySelectorAll<HTMLElement>('.lf-desktop-icon')) {
      const on = this.selected.has(el.dataset.path!);
      el.classList.toggle('selected', on);
      el.setAttribute('aria-selected', String(on));
    }
  }

  /** The selected paths, in icon order. */
  selection(): string[] {
    return [...this.iconsEl.querySelectorAll<HTMLElement>('.lf-desktop-icon')].map((el) => el.dataset.path!).filter((p) => this.selected.has(p));
  }

  /** Keys on the desktop: open, Trash, select all, clear. */
  private onKey(e: KeyboardEvent): void {
    const cmd = e.metaKey || e.ctrlKey;
    const sel = this.selection();
    if (e.key === 'Enter' || (cmd && e.key === 'ArrowDown')) {
      e.preventDefault();
      for (const p of sel) this.d.open(p);
    } else if (e.key === 'Delete' || (cmd && e.key === 'Backspace')) {
      e.preventDefault();
      const files = sel.filter((p) => p !== '/');
      if (files.length) this.d.files.moveToTrash(files);
    } else if (cmd && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.select([...this.iconsEl.querySelectorAll<HTMLElement>('.lf-desktop-icon')].map((el) => el.dataset.path!));
    } else if (e.key === 'Escape') {
      this.select([]);
    }
  }

  renderIcons(): void {
    const vfs = this.d.box.vfs;
    const entries: { path: string; name: string; icon: string; disk?: boolean }[] = [{ path: '/', name: 'Lifo HD', icon: DISK_ICON, disk: true }];
    try {
      for (const e of vfs.readdir(DESKTOP).filter((e) => !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))) {
        const path = joinPath(DESKTOP, e.name);
        entries.push({ path, name: e.name, icon: e.type === 'directory' ? FOLDER_ICON : fileIcon(e.name) });
      }
    } catch {
      /* no Desktop folder */
    }
    this.iconsEl.replaceChildren(
      ...entries.map((entry) => {
        const el = h(
          'div',
          { class: 'lf-desktop-icon', 'data-path': entry.path, draggable: entry.disk ? 'false' : 'true', tabindex: 0, title: entry.path },
          h('div', { class: 'lf-desktop-icon-img', html: entry.icon }),
          h('div', { class: 'lf-desktop-icon-name' }, entry.name),
        );
        // ⌘ or Ctrl-click toggles, Shift-click adds, a plain click selects just this one (but
        // keeps a multiple selection until the click ends, so it can be dragged as a whole).
        el.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          this.d.blur();
          if (e.button === 2 && this.selected.has(entry.path)) return;
          const next = new Set(this.selected);
          if (e.metaKey || e.ctrlKey) next.has(entry.path) ? next.delete(entry.path) : next.add(entry.path);
          else if (e.shiftKey) next.add(entry.path);
          else if (!next.has(entry.path)) next.clear(), next.add(entry.path);
          this.select([...next]);
        });
        el.addEventListener('click', (e) => {
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && this.selected.size > 1) this.select([entry.path]);
        });
        el.addEventListener('dblclick', () => this.d.open(entry.path));
        el.addEventListener('dragstart', (e) => {
          const paths = this.selected.has(entry.path) ? this.selection().filter((p) => p !== '/') : [entry.path];
          e.dataTransfer?.setData(DRAG_MIME, JSON.stringify(paths));
          e.dataTransfer?.setData('text/plain', paths.join('\n'));
        });
        el.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!this.selected.has(entry.path)) this.select([entry.path]);
          const sel = this.selection();
          showContextMenu(sel.length > 1 ? this.manyMenu(sel) : this.iconMenu(entry.path, !!entry.disk), e.clientX, e.clientY);
        });
        return el;
      }),
    );
    // Keep the selection across a re-render (a file added to or removed from ~/Desktop).
    this.select([...this.selected].filter((p) => entries.some((e) => e.path === p)));
  }

  private surfaceMenu(): MenuEntry[] {
    const { files, launch } = this.d;
    return [
      { label: 'New Folder', action: () => void files.newFolder(DESKTOP) },
      { label: 'New File', action: () => void files.newFile(DESKTOP) },
      { separator: true, label: '' },
      { label: 'Open in Terminal', action: () => launch('terminal', DESKTOP) },
      { label: 'Open in Finder', action: () => launch('finder', DESKTOP) },
      { separator: true, label: '' },
      { label: 'Change Wallpaper…', action: () => launch('settings', 'wallpaper') },
      { label: this.d.settings.get('showDesktopIcons') ? 'Hide Desktop Icons' : 'Show Desktop Icons', action: () => this.d.settings.set('showDesktopIcons', !this.d.settings.get('showDesktopIcons')) },
    ];
  }

  /** Right-click on one of several selected icons. */
  private manyMenu(paths: string[]): MenuEntry[] {
    const files = paths.filter((p) => p !== '/');
    return [
      { label: `Open ${paths.length} Items`, action: () => paths.forEach((p) => this.d.open(p)) },
      { label: 'Copy Paths', action: () => void navigator.clipboard?.writeText(paths.join('\n')).catch(() => {}) },
      { separator: true, label: '' },
      { label: `Move ${files.length} Item${files.length === 1 ? '' : 's'} to Trash`, disabled: !files.length, action: () => this.d.files.moveToTrash(files) },
    ];
  }

  private iconMenu(path: string, disk: boolean): MenuEntry[] {
    const { files, launch, open } = this.d;
    const items: MenuEntry[] = [
      { label: 'Open', action: () => open(path) },
      { label: 'Open in Terminal', action: () => launch('terminal', disk ? '/' : path) },
      { label: 'Get Info', action: () => files.getInfo(path) },
    ];
    if (!disk) {
      items.push(
        { separator: true, label: '' },
        { label: 'Rename', action: () => void files.rename(path) },
        { label: 'Duplicate', action: () => files.duplicate(path) },
        { label: 'Copy Path', action: () => void navigator.clipboard?.writeText(path) },
        { separator: true, label: '' },
        { label: 'Move to Trash', action: () => files.moveToTrash([path]) },
      );
    }
    return items;
  }
}
