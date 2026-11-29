// The desktop's public API. main.ts builds it and puts it on the page as window.lifo.desktop;
// apps get it as ctx.desktop; the `desktop` command calls it from the shell.
export * from './types';
export { createDesktopAPI, type DesktopDeps, type WindowSystem, type WindowLike } from './DesktopAPI';
export { createDesktopCommand, DESKTOP_HELP, snapshotFileName } from './command';
export { appFromSpec, createPanel, panelDefinition } from './webapp';
