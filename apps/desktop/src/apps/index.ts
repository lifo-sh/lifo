import type { AppRegistry } from '../core/AppRegistry';
import { finderDefinition } from './finder/FinderApp';
import { terminalDefinition } from './terminal/TerminalApp';
import { textEditDefinition } from './textedit/TextEditApp';
import { browserDefinition } from './browser/BrowserApp';
import { activityDefinition } from './activity/ActivityApp';
import { settingsDefinition } from './settings/SettingsApp';
import { aboutDefinition } from './about/AboutApp';
import { panelDefinition } from '../api/webapp';

export const ALL_APPS = [
  finderDefinition,
  terminalDefinition,
  browserDefinition,
  textEditDefinition,
  activityDefinition,
  settingsDefinition,
  aboutDefinition,
  panelDefinition,
];

/** Dock order at startup (the API's dock.pin/unpin change it for the session). */
export const PINNED = ['finder', 'terminal', 'browser', 'textedit', 'activity', 'settings'];

export function registerBuiltinApps(registry: AppRegistry): void {
  for (const app of ALL_APPS) registry.register(app, { builtin: true });
}
