// Runs an example: writes its files into ~/Examples/<id>, opens a Terminal there running its
// commands (and Code on its main file when the screen has room), and when its server listens,
// opens the Browser on it, tiled next to the Terminal. The Examples app, `desktop examples open`
// and window.lifo.desktop.examples.open() all come here.
//
// It reaches the desktop only through RunnerDeps (main.ts passes the real window manager, box and
// Terminal), so the unit tests run it over fakes.

import { DesktopError, type ExampleInfo, type ExampleRun, type OpenExampleOptions, type Rect } from '../api/types';
import type { ExampleDef, ExampleRegistry } from './registry';

interface RunnerWindow {
  readonly state: { id: string };
}

export interface RunnerDeps {
  registry: ExampleRegistry;
  home: string;
  vfs: {
    exists(path: string): boolean;
    mkdir(path: string, opts: { recursive: boolean }): void;
    writeFile(path: string, text: string): void;
  };
  /** Ports with a server listening in the box. */
  ports(): number[];
  /** Resolves when the server on `port` answers a request (or gives up after a while); never rejects. */
  answers(port: number, path: string): Promise<void>;
  launch(appId: string, arg?: string): RunnerWindow | null;
  /** Type `command` into a Terminal window's shell (after setting `env`); false when it isn't a Terminal. */
  runInTerminal(windowId: string, command: string, env?: Record<string, string>): boolean;
  isOpen(windowId: string): boolean;
  focus(windowId: string): void;
  close(windowId: string): Promise<unknown>;
  place(windowId: string, rect: Rect): void;
  area(): Rect;
  compact(): boolean;
  onWindowClose(handler: (windowId: string) => void): () => void;
  /** Load esbuild-wasm in the box (see ExampleDef.esbuild); resolves when it's ready or gave up. */
  warmEsbuild?(): Promise<void>;
  /** How often to look for the server's port, in ms. */
  pollMs?: number;
}

interface Run extends ExampleRun {
  def: ExampleDef;
  ready: Promise<void>;
  settle: () => void;
}

/** Where the windows go: Code above the Terminal on the left, the Browser on the right. */
export function exampleLayout(a: Rect) {
  const hw = Math.round(a.width / 2);
  const codeH = Math.round(a.height * 0.58);
  return {
    left: { x: a.x, y: a.y, width: hw, height: a.height },
    right: { x: a.x + hw, y: a.y, width: a.width - hw, height: a.height },
    code: { x: a.x, y: a.y, width: hw, height: codeH },
    below: { x: a.x, y: a.y + codeH, width: hw, height: a.height - codeH },
    /** Room for three windows: Code, Terminal and Browser. */
    roomy: a.width >= 1100 && a.height >= 620,
  };
}

const parent = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/';

export class ExampleRunner {
  private runs = new Map<string, Run>();
  private listeners = new Set<(run: ExampleRun) => void>();

  constructor(private d: RunnerDeps) {
    d.onWindowClose((windowId) => {
      for (const run of this.runs.values()) {
        let changed = false;
        if (run.terminal === windowId) {
          run.terminal = null;
          if (run.state !== 'stopped') {
            run.state = 'stopped';
            run.settle();
          }
          changed = true;
        }
        if (run.browser === windowId) (run.browser = null), (changed = true);
        if (run.code === windowId) (run.code = null), (changed = true);
        if (changed) this.emit(run);
      }
    });
  }

  folder(def: ExampleDef): string {
    return `${this.d.home}/Examples/${def.id}`;
  }

  list(): ExampleInfo[] {
    return this.d.registry.list().map((def) => this.info(def));
  }

  get(id: string): ExampleInfo | null {
    const def = this.d.registry.get(id);
    return def ? this.info(def) : null;
  }

  run(id: string): ExampleRun | null {
    const r = this.runs.get(id);
    return r ? snapshot(r) : null;
  }

