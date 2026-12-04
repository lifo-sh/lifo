// `desktop`: the desktop API from the shell, for people, scripts and agents. Registered in the
// desktop's box (main.ts), so every Terminal tab and box.commands.run() has it. Text for people,
// --json for scripts; exit 0 on success, 1 when the desktop said no (no such window, refused),
// 2 for a usage mistake. Documented in docs/build/desktop.md.

import type { Command, CommandContext } from '@lifo-sh/core';
import { DesktopError, type AppInfo, type DesktopAPI, type DesktopEventName, type ExampleInfo, type ExampleRun, type SnapPosition, type WindowInfo } from './types';
import { parsePixels, parseSize } from './targets';

export const DESKTOP_HELP = `desktop: control Lifo Desktop's windows and apps from the shell.

Usage: desktop <command> [args] [--json]

Apps and windows
  apps [--all]                     apps you can open (--all adds hidden ones)
  open <app|path|url> [arg]        open an app (with an optional path, URL or pane),
                                   a file or folder, or a URL
  windows [--app <id>]             open windows, frontmost first (alias: ls)
  focus <win>                      bring a window to the front
  close <win> [--force]            close a window (--force skips "unsaved changes?")
  minimize <win>                   minimize into the Dock
  maximize <win>                   fill the desktop
  restore <win>                    un-minimize, or un-maximize
  move <win> <x> <y>               move a window (page pixels, top-left corner)
  resize <win> <width> <height>    resize (also: resize <win> 800x600)
  bounds <win> <x> <y> <w> <h>     move and resize at once
  snap <win> <where>               left, right, top, bottom, top-left, top-right,
                                   bottom-left, bottom-right, center or full
  title <win> <text>               set a window's title
  quit <app> [--force]             close all of an app's windows

Examples
  examples                         example projects you can run (React, Next.js,
                                   Express, Expo, ...)
  examples open <id> [--fresh] [--wait]
                                   write it to ~/Examples/<id>, run it in a Terminal
                                   and open the Browser next to it when its server is
                                   up (--fresh rewrites its files, --wait returns once
                                   the Browser is open)

Desktop
  info                             screen size, work area, focused window
  notify [--title <t>] [--timeout <s>] [--app <id>] <text>
                                   show a notification (--timeout 0 keeps it)
  dock                             apps pinned to the Dock
  dock pin <app> [position]        pin an app (position 0 is first)
  dock unpin <app>                 unpin it
  install <npm-package|folder>      install an app package (package.json with lifo.app):
                                   from npm, or a folder in the box; lasts across reloads
  uninstall <app>                  remove an installed app (or one you registered)
  register <id> --url <url> [--name <n>] [--icon <svg-file|emoji>] [--size WxH] [--pin]
  register <id> --html-file <file> ...
                                   add an app for this session; --url can be a box
                                   server (localhost:3000) and may use {arg}
  unregister <id>                  remove an app you registered
  events [--json] [kind...]        print desktop events as they happen until Ctrl+C;
                                   kinds filter by name or prefix (window, app:launch)

Snapshots
  snapshot save [file] [--full]    save the box with the desktop in it (files, settings,
                                   apps, open windows) as a .tar.gz in the box; the file
                                   defaults to lifo-desktop-<time>.tar.gz here. node_modules
                                   and .cache are left out unless --full
  snapshot restore <file> [--force]
                                   bring the desktop back to a snapshot: windows close
                                   (--force skips "unsaved changes?"), its files are
                                   written into the box, its settings and windows return

<win> is a window id from \`desktop windows\` (w3, or just 3), "focused", or an app id
(its frontmost window). --json prints JSON (events: one object per line).

Examples
  desktop open terminal ~/Projects
  desktop open firefox https://example.com
  desktop open notes.md
  desktop snap focused left && desktop snap terminal right
  desktop windows --json
  desktop notify --title Build "finished in 12s"
  desktop examples open vite-react --wait
  desktop install lifo-app-clock && desktop open clock
  desktop snapshot save ~/Downloads/before.tar.gz
`;

