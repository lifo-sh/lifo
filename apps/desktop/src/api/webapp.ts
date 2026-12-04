// Windows whose content comes from the API: apps registered with an AppSpec (a URL, HTML or a
// mount function) and panels from windows.create(). URLs of servers in the box go through the
// preview service worker, like the Browser app.

import type { AppContext, AppDefinition, AppInstance } from '../types';
import type { DesktopWindow } from '../core/Window';
import type { AppSpec, AppWindow, CreateWindowOptions, WindowContent } from './types';
import { h } from '../core/ui';
import { APP_ICONS, iconFrom } from '../icons';
import { parseUrlTarget } from './targets';

/** Pages from the API: scripts run, but without allow-same-origin they can't reach the desktop. */
const HTML_SANDBOX = 'allow-scripts allow-forms allow-popups allow-modals allow-downloads';
/** Box servers and URLs, as in the Browser app. */
const URL_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads';

class ContentInstance implements AppInstance {
  private cleanup: (() => void) | null = null;
  private frame: HTMLIFrameElement | null = null;
  private restored: { state: unknown } | null = null;
  private stateFn: (() => unknown) | null = null;

  constructor(
    readonly appId: string,
    private content: WindowContent,
    private title: string,
    private ctx: AppContext,
    private arg?: string,
  ) {}

  mount(container: HTMLElement, win: DesktopWindow): void {
    const body = h('div', { class: 'lf-webapp' });
    container.append(body);
    const id = win.state.id;
    const handle: AppWindow = {
      id,
      arg: this.arg,
      restored: !!this.restored,
      restoredState: this.restored?.state,
      setTitle: (t) => this.ctx.windowManager.setTitle(id, String(t)),
      close: () => void this.ctx.windowManager.closeWindow(id),
      onSaveState: (fn) => {
        this.stateFn = typeof fn === 'function' ? fn : null;
      },
    };
    const fail = (e: unknown) => {
      console.error(`[desktop] ${this.appId}:`, e);
      body.replaceChildren(h('div', { class: 'lf-webapp-error' }, `This window could not show its content: ${(e as Error)?.message ?? e}`));
    };
    try {
      if (this.content.mount) {
        const r = this.content.mount(body, handle);
        if (typeof r === 'function') this.cleanup = r;
      } else if (this.content.html !== undefined) {
        this.frame = h('iframe', { class: 'lf-webapp-frame', title: this.title, sandbox: HTML_SANDBOX }) as HTMLIFrameElement;
        this.frame.srcdoc = this.content.html;
        body.append(this.frame);
      } else if (this.content.url !== undefined) {
        const url = this.content.url.replace(/\{arg\}/g, encodeURIComponent(this.arg ?? ''));
        this.frame = h('iframe', { class: 'lf-webapp-frame', title: this.title, sandbox: URL_SANDBOX }) as HTMLIFrameElement;
        this.frame.addEventListener('load', () => this.syncTitle(id));
        body.append(this.frame);
        void this.resolveUrl(url).then((src) => {
          if (this.frame) this.frame.src = src;
        }, fail);
      }
    } catch (e) {
      fail(e);
    }
  }

  private async resolveUrl(url: string): Promise<string> {
    const t = parseUrlTarget(url);
    if (t?.kind !== 'box') return url;
    const src = await this.ctx.box.previewUrl(t.port, t.path);
    if (!src) throw new Error('showing a server in the box needs service workers, which this browser has turned off');
    return src;
  }

  /** Same-origin pages (box servers) name the window after their <title>. */
  private syncTitle(id: string): void {
    try {
      const t = this.frame?.contentDocument?.title;
      if (t) this.ctx.windowManager.setTitle(id, t);
    } catch {
      /* cross-origin page */
    }
  }

  /** What the app's onSaveState() function returns. */
  saveState(): unknown {
    return this.stateFn?.();
  }

  /** Reopened from a saved session: mount() hands this to the app as win.restoredState. */
  restoreState(state: unknown): void {
    this.restored = { state };
  }

  unmount(): void {
    this.stateFn = null;
    try {
      this.cleanup?.();
    } catch (e) {
      console.error(`[desktop] ${this.appId} cleanup:`, e);
    }
    this.cleanup = null;
    this.frame = null;
  }

  getTitle(): string {
    return this.title;
  }
}

/** An app package's short form: its entry exports mount(el, win, ctx) (apps/manifest.ts). */
export function contentInstance(
  appId: string,
  title: string,
  mount: (container: HTMLElement, win: AppWindow, ctx: AppContext) => void | (() => void),
  ctx: AppContext,
  arg?: string,
): AppInstance {
  return new ContentInstance(appId, { mount: (el, win) => mount(el, win, ctx) }, title, ctx, arg);
}

/** The AppDefinition behind apps.register(spec). */
export function appFromSpec(spec: AppSpec): AppDefinition {
  const content: WindowContent = { url: spec.url, html: spec.html, mount: spec.mount };
  return {
    id: spec.id,
    name: spec.name,
    source: 'session',
    icon: iconFrom(spec.icon, spec.name),
    extensions: spec.extensions?.map((e) => (e.startsWith('.') ? e : `.${e}`).toLowerCase()),
    size: spec.size,
    minSize: spec.minSize,
    singleton: spec.singleton,
    hidden: spec.hidden,
    createInstance: (ctx, arg) => new ContentInstance(spec.id, content, spec.title ?? spec.name, ctx, arg),
  };
}

/** The app windows.create() windows belong to. Hidden; launching it shows how to use it. */
export const panelDefinition: AppDefinition = {
  id: 'panel',
  name: 'Panel',
  icon: APP_ICONS.panel,
  hidden: true,
  size: { width: 560, height: 400 },
  minSize: { width: 240, height: 160 },
  createInstance: (ctx, arg) =>
    new ContentInstance(
      'panel',
      { html: `<body style="font:14px system-ui;padding:24px;color:#444">${arg ? escape(arg) : 'Panels are windows made by <code>window.lifo.desktop.windows.create({ title, html })</code>.'}</body>` },
      'Panel',
      ctx,
      arg,
    ),
};

/** windows.create(): a panel window with the caller's content and bounds. */
export function createPanel(ctx: AppContext, opts: CreateWindowOptions): DesktopWindow {
  const content: WindowContent = { url: opts.url, html: opts.html, mount: opts.mount };
  const instance = new ContentInstance('panel', content, opts.title, ctx);
  const bounds = Object.fromEntries((['x', 'y', 'width', 'height'] as const).filter((k) => typeof opts[k] === 'number').map((k) => [k, opts[k]]));
  return ctx.windowManager.createWindow(panelDefinition, instance, bounds);
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
