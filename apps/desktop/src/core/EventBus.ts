// The desktop's events. The public API (src/api) hands these to subscribers unchanged, so the
// payloads are part of the API: add fields, don't rename or remove them.

type WindowEvent = { windowId: string; appId: string };

export interface DesktopEvents {
  'window:open': WindowEvent;
  'window:close': WindowEvent;
  'window:focus': WindowEvent;
  'window:minimize': WindowEvent;
  'window:restore': WindowEvent;
  'window:maximize': WindowEvent;
  'window:unmaximize': WindowEvent;
  /** The window's position changed (after a drag, a snap or an API call; not on every frame). */
  'window:move': WindowEvent & { x: number; y: number };
  /** The window's size changed (after a resize, a zoom or an API call; not on every frame). */
  'window:resize': WindowEvent & { width: number; height: number };
  'window:title': WindowEvent & { title: string };
  /** Focus left every window (desktop clicked, last window closed). */
  'desktop:focus': {};
  'app:launch': { appId: string; arg?: string };
  'app:register': { appId: string };
  'app:unregister': { appId: string };
  'notification:show': { id: string; title: string; body: string; appId?: string };
  'notification:click': { id: string };
  'notification:close': { id: string };
  /** An example run started, changed state (starting, ready, stopped) or opened or closed a window. */
  'example:change': { id: string; state: 'starting' | 'ready' | 'stopped'; port: number | null };
  'dock:change': {};
  'menu:update': {};
  'settings:change': {};
  'trash:change': {};
}

export type DesktopEventName = keyof DesktopEvents;

type EventHandler<T = unknown> = (data: T) => void;

export class EventBus {
  private handlers = new Map<string, Set<EventHandler>>();

  on<K extends keyof DesktopEvents>(event: K, handler: EventHandler<DesktopEvents[K]>): () => void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    const set = this.handlers.get(event)!;
    set.add(handler as EventHandler);
    return () => set.delete(handler as EventHandler);
  }

  emit<K extends keyof DesktopEvents>(event: K, data: DesktopEvents[K]): void {
    for (const handler of this.handlers.get(event) ?? []) {
      // One listener throwing (an embedder's, say) must not stop the desktop's own.
      try {
        handler(data);
      } catch (e) {
        console.error(`[desktop] a listener for ${event} threw:`, e);
      }
    }
  }
}