const VALUE_FLAGS = new Set(['app', 'title', 'timeout', 'url', 'name', 'icon', 'size', 'html-file']);
const BOOL_FLAGS = new Set(['json', 'all', 'force', 'pin', 'singleton', 'help', 'fresh', 'wait', 'full']);

export class UsageError extends Error {}

export interface ParsedArgs {
  pos: string[];
  flags: Map<string, string | true>;
}

/** Flags anywhere (--json, --title x, --title=x), positionals in order; `--` ends flags. Negative numbers are positionals. */
export function parseArgs(args: string[]): ParsedArgs {
  const pos: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (a === '-h') {
      flags.set('help', true);
      continue;
    }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (VALUE_FLAGS.has(name)) {
        const value = eq > 0 ? a.slice(eq + 1) : args[++i];
        if (value === undefined) throw new UsageError(`--${name} needs a value`);
        flags.set(name, value);
      } else if (BOOL_FLAGS.has(name) && eq < 0) {
        flags.set(name, true);
      } else {
        throw new UsageError(`unknown option --${name}`);
      }
      continue;
    }
    pos.push(a);
  }
  return { pos, flags };
}

const STATE = (w: WindowInfo) => [w.focused && 'focused', w.minimized && 'minimized', w.maximized && 'maximized'].filter(Boolean).join(',') || '-';

function table(rows: string[][], bold: boolean): string {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  return rows
    .map((r, i) => {
      const line = r.map((cell, c) => (c === r.length - 1 ? cell : cell.padEnd(widths[c]))).join('  ').trimEnd();
      return i === 0 && bold ? `\x1b[1m${line}\x1b[0m` : line;
    })
    .join('\n');
}

export function formatWindows(wins: WindowInfo[], bold = false): string {
  if (!wins.length) return 'No windows are open.';
  return table(
    [['ID', 'APP', 'STATE', 'X', 'Y', 'SIZE', 'TITLE'], ...wins.map((w) => [w.id, w.appId, STATE(w), String(w.x), String(w.y), `${w.width}x${w.height}`, w.title])],
    bold,
  );
}

export function formatApps(apps: AppInfo[], bold = false): string {
  return table(
    [['ID', 'NAME', 'WINDOWS', 'DOCK', 'SOURCE', 'OPENS'], ...apps.map((a) => [a.id, a.name, String(a.windows), a.pinned ? 'yes' : '', a.source === 'installed' ? `${a.package}@${a.version}` : a.source, a.extensions.join(' ')])],
    bold,
  );
}

export function formatExamples(list: ExampleInfo[], bold = false): string {
  if (!list.length) return 'No examples here.';
  return table(
    [['ID', 'NAME', 'PORT', 'STATE', 'DESCRIPTION'], ...list.map((e) => [e.id, e.name, e.port === null ? '-' : String(e.port), e.run?.state ?? '-', e.description])],
    bold,
  );
}

/** What `desktop examples open` says about a run. */
export function describeRun(run: ExampleRun, info: ExampleInfo | null, home: string): string {
  const where = run.folder.startsWith(home + '/') ? '~' + run.folder.slice(home.length) : run.folder;
  const wins = [run.terminal && `Terminal ${run.terminal}`, run.browser && `Browser ${run.browser}`, run.code && `Code ${run.code}`].filter(Boolean).join(', ');
  if (run.state === 'ready' && run.url) return `${run.name} is running at ${run.url} (${wins}).`;
  if (run.state === 'stopped') return `${run.name} stopped (its Terminal closed).`;
  const cmd = info ? ` runs "${info.command}"` : '';
  const after = run.state === 'starting' && info?.port !== null && info?.port !== undefined ? `; the Browser opens when port ${info.port} answers` : '';
  return `Opened ${run.name} in ${where}: Terminal ${run.terminal ?? '?'}${cmd}${after}.`;
}

function describeEvent(name: string, data: Record<string, unknown>): string {
  const parts = [name];
  if (data.windowId) parts.push(String(data.windowId));
  if (data.appId) parts.push(String(data.appId));
  for (const [k, v] of Object.entries(data)) {
    if (k === 'windowId' || k === 'appId') continue;
    parts.push(`${k}=${typeof v === 'string' && /\s/.test(v) ? JSON.stringify(v) : String(v)}`);
  }
  return parts.join(' ');
}

