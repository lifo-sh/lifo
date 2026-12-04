// Desktop snapshots: the box's snapshot (a tar.gz of its files, from @lifo-sh/core), which now
// holds the whole desktop, because the desktop keeps its state in the box: the preferences in
// ~/Library/Preferences/lifo.desktop.json, the open windows in ~/Library/Application Support/Lifo
// Desktop/session.json, installed apps in /Applications.
//
// Saving writes both files first, so the snapshot has this very moment. Restoring happens in
// the page, without a reload: the windows close (apps may ask to save first), the snapshot's files
// are written into the box, and the desktop reads its preferences and apps again and reopens the
// snapshot's windows. Restoring adds to the box: files the snapshot has replace those at the same
// paths, and files it doesn't have stay, as with the box's own importSnapshot().
//
// No DOM here (tests run it in Node); main.ts passes the box and the window manager in.

import type { Session, ReopenResult } from './session';
import type { Settings } from './settings';
import type { EventBus } from './EventBus';
import { DesktopError } from '../api/types';

/**
 * Left out of a snapshot unless asked for: folders anything can rebuild (`npm install` brings
 * node_modules back) that would make it many times bigger. The box doesn't keep node_modules
 * across reloads either.
 */
export const SNAPSHOT_EXCLUDE = ['node_modules', '.cache'];

export interface SnapshotSaveOptions {
  /** Keep node_modules and .cache folders too. */
  full?: boolean;
  /** Folder names to leave out, instead of node_modules and .cache. */
  exclude?: string[];
}

export interface SnapshotRestoreOptions {
  /** Close windows without asking their apps (unsaved changes are lost). */
  force?: boolean;
}

export interface SnapshotDeps {
  /** The box's exportSnapshot (Sandbox.exportSnapshot). */
  exportSnapshot(opts: { exclude: string[] }): Promise<Uint8Array>;
  /** The box's importSnapshot; resolves with its manifest (savedAt), or null. */
  importSnapshot(data: Uint8Array): Promise<{ savedAt?: string } | null>;
  settings: Settings;
  session: Session;
  bus: EventBus;
  /** Close every window. Without force, apps may refuse (unsaved changes): false then, and nothing closes. */
  closeAll(force: boolean): Promise<boolean>;
  /** After the files are in: bring the apps in line with the box (system apps, /Applications). */
  afterImport?(): Promise<void>;
}

export interface SnapshotRestoreResult extends ReopenResult {
  /** When the snapshot was saved (from its manifest), if it says. */
  savedAt: string | null;
}

/** gzip's magic number: a snapshot is a .tar.gz. */
export const isGzip = (b: Uint8Array) => b.length > 18 && b[0] === 0x1f && b[1] === 0x8b;

export class DesktopSnapshots {
  private busy = false;

  constructor(private d: SnapshotDeps) {}

  /** The box as a tar.gz, with the desktop's preferences and windows as they are now. */
  async save(opts: SnapshotSaveOptions = {}): Promise<Uint8Array> {
    const exclude = opts.exclude ?? (opts.full ? [] : SNAPSHOT_EXCLUDE);
    if (!Array.isArray(exclude) || !exclude.every((e) => typeof e === 'string' && e && !e.includes('/'))) {
      throw new DesktopError('invalid', 'exclude is a list of folder names, like ["node_modules", ".cache"]');
    }
    this.d.session.save();
    return this.d.exportSnapshot({ exclude });
  }

  /** Bring the desktop back to a snapshot: its files, then its preferences and windows. */
  async restore(data: Uint8Array, opts: SnapshotRestoreOptions = {}): Promise<SnapshotRestoreResult> {
    if (!(data instanceof Uint8Array) || !isGzip(data)) throw new DesktopError('invalid', 'that is not a snapshot (a .tar.gz from snapshot.save() or the Lifo menu)');
    if (this.busy) throw new DesktopError('refused', 'a snapshot is being restored already');
    this.busy = true;
    const { session, settings, bus } = this.d;
    session.save(); // the windows as they are, in case the restore can't go ahead
    session.pause();
    let manifest: { savedAt?: string } | null = null;
    let imported = false;
    try {
      if (!(await this.d.closeAll(!!opts.force))) {
        throw new DesktopError('refused', 'a window stayed open (its app kept it, with unsaved changes); nothing was restored');
      }
      try {
        manifest = await this.d.importSnapshot(data);
        imported = true;
      } catch (e) {
        throw new DesktopError('invalid', `the snapshot could not be read: ${(e as Error)?.message ?? e}`);
      } finally {
        // Whatever the box holds now (the snapshot's files, or the old ones if it couldn't be
        // read), the desktop follows it, so it isn't left with no windows.
        settings.reload();
        await this.d.afterImport?.().catch((e) => console.warn('[desktop] after restoring a snapshot:', e));
        bus.emit('trash:change', {});
        bus.emit('dock:change', {});
        bus.emit('menu:update', {});
      }
    } catch (e) {
      session.resume();
      this.busy = false;
      if (!imported && (e as DesktopError).code === 'invalid') this.reopenCurrent();
      throw e;
    }
    session.resume();
    try {
      const saved = session.reload() ?? { windows: [] };
      const result = session.reopen(saved);
      return { ...result, savedAt: manifest?.savedAt ?? null };
    } finally {
      this.busy = false;
    }
  }

  /** The import failed after the windows closed: reopen the ones the box's session file has. */
  private reopenCurrent(): void {
    const saved = this.d.session.reload();
    if (saved) this.d.session.reopen(saved);
  }
}
