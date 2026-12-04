// Firefox: a real Firefox (Gecko compiled to WebAssembly, lifo-pkg-agent/firefox) in a desktop
// window, the same engine as the playground's "Browser agent" example. Firefox draws its own tabs
// and address bar, so the window is a plain title bar (the page's title) over it, with a panel
// that shows the boot progress or why it can't run. It reaches the real web through a network
// relay; servers in the box are for the Browser app. One window at most: each Firefox is a whole
// engine (memory, threads) and they'd share one profile, so opening it again with a URL
// navigates the open window. The `browser` command drives it (see main.ts).

import { createFirefoxBrowserCommand, mountFirefox, type FirefoxFrame, type FirefoxStatus } from 'lifo-pkg-agent/firefox';
import type { Command } from '@lifo-sh/core';
import type { AppContext, AppInstance, MenuCategory } from '../../types';
import type { DesktopWindow } from '../../core/Window';
import { APP_ICONS } from '../../icons';
import { h } from '../../core/ui';
import { FIREFOX_URL, MESSAGES, firefoxSupport, relayUrl } from './support';

const POLL_MS = 1000;

export class FirefoxInstance implements AppInstance {
  readonly appId = 'firefox';
  /** The engine, once the checks passed (null while starting, or when Firefox can't run here). */
  frame: FirefoxFrame | null = null;
  /** Why Firefox can't run here, in plain text; null when it can (or the check isn't done). */
  unavailable: string | null = null;
  /** Settles once `frame` or `unavailable` is set. */
  readonly started: Promise<void>;
  private resolveStarted!: () => void;
  private win!: DesktopWindow;
  private body!: HTMLElement;
  private statusEl!: HTMLElement;
  private statusMsg!: HTMLElement;
  private retryBtn!: HTMLElement;
  /** booting, ready or error: on the window element as data-firefox, for tests and agents. */
  state: FirefoxStatus = 'booting';
  private poll = 0;
  private pending: string | null;
  private gone = false;
  /** The page it showed when last asked (for the session). */
  private lastUrl: string | null = null;

  constructor(
    private ctx: AppContext,
    arg?: string,
  ) {
    this.pending = arg?.trim() || null;
    this.started = new Promise((r) => (this.resolveStarted = r));
  }

  mount(container: HTMLElement, win: DesktopWindow): void {
    this.win = win;
    this.statusMsg = h('p', { class: 'lf-firefox-msg' }, 'Starting Firefox…');
    this.retryBtn = h('button', { class: 'lf-btn', hidden: true, onclick: () => void this.restart() }, 'Try Again');
    this.statusEl = h(
      'div',
      { class: 'lf-firefox-status' },
      h('div', { class: 'lf-browser-logo', html: APP_ICONS.firefox }),
      h('h2', {}, 'Firefox'),
      this.statusMsg,
      this.retryBtn,
    );
    this.body = h('div', { class: 'lf-firefox-body' }, this.statusEl);
    container.append(this.body);
    this.status('starting Firefox…', 'booting', false);
    void this.start();
  }

  private async start(): Promise<void> {
    const support = await firefoxSupport();
    if (this.gone) return;
    if (!support.ok) {
      this.unavailable = support.message;
      this.status(support.message, 'error', false);
      this.resolveStarted();
      return;
    }
    this.frame = mountFirefox(this.body, {
      firefoxUrl: FIREFOX_URL,
      wispUrl: relayUrl,
      noRelayMessage: MESSAGES['no-relay'],
      onStatus: (text, state) => !this.gone && this.status(text, state, state === 'error'),
      // The desktop's box: localhost and /etc/hosts names reach its servers before the relay.
      box: this.ctx.box.sandbox,
    });
    // Keep the status panel over the iframe while Gecko boots.
    this.body.append(this.statusEl);
    this.resolveStarted();
    this.afterBoot();
  }

  private afterBoot(): void {
    this.frame?.ready.then(
      () => {
        if (this.gone) return;
        if (this.pending) void this.go(this.pending);
        clearInterval(this.poll);
        this.poll = window.setInterval(() => void this.sync(), POLL_MS);
      },
      () => {},
    );
  }

  private status(text: string, state: FirefoxStatus, canRetry: boolean): void {
    this.state = state;
    this.win.el.dataset.firefox = state;
    this.statusEl.hidden = state === 'ready';
    this.statusEl.classList.toggle('error', state === 'error');
    this.statusMsg.textContent = state === 'booting' ? text.charAt(0).toUpperCase() + text.slice(1) : text;
    this.retryBtn.hidden = !canRetry;
  }

