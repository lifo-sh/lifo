import type { AppDefinition, AppContext } from '../types';
import type { DesktopWindow } from './Window';

export class AppRegistry {
  private apps = new Map<string, AppDefinition>();
  /** The apps the desktop ships with; the API won't replace or remove these. */
  private builtin = new Set<string>();

  register(def: AppDefinition, opts: { builtin?: boolean } = {}): void {
    this.apps.set(def.id, def);
    if (opts.builtin) this.builtin.add(def.id);
  }

  unregister(appId: string): boolean {
    if (this.builtin.has(appId)) return false;
    return this.apps.delete(appId);
  }

  isBuiltin(appId: string): boolean {
    return this.builtin.has(appId);
  }

  get(appId: string): AppDefinition | undefined {
    return this.apps.get(appId);
  }

  getAll(): AppDefinition[] {
    return [...this.apps.values()];
  }

  /** Apps that can open this file, best first (TextEdit always last as the fallback). */
  appsForFile(path: string): AppDefinition[] {
    const ext = path.includes('.') ? '.' + path.split('.').pop()!.toLowerCase() : '';
    const list = this.getAll().filter((a) => ext && a.extensions?.includes(ext));
    const textedit = this.apps.get('textedit');
    if (textedit && !list.includes(textedit)) list.push(textedit);
    return list;
  }

  /**
   * Open a new window of `appId`, or, for single-window apps, focus the one that's open (and hand
   * it `arg` through openArg). Returns the window, or null when there's no such app.
   */
  launch(appId: string, ctx: AppContext, arg?: string): DesktopWindow | null {
    const def = this.apps.get(appId);
    if (!def) return null;
    if (def.singleton) {
      const existing = ctx.windowManager.getWindowsByApp(appId)[0];
      if (existing) {
        ctx.windowManager.focusWindow(existing.state.id);
        if (arg !== undefined) {
          existing.state.arg = arg;
          existing.appInstance?.openArg?.(arg);
        }
        return existing;
      }
    }
    ctx.eventBus.emit('app:launch', arg === undefined ? { appId } : { appId, arg });
    const instance = def.createInstance(ctx, arg);
    return ctx.windowManager.createWindow(def, instance, arg === undefined ? undefined : { arg });
  }
}
