// Examples: the playground's example projects as cards. Running one writes its files into
// ~/Examples/<id>, types its commands into a Terminal there and opens the Browser next to it
// when its server is up (src/examples/runner.ts, the same path as `desktop examples open`).
// Cards follow each run live through the example:change event.

import type { AppDefinition, AppContext, AppInstance, MenuCategory } from '../../types';
import type { DesktopWindow } from '../../core/Window';
import type { ExampleInfo } from '../../api/types';
import { APP_ICONS, GLYPHS } from '../../icons';
import { h, svg, showContextMenu, type MenuEntry } from '../../core/ui';
import { HOME } from '../../core/box';
import { CATEGORIES, EXAMPLES } from '../../examples/registry';

const LOGOS = new Map(EXAMPLES.map((e) => [e.id, e.logo]));

class ExamplesInstance implements AppInstance {
  readonly appId = 'examples';
  private body!: HTMLElement;
  private filter = '';
  private off: (() => void)[] = [];
  private failed = new Map<string, string>();

  constructor(private ctx: AppContext) {}

  mount(container: HTMLElement, _win: DesktopWindow): void {
    const search = h('input', { class: 'lf-search', placeholder: 'Search', 'aria-label': 'Search examples', spellcheck: 'false' }) as HTMLInputElement;
    search.addEventListener('input', () => {
      this.filter = search.value.trim().toLowerCase();
      this.render();
    });
    const toolbar = h(
      'div',
      { class: 'lf-toolbar', 'data-drag': '' },
      h('div', { class: 'lf-toolbar-title' }, 'Examples'),
      h('div', { class: 'lf-tb-spacer' }),
      h('button', { class: 'lf-tb-btn', title: 'Open ~/Examples in Finder', 'aria-label': 'Open the Examples folder in Finder', onclick: () => this.ctx.launch('finder', this.examplesDir()) }, svg(GLYPHS.folder)),
      h('div', { class: 'lf-search-wrap' }, svg(GLYPHS.search), search),
    );
    this.body = h('div', { class: 'lf-examples-body' });
    container.append(h('div', { class: 'lf-examples' }, toolbar, this.body));
    this.off.push(this.ctx.eventBus.on('example:change', () => this.render()));
    this.off.push(this.ctx.settings.onChange(() => this.render()));
    this.render();
  }

  private examplesDir(): string {
    const dir = `${HOME}/Examples`;
    if (!this.ctx.box.vfs.exists(dir)) this.ctx.box.vfs.mkdir(dir, { recursive: true });
    return dir;
  }

  private render(): void {
    const all = this.ctx.desktop.examples.list();
    const list = all.filter((e) => !this.filter || `${e.name} ${e.description} ${e.category} ${e.id}`.toLowerCase().includes(this.filter));
    const scroll = this.body.scrollTop;
    const intro = h(
      'div',
      { class: 'lf-examples-intro' },
      h('h1', {}, 'Run a real project'),
      h(
        'p',
        {},
        'Each example is a whole app. Its files go in ~/Examples, its commands run in a Terminal, and when its server is up it opens in the Browser beside it. The first run installs its packages from npm, which takes a minute.',
      ),
    );
    const sections = CATEGORIES.filter((cat) => list.some((e) => e.category === cat)).map((cat) =>
      h('section', { class: 'lf-examples-section' }, h('h2', {}, cat), h('div', { class: 'lf-examples-grid' }, ...list.filter((e) => e.category === cat).map((e) => this.card(e)))),
    );
    this.body.replaceChildren(
      intro,
      ...sections,
      ...(list.length ? [] : [h('div', { class: 'lf-empty' }, `No example matches “${this.filter}”`)]),
      h('p', { class: 'lf-examples-foot' }, 'From a Terminal: ', h('code', {}, 'desktop examples'), ' lists them, ', h('code', {}, `desktop examples open ${all[0]?.id ?? 'vite-react'}`), ' runs one.'),
      this.startupToggle(),
    );
    this.body.scrollTop = scroll;
  }

  /** "Show at startup": this app's login item, the same switch as in System Settings. */
  private startupToggle(): HTMLElement {
    const box = h('input', { type: 'checkbox', class: 'lf-checkbox' }) as HTMLInputElement;
    box.checked = !!this.ctx.desktop.apps.get('examples')?.launchAtStartup;
    box.addEventListener('change', () => this.ctx.desktop.apps.setLaunchAtStartup('examples', box.checked));
    return h('label', { class: 'lf-examples-startup' }, box, 'Show Examples when Lifo Desktop starts');
  }