  /** Go to a URL (or search words), once Firefox is up. */
  async go(input: string): Promise<void> {
    if (!this.frame) {
      this.pending = input;
      return;
    }
    try {
      await this.frame.ready;
      this.pending = null;
      await this.frame.call('goto', input);
    } catch (e) {
      console.warn('[firefox]', (e as Error).message);
    }
  }

  private async nav(verb: 'back' | 'forward' | 'reload'): Promise<void> {
    if (!this.frame?.isReady) return;
    await this.frame.call(verb).catch(() => {});
  }

  private async restart(): Promise<void> {
    if (!this.frame) return;
    this.status('restarting Firefox…', 'booting', false);
    await this.frame.restart().catch(() => {});
    this.afterBoot();
  }

  /** Name the window after the page. */
  private async sync(): Promise<void> {
    if (!this.frame?.isReady || this.win.state.minimized || document.hidden) return;
    try {
      const page = await this.frame.info();
      if (this.gone) return;
      if (page.url && page.url !== 'about:blank') this.lastUrl = page.url;
      this.ctx.windowManager.setTitle(this.win.state.id, page.title || (page.url && page.url !== 'about:blank' ? page.url : 'Firefox'));
    } catch {
      /* a navigation in progress; next tick */
    }
  }

  openArg(url: string): void {
    if (url.trim()) void this.go(url.trim());
  }

  /** The session keeps the page it shows (Firefox starts again and goes there). */
  saveState(): unknown {
    const url = this.lastUrl ?? this.pending;
    return url ? { url } : undefined;
  }

  restoreState(state: unknown): void {
    const url = (state as { url?: unknown } | undefined)?.url;
    if (typeof url === 'string' && url.trim()) this.pending = url.trim();
  }

  unmount(): void {
    this.gone = true;
    clearInterval(this.poll);
    this.frame = null;
    this.resolveStarted();
  }

  getTitle(): string {
    return 'Firefox';
  }

  getMenus(): MenuCategory[] {
    return [
      {
        label: 'File',
        items: [{ label: 'Restart Firefox', disabled: !this.frame, action: () => void this.restart() }],
      },
      { label: 'View', items: [{ label: 'Reload Page', action: () => void this.nav('reload') }] },
      {
        label: 'History',
        items: [
          { label: 'Back', action: () => void this.nav('back') },
          { label: 'Forward', action: () => void this.nav('forward') },
        ],
      },
    ];
  }
}

/** The app's entry (its package.json's lifo.app.entry): a window's instance. */
export function createInstance(ctx: AppContext, arg?: string): AppInstance {
  return new FirefoxInstance(ctx, arg);
}

type BrowserFrameLike = NonNullable<ReturnType<Parameters<typeof createFirefoxBrowserCommand>[0]>>;

/** A frame that only answers `browser help` (before any Firefox window exists). */
const HELP_ONLY: BrowserFrameLike = {
  ready: Promise.resolve(),
  isReady: true,
  error: null,
  call: () => Promise.reject(new Error('Firefox is not open')),
  info: () => Promise.reject(new Error('Firefox is not open')),
  waitForLoad: () => Promise.reject(new Error('Firefox is not open')),
  restart: () => Promise.reject(new Error('Firefox is not open')),
};

/**
 * `browser` (lifo-pkg-agent's verbs: open, text, state, click, type, …) driving the desktop's
 * Firefox window, opening one when there's none. When Firefox can't run here it says why.
 */
function firefoxBrowserCommand(ctx: AppContext) {
  const wm = ctx.windowManager;
  let current: BrowserFrameLike | null = null;
  const inner = createFirefoxBrowserCommand(() => current, {
    describe: "Firefox (Gecko in WebAssembly), in the desktop's Firefox window",
    intro: "\x1b[1mbrowser\x1b[0m drives the desktop's Firefox window (and opens it when it isn't).",
  });
  const firefox = () => wm.getWindowsByApp('firefox')[0]?.appInstance as FirefoxInstance | undefined;
  return async (cmd: Parameters<typeof inner>[0]) => {
    const sub = cmd.args[0] ?? 'help';
    let inst = firefox();
    if (!inst && !['help', '--help', '-h'].includes(sub)) {
      ctx.launch('firefox');
      inst = firefox();
    }
    if (inst) await inst.started;
    current = inst?.frame ?? (inst?.unavailable ? { ...HELP_ONLY, error: inst.unavailable } : inst ? null : HELP_ONLY);
    return inner(cmd);
  };
}

/** Its package's lifo.commands: `browser`, driving this app's window. */
export function commands(ctx: AppContext): Record<string, Command> {
  return { browser: firefoxBrowserCommand(ctx) as Command };
}