  /** Called when a run starts, changes state or one of its windows opens or closes. */
  onChange(fn: (run: ExampleRun) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async open(id: string, opts: OpenExampleOptions = {}): Promise<ExampleRun> {
    const def = this.d.registry.get(id);
    if (!def) throw new DesktopError('not_found', `no example "${id}" (see: desktop examples)`);

    const current = this.runs.get(def.id);
    if (current && current.state !== 'stopped') {
      if (!opts.fresh) {
        this.show(current);
        if (opts.wait) await current.ready;
        return snapshot(current);
      }
      // Starting over: stop the run in progress first, so its server lets go of the port.
      for (const w of [current.browser, current.terminal]) if (w) await this.d.close(w);
    }

    const folder = this.folder(def);
    const files = await this.d.registry.files(def, folder);
    for (const [path, text] of Object.entries(files)) {
      if (!opts.fresh && this.d.vfs.exists(path)) continue; // keep your edits
      const dir = parent(path);
      if (!this.d.vfs.exists(dir)) this.d.vfs.mkdir(dir, { recursive: true });
      this.d.vfs.writeFile(path, text);
    }

    let settle!: () => void;
    const ready = new Promise<void>((r) => (settle = r));
    const run: Run = { id: def.id, name: def.name, folder, state: 'starting', terminal: null, browser: null, code: null, port: null, url: null, def, ready, settle };
    this.runs.set(def.id, run);

    const compact = this.d.compact();
    const at = exampleLayout(this.d.area());
    const main = `${folder}/${def.main}`;
    const withCode = !compact && (def.port === undefined || at.roomy);
    // Code first, so the Terminal (where the commands run) has the focus.
    if (withCode) run.code = this.d.launch('code', main)?.state.id ?? null;
    const before = new Set(this.d.ports());
    const term = this.d.launch('terminal', folder);
    if (!term) throw new DesktopError('unavailable', 'the Terminal could not open');
    run.terminal = term.state.id;
    const termId = run.terminal;
    const type = () => run.terminal === termId && this.d.runInTerminal(termId, def.command, def.env);
    if (def.esbuild && this.d.warmEsbuild) void this.d.warmEsbuild().then(type);
    else type();

    if (!compact) {
      if (def.port === undefined) {
        this.d.place(run.terminal, at.left);
        if (run.code) this.d.place(run.code, at.right);
      } else if (run.code) {
        this.d.place(run.code, at.code);
        this.d.place(run.terminal, at.below);
      } else this.d.place(run.terminal, at.left);
    }

    if (def.port === undefined) {
      run.state = 'ready';
      settle();
    } else void this.watch(run, def.port, def.path ?? '/', before);
    this.emit(run);

    if (opts.wait) await ready;
    return snapshot(run);
  }

  /** Bring a run's windows forward; reopen its Browser if that was closed. */
  show(run: Run): void {
    for (const w of [run.code, run.terminal]) if (w && this.d.isOpen(w)) this.d.focus(w);
    if (run.state === 'ready' && run.port !== null && !(run.browser && this.d.isOpen(run.browser))) this.openBrowser(run, run.port);
    else if (run.browser) this.d.focus(run.browser);
  }

  /** Wait for the server: the example's port, or, when something else had it, the first new port (Vite moves to 5174). */
  private async watch(run: Run, port: number, path: string, before: Set<number>): Promise<void> {
    const busy = before.has(port);
    const poll = this.d.pollMs ?? 400;
    let found: number | undefined;
    while (run.state === 'starting' && this.runs.get(run.id) === run) {
      const now = this.d.ports();
      found = busy ? now.find((p) => !before.has(p)) : now.includes(port) ? port : undefined;
      if (found !== undefined) break;
      await new Promise((r) => setTimeout(r, poll));
    }
    if (found === undefined || run.state !== 'starting') return;
    run.port = found;
    run.url = `localhost:${found}${path === '/' ? '' : path}`;
    this.emit(run);
    await this.d.answers(found, path);
    if (run.state !== 'starting') return;
    this.openBrowser(run, found);
    run.state = 'ready';
    run.settle();
    this.emit(run);
  }

  private openBrowser(run: Run, port: number): void {
    const path = run.def.path ?? '/';
    const win = this.d.launch('browser', `localhost:${port}${path === '/' ? '' : path}`);
    run.browser = win?.state.id ?? null;
    if (run.browser && !this.d.compact()) this.d.place(run.browser, exampleLayout(this.d.area()).right);
    this.emit(run);
  }

  private info(def: ExampleDef): ExampleInfo {
    const r = this.runs.get(def.id);
    return {
      id: def.id,
      name: def.name,
      description: def.description,
      category: def.category,
      folder: this.folder(def),
      command: def.command,
      port: def.port ?? null,
      main: def.main,
      note: def.note ?? null,
      run: r ? snapshot(r) : null,
    };
  }

  private emit(run: Run): void {
    const snap = snapshot(run);
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch (e) {
        console.error('[desktop] an examples listener threw:', e);
      }
    }
  }
}

function snapshot(r: Run): ExampleRun {
  return { id: r.id, name: r.name, folder: r.folder, state: r.state, terminal: r.terminal, browser: r.browser, code: r.code, port: r.port, url: r.url };
}