/** `desktop`, over the API `getApi` returns (the page's window.lifo.desktop). */
export function createDesktopCommand(getApi: () => DesktopAPI): Command {
  return async (ctx) => {
    const out = (s: string) => ctx.stdout.write(s.endsWith('\n') ? s : s + '\n');
    const err = (s: string) => ctx.stderr.write(`desktop: ${s}\n`);
    let parsed: ParsedArgs;
    try {
      parsed = parseArgs(ctx.args);
    } catch (e) {
      err(`${(e as Error).message} (see: desktop --help)`);
      return 2;
    }
    const { pos, flags } = parsed;
    const [sub, ...rest] = pos;
    if (!sub || sub === 'help' || flags.has('help')) {
      out(DESKTOP_HELP);
      return 0;
    }
    const json = flags.has('json');
    const bold = !!ctx.stdout.isTTY;
    const api = getApi();
    const flag = (name: string) => {
      const v = flags.get(name);
      return typeof v === 'string' ? v : undefined;
    };
    const need = (n: number, usage: string) => {
      if (rest.length < n) throw new UsageError(`usage: desktop ${usage}`);
    };
    const showWindow = (w: WindowInfo) => out(json ? JSON.stringify(w, null, 2) : formatWindows([w], bold));

    try {
      switch (sub) {
        case 'info': {
          const i = api.info();
          if (json) out(JSON.stringify(i, null, 2));
          else {
            const a = i.workArea;
            out(
              [
                `screen     ${i.screen.width}x${i.screen.height}`,
                `work area  ${a.width}x${a.height} at ${a.x},${a.y}${i.compact ? ' (compact: windows fill it)' : ''}`,
                `theme      ${i.theme}`,
                `focused    ${i.focused ?? 'none'}`,
                `windows    ${i.windows}`,
                `apps       ${i.apps}`,
              ].join('\n'),
            );
          }
          return 0;
        }

        case 'apps': {
          const apps = api.apps.list({ all: flags.has('all') });
          out(json ? JSON.stringify(apps, null, 2) : formatApps(apps, bold));
          return 0;
        }

        case 'windows':
        case 'ls':
        case 'list': {
          const wins = api.windows.list({ appId: flag('app') });
          out(json ? JSON.stringify(wins, null, 2) : formatWindows(wins, bold));
          return 0;
        }

        case 'open':
        case 'launch': {
          need(1, 'open <app|path|url> [arg]');
          const [target, ...argWords] = rest;
          const arg = argWords.length ? resolveArg(ctx, argWords.join(' ')) : undefined;
          showWindow(await api.open(resolveTarget(ctx, api, target), arg));
          return 0;
        }

        case 'focus':
          need(1, 'focus <win>');
          showWindow(api.windows.focus(rest[0]));
          return 0;
        case 'minimize':
          need(1, 'minimize <win>');
          showWindow(await api.windows.minimize(rest[0]));
          return 0;
        case 'maximize':
          need(1, 'maximize <win>');
          showWindow(api.windows.maximize(rest[0]));
          return 0;
        case 'restore':
          need(1, 'restore <win>');
          showWindow(api.windows.restore(rest[0]));
          return 0;

        case 'move': {
          need(3, 'move <win> <x> <y>');
          const x = parsePixels(rest[1]);
          const y = parsePixels(rest[2]);
          if (x === null || y === null) throw new UsageError('usage: desktop move <win> <x> <y> (numbers)');
          showWindow(api.windows.move(rest[0], x, y));
          return 0;
        }

        case 'resize': {
          need(2, 'resize <win> <width> <height>');
          const size = rest.length === 2 ? parseSize(rest[1]) : (() => {
            const w = parsePixels(rest[1]);
            const h = parsePixels(rest[2]);
            return w !== null && h !== null ? { width: w, height: h } : null;
          })();
          if (!size) throw new UsageError('usage: desktop resize <win> <width> <height>, or <win> <W>x<H>');
          showWindow(api.windows.resize(rest[0], size.width, size.height));
          return 0;
        }

        case 'bounds': {
          need(5, 'bounds <win> <x> <y> <width> <height>');
          const [x, y, width, height] = rest.slice(1, 5).map(parsePixels);
          if ([x, y, width, height].some((v) => v === null)) throw new UsageError('usage: desktop bounds <win> <x> <y> <width> <height> (numbers)');
          showWindow(api.windows.setBounds(rest[0], { x: x!, y: y!, width: width!, height: height! }));
          return 0;
        }

        case 'snap':
          need(2, 'snap <win> <left|right|top|bottom|top-left|top-right|bottom-left|bottom-right|center|full>');
          showWindow(api.windows.snap(rest[0], rest[1] as SnapPosition));
          return 0;

        case 'title':
          need(2, 'title <win> <text>');
          showWindow(api.windows.setTitle(rest[0], rest.slice(1).join(' ')));
          return 0;

        case 'close': {
          need(1, 'close <win> [--force]');
          const w = api.windows.get(rest[0]);
          const closed = await api.windows.close(rest[0], { force: flags.has('force') });
          if (json) out(JSON.stringify({ id: w?.id ?? rest[0], closed }));
          else if (closed) out(`closed ${w?.id ?? rest[0]}`);
          if (!closed) {
            err(`${w?.id ?? rest[0]} stayed open (${w?.appName ?? 'the app'} kept it; --force closes it anyway)`);
            return 1;
          }
          return 0;
        }

        case 'quit': {
          need(1, 'quit <app> [--force]');
          const done = await api.apps.quit(rest[0], { force: flags.has('force') });
          if (json) out(JSON.stringify({ appId: rest[0], quit: done }));
          if (!done) {
            err(`${rest[0]} kept a window open (--force closes it anyway)`);
            return 1;
          }
          return 0;
        }

        case 'notify': {
          const text = rest.join(' ');
          const timeoutS = flag('timeout');
          const timeout = timeoutS === undefined ? undefined : Number(timeoutS) * 1000;
          if (timeout !== undefined && !(timeout >= 0)) throw new UsageError('--timeout is seconds (0 keeps it until closed)');
          if (!text && !flag('title')) throw new UsageError('usage: desktop notify [--title <t>] [--timeout <s>] <text>');
          const n = api.notify({ title: flag('title'), body: text || undefined, appId: flag('app') ?? 'terminal', timeout });
          out(json ? JSON.stringify({ id: n.id }) : n.id);
          return 0;
        }

        case 'dock': {
          const [action, app, at] = rest;
          if (!action) {
            const pinned = api.dock.pinned();
            out(json ? JSON.stringify(pinned) : pinned.join('\n'));
            return 0;
          }
          if (!app || (action !== 'pin' && action !== 'unpin')) throw new UsageError('usage: desktop dock [pin <app> [position] | unpin <app>]');
          let pinned: string[];
          if (action === 'pin') {
            const index = at === undefined ? undefined : parsePixels(at);
            if (index === null) throw new UsageError('position is a number (0 is first)');
            pinned = api.dock.pin(app, index);
          } else pinned = api.dock.unpin(app);
          out(json ? JSON.stringify(pinned) : pinned.join(' '));
          return 0;
        }

        case 'register': {
          need(1, 'register <id> --url <url> | --html-file <file> [--name <name>] [--icon <svg-file|emoji>] [--size WxH] [--pin]');
          const id = rest[0];
          const url = flag('url');
          const htmlFile = flag('html-file');
          if (!url === !htmlFile) throw new UsageError('register needs --url <url> or --html-file <file> (one of them)');
          const sizeS = flag('size');
          const size = sizeS === undefined ? undefined : parseSize(sizeS);
          if (size === null) throw new UsageError('--size is WxH, e.g. 900x600');
          const html = htmlFile === undefined ? undefined : ctx.vfs.readFileString(absolute(ctx, htmlFile));
          let icon = flag('icon');
          if (icon && /\.svg$/i.test(icon)) {
            const p = absolute(ctx, icon);
            if (ctx.vfs.exists(p)) icon = ctx.vfs.readFileString(p);
          }
          const info = api.apps.register({ id, name: flag('name') ?? id, url, html, icon, size, pin: flags.has('pin'), singleton: flags.has('singleton') });
          out(json ? JSON.stringify(info, null, 2) : `registered ${info.id} (${info.name}); open it with: desktop open ${info.id}`);
          return 0;
        }

        case 'install': {
          need(1, 'install <npm-package|folder>');
          const spec = /^(\.{1,2}(\/|$)|~(\/|$)|\/)/.test(rest[0]) ? absolute(ctx, rest[0]) : rest[0];
          if (!json) ctx.stderr.write(`installing ${spec}...\n`);
          const info = await api.apps.install(spec);
          out(json ? JSON.stringify(info, null, 2) : `installed ${info.name} (${info.id}) ${info.version} from ${info.package}; open it with: desktop open ${info.id}`);
          return 0;
        }

        case 'uninstall':
        case 'remove': {
          need(1, 'uninstall <app>');
          const removed = await api.apps.uninstall(rest[0]);
          if (!removed) {
            err(`${rest[0]} is not installed`);
            return 1;
          }
          out(json ? JSON.stringify({ appId: rest[0], uninstalled: true }) : `uninstalled ${rest[0]}`);
          return 0;
        }

        case 'unregister': {
          need(1, 'unregister <id>');
          const removed = await api.apps.unregister(rest[0]);
          if (!removed) {
            err(`no app "${rest[0]}"`);
            return 1;
          }
          out(json ? JSON.stringify({ appId: rest[0], unregistered: true }) : `unregistered ${rest[0]}`);
          return 0;
        }

        case 'events':
          return await streamEvents(ctx, api, rest, json, out);

        case 'examples':
        case 'example': {
          const [action, id] = rest;
          if (!action || action === 'list' || action === 'ls') {
            const list = api.examples.list();
            out(json ? JSON.stringify(list, null, 2) : formatExamples(list, bold));
            return 0;
          }
          if (action !== 'open' && action !== 'run') throw new UsageError('usage: desktop examples [open <id> [--fresh] [--wait]]');
          if (!id) throw new UsageError('usage: desktop examples open <id> [--fresh] [--wait] (ids: desktop examples)');
          const opening = api.examples.open(id, { fresh: flags.has('fresh'), wait: flags.has('wait') });
          const aborted = new Promise<null>((resolve) => {
            if (ctx.signal.aborted) resolve(null);
            ctx.signal.addEventListener('abort', () => resolve(null), { once: true });
          });
          const run = await Promise.race([opening, aborted]);
          if (!run) return 130;
          out(json ? JSON.stringify(run, null, 2) : describeRun(run, api.examples.get(run.id), ctx.env.HOME || '/home/user'));
          if (flags.has('wait') && run.state === 'stopped') {
            err(`${run.name} stopped before its server answered`);
            return 1;
          }
          return 0;
        }

        case 'snapshot':
        case 'snapshots':
          return await snapshotCommand(ctx, api, rest, flags, json, out);

        default:
          throw new UsageError(`unknown command "${sub}" (see: desktop --help)`);
      }
    } catch (e) {
      if (e instanceof UsageError) {
        err(e.message);
        return 2;
      }
      if (e instanceof DesktopError) {
        err(e.message);
        return e.code === 'invalid' ? 2 : 1;
      }
      err((e as Error)?.message ?? String(e));
      return 1;
    }
  };
}

