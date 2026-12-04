// Notification banners, top right under the menu bar, like macOS: the sending app's icon and name,
// a title and a body. They go away after a few seconds (hovering keeps them), on click (which runs
// the sender's onClick) or with their close button. At most four show at once.

import { h } from './ui';
import { LIFO_MARK } from '../icons';
import type { EventBus } from './EventBus';
import type { NotificationHandle, NotifyOptions } from '../api/types';
import { reducedMotion } from './settings';

const MAX_VISIBLE = 4;
const DEFAULT_TIMEOUT = 5000;

interface Live {
  el: HTMLElement;
  close: () => void;
}

export class Notifications {
  readonly el: HTMLElement;
  private seq = 0;
  private live = new Map<string, Live>();

  constructor(
    root: HTMLElement,
    private bus: EventBus,
    private app: (appId: string) => { name: string; icon: string } | undefined,
  ) {
    this.el = h('div', { class: 'lf-notifs', role: 'region', 'aria-label': 'Notifications', 'aria-live': 'polite' });
    root.append(this.el);
  }

  show(o: NotifyOptions): NotificationHandle {
    const id = `n${++this.seq}`;
    const app = o.appId ? this.app(o.appId) : undefined;
    const title = o.title?.trim() ?? '';
    const body = o.body?.trim() ?? '';
    const close = h('button', { class: 'lf-notif-close', 'aria-label': 'Close notification', title: 'Close' }, '×');
    const card = h(
      'div',
      { class: 'lf-notif', role: 'status', 'data-notification-id': id },
      h('div', { class: `lf-notif-icon${app ? '' : ' lifo'}`, html: app?.icon ?? LIFO_MARK }),
      h(
        'div',
        { class: 'lf-notif-text' },
        h('div', { class: 'lf-notif-head' }, h('span', { class: 'lf-notif-app' }, app?.name ?? 'Lifo'), h('span', { class: 'lf-notif-time' }, 'now')),
        title ? h('div', { class: 'lf-notif-title' }, title) : null,
        body ? h('div', { class: 'lf-notif-body' }, body) : null,
      ),
      close,
    );

    let timer = 0;
    let closed = false;
    const timeout = o.timeout ?? DEFAULT_TIMEOUT;
    const dismiss = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      this.live.delete(id);
      this.bus.emit('notification:close', { id });
      if (reducedMotion()) return card.remove();
      card.classList.add('out');
      setTimeout(() => card.remove(), 220);
    };
    const arm = () => {
      clearTimeout(timer);
      if (timeout > 0) timer = window.setTimeout(dismiss, timeout);
    };

    close.addEventListener('click', (e) => {
      e.stopPropagation();
      dismiss();
    });
    card.addEventListener('click', () => {
      this.bus.emit('notification:click', { id });
      try {
        o.onClick?.();
      } finally {
        dismiss();
      }
    });
    card.addEventListener('pointerenter', () => clearTimeout(timer));
    card.addEventListener('pointerleave', arm);

    this.el.prepend(card);
    this.live.set(id, { el: card, close: dismiss });
    // Oldest first out when too many stack up.
    const ids = [...this.live.keys()];
    for (const old of ids.slice(0, Math.max(0, ids.length - MAX_VISIBLE))) this.live.get(old)?.close();
    arm();
    this.bus.emit('notification:show', { id, title, body, ...(o.appId ? { appId: o.appId } : {}) });
    return { id, close: dismiss };
  }

  closeAll(): void {
    for (const n of [...this.live.values()]) n.close();
  }
}