  private card(e: ExampleInfo): HTMLElement {
    const run = e.run;
    const state = run?.state;
    const failed = this.failed.get(e.id);
    let status: HTMLElement | null = null;
    if (failed) status = h('div', { class: 'lf-ex-status failed' }, failed);
    else if (state === 'starting') status = h('div', { class: 'lf-ex-status starting' }, h('i', {}), run!.port ? `Starting on port ${run!.port}…` : 'Installing and starting…');
    else if (state === 'ready') status = h('div', { class: 'lf-ex-status ready' }, h('i', {}), run!.url ? `Running at ${run!.url}` : 'Ran in Terminal');
    else if (state === 'stopped') status = h('div', { class: 'lf-ex-status stopped' }, h('i', {}), 'Stopped');

    const live = state === 'starting' || state === 'ready';
    const action = h(
      'button',
      {
        class: `lf-btn small${live ? '' : ' primary'}`,
        onclick: (ev: Event) => {
          ev.stopPropagation();
          void this.open(e.id);
        },
      },
      live ? 'Show' : state === 'stopped' ? 'Run Again' : 'Run',
    );
    const more = h(
      'button',
      {
        class: 'lf-ex-more',
        title: 'More',
        'aria-label': `More for ${e.name}`,
        onclick: (ev: Event) => {
          ev.stopPropagation();
          const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
          showContextMenu(this.menu(e), r.left, r.bottom + 4);
        },
      },
      '•••',
    );
    const card = h(
      'div',
      { class: `lf-ex-card${live ? ' live' : ''}`, role: 'button', tabindex: 0, 'data-example': e.id, 'aria-label': `${e.name}: ${e.description}` },
      h(
        'div',
        { class: 'lf-ex-top' },
        h('div', { class: 'lf-ex-logo', html: LOGOS.get(e.id) ?? APP_ICONS.examples }),
        h(
          'div',
          { class: 'lf-ex-text' },
          h('div', { class: 'lf-ex-name' }, e.name, e.note ? h('span', { class: 'lf-ex-note' }, e.note) : null),
          h('div', { class: 'lf-ex-desc' }, e.description),
          status,
        ),
      ),
      h(
        'div',
        { class: 'lf-ex-bottom' },
        h('code', { class: 'lf-ex-cmd', title: e.command }, e.command),
        e.port !== null ? h('span', { class: 'lf-ex-port' }, `:${e.port}`) : null,
        more,
        action,
      ),
    );
    card.addEventListener('click', () => void this.open(e.id));
    card.addEventListener('keydown', (ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), void this.open(e.id)));
    card.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      showContextMenu(this.menu(e), ev.clientX, ev.clientY);
    });
    return card;
  }

  private menu(e: ExampleInfo): MenuEntry[] {
    const run = e.run;
    const exists = this.ctx.box.vfs.exists(e.folder);
    const live = run?.state === 'starting' || run?.state === 'ready';
    return [
      { label: live ? 'Show' : 'Run', action: () => void this.open(e.id) },
      { label: 'Start Over (rewrite its files)', action: () => void this.open(e.id, true) },
      { separator: true, label: '' },
      { label: `Edit ${e.main} in Code`, disabled: !exists, action: () => this.ctx.launch('code', `${e.folder}/${e.main}`) },
      { label: 'Show in Finder', disabled: !exists, action: () => this.ctx.launch('finder', e.folder) },
      { label: 'Open in Terminal', disabled: !exists, action: () => this.ctx.launch('terminal', e.folder) },
      { separator: true, label: '' },
      { label: 'Stop (close its Terminal)', disabled: !run?.terminal, action: () => run?.terminal && void this.ctx.desktop.windows.close(run.terminal, { force: true }) },
      { label: `Copy: desktop examples open ${e.id}`, action: () => void navigator.clipboard?.writeText(`desktop examples open ${e.id}`).catch(() => {}) },
    ];
  }

  private async open(id: string, fresh = false): Promise<void> {
    this.failed.delete(id);
    try {
      await this.ctx.desktop.examples.open(id, { fresh });
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      this.failed.set(id, `Could not start: ${msg}`);
      console.error(`[desktop] example ${id}:`, err);
      this.render();
    }
  }

  unmount(): void {
    this.off.forEach((f) => f());
  }

  getTitle(): string {
    return 'Examples';
  }

  getMenus(): MenuCategory[] {
    const list = this.ctx.desktop.examples.list();
    return [
      {
        label: 'File',
        items: [{ label: 'Open Examples Folder', action: () => this.ctx.launch('finder', this.examplesDir()) }],
      },
      {
        label: 'Run',
        items: list.map((e) => ({ label: e.name, checked: e.run?.state === 'starting' || e.run?.state === 'ready', action: () => void this.open(e.id) })),
      },
    ];
  }

  /** `desktop open examples <id>`: run that example. */
  openArg(arg: string): void {
    if (this.ctx.desktop.examples.get(arg)) void this.open(arg);
  }
}

export const examplesDefinition: AppDefinition = {
  id: 'examples',
  name: 'Examples',
  icon: APP_ICONS.examples,
  chrome: 'unified',
  singleton: true,
  // The welcome: shown when the desktop starts until it's turned off (its checkbox, or Settings).
  launchAtStartup: true,
  size: { width: 900, height: 620 },
  minSize: { width: 460, height: 320 },
  createInstance: (ctx, arg) => {
    const inst = new ExamplesInstance(ctx);
    if (arg) setTimeout(() => inst.openArg(arg), 0);
    return inst;
  },
};