/** A snapshot's default file name: lifo-desktop-202611301405.tar.gz (local time, to the minute). */
export function snapshotFileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `lifo-desktop-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}.tar.gz`;
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

async function snapshotCommand(ctx: CommandContext, api: DesktopAPI, rest: string[], flags: Map<string, string | true>, json: boolean, out: (s: string) => void): Promise<number> {
  const [action, file] = rest;
  const home = ctx.env.HOME || '/home/user';
  const tilde = (p: string) => (p === home ? '~' : p.startsWith(home + '/') ? '~' + p.slice(home.length) : p);
  if (action === 'save') {
    let path = absolute(ctx, file ?? snapshotFileName());
    if (ctx.vfs.exists(path) && ctx.vfs.stat(path).type === 'directory') path = `${path.replace(/\/$/, '')}/${snapshotFileName()}`;
    const bytes = await api.snapshot.save({ full: flags.has('full') });
    const dir = path.slice(0, path.lastIndexOf('/')) || '/';
    if (!ctx.vfs.exists(dir)) ctx.vfs.mkdir(dir, { recursive: true });
    ctx.vfs.writeFile(path, bytes);
    const windows = api.windows.list().filter((w) => w.appId !== 'panel').length;
    out(json ? JSON.stringify({ path, bytes: bytes.length, windows, full: flags.has('full') }) : `saved ${tilde(path)} (${formatSize(bytes.length)}, ${windows} window${windows === 1 ? '' : 's'}${flags.has('full') ? ', with node_modules and caches' : ''})`);
    return 0;
  }
  if (action === 'restore') {
    if (!file) throw new UsageError('usage: desktop snapshot restore <file> [--force]');
    const path = absolute(ctx, file);
    if (!ctx.vfs.exists(path)) throw new DesktopError('not_found', `no such file: ${path}`);
    const bytes = ctx.vfs.readFile(path);
    // The windows close, likely this Terminal's too: what's printed after may have nowhere to go.
    const r = await api.snapshot.restore(bytes, { force: flags.has('force') });
    try {
      const when = r.savedAt ? ` (saved ${r.savedAt.replace('T', ' ').slice(0, 16)} UTC)` : '';
      const waiting = r.waiting.length ? `; waiting for ${r.waiting.join(', ')}` : '';
      out(json ? JSON.stringify(r, null, 2) : `restored ${tilde(path)}${when}: ${r.windows.length} window${r.windows.length === 1 ? '' : 's'}${waiting}`);
    } catch {
      /* the Terminal it ran in closed */
    }
    return 0;
  }
  throw new UsageError('usage: desktop snapshot save [file] [--full] | desktop snapshot restore <file> [--force]');
}

function absolute(ctx: CommandContext, p: string): string {
  const home = ctx.env.HOME || '/home/user';
  if (p === '~' || p.startsWith('~/')) return home + p.slice(1);
  if (p.startsWith('/')) return p;
  const parts = `${ctx.cwd.replace(/\/$/, '')}/${p}`.split('/');
  const outParts: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') outParts.pop();
    else outParts.push(part);
  }
  return '/' + outParts.join('/');
}

/** What to hand api.open(): paths made absolute (./x, ../x, ~/x, or a name that exists here); app ids and URLs as typed. */
export function resolveTarget(ctx: CommandContext, api: DesktopAPI, target: string): string {
  if (/^(\.{1,2}(\/|$)|~(\/|$))/.test(target)) return absolute(ctx, target);
  if (target.startsWith('/') || api.apps.get(target)) return target;
  const p = absolute(ctx, target);
  return ctx.vfs.exists(p) ? p : target;
}

/** An app's argument: made absolute when it names something that exists here, otherwise as typed. */
export function resolveArg(ctx: CommandContext, arg: string): string {
  if (arg.startsWith('/') || /^[a-z]+:/i.test(arg)) return arg;
  const p = absolute(ctx, arg);
  return ctx.vfs.exists(p) ? p : arg;
}

function streamEvents(ctx: CommandContext, api: DesktopAPI, kinds: string[], json: boolean, out: (s: string) => void): Promise<number> {
  const wanted = (name: string) => !kinds.length || kinds.some((k) => name === k || name.startsWith(k.endsWith(':') ? k : `${k}:`));
  const names = api.events.filter(wanted);
  if (!names.length) {
    ctx.stderr.write(`desktop: no events match ${kinds.join(' ')}; kinds are: ${api.events.join(', ')}\n`);
    return Promise.resolve(2);
  }
  return new Promise((resolve) => {
    const offs = names.map((name: DesktopEventName) =>
      api.on(name, (data) => out(json ? JSON.stringify({ event: name, ...data, time: Date.now() }) : describeEvent(name, data as Record<string, unknown>))),
    );
    if (!json) ctx.stderr.write('watching desktop events (Ctrl+C to stop)\n');
    const stop = () => {
      offs.forEach((off) => off());
      resolve(130);
    };
    if (ctx.signal.aborted) stop();
    else ctx.signal.addEventListener('abort', stop, { once: true });
  });
}
