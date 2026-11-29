import type { AppRegistry } from '../core/AppRegistry';
import { finderDefinition } from './finder/FinderApp';
import { terminalDefinition } from './terminal/TerminalApp';
import { textEditDefinition } from './textedit/TextEditApp';
import { browserDefinition } from './browser/BrowserApp';
import { firefoxDefinition } from './firefox/FirefoxApp';
import { activityDefinition } from './activity/ActivityApp';
import { settingsDefinition } from './settings/SettingsApp';
import { aboutDefinition } from './about/AboutApp';
import { examplesDefinition } from './examples/ExamplesApp';
import { panelDefinition } from '../api/webapp';

export const ALL_APPS = [
  finderDefinition,
  examplesDefinition,
  terminalDefinition,
  browserDefinition,
  firefoxDefinition,
  textEditDefinition,
  activityDefinition,
  settingsDefinition,
  aboutDefinition,
  panelDefinition,
];

/** Dock order at startup (the API's dock.pin/unpin change it for the session). */
export const PINNED = ['finder', 'examples', 'terminal', 'browser', 'firefox', 'textedit', 'activity', 'settings'];

export function registerBuiltinApps(registry: AppRegistry): void {
  for (const app of ALL_APPS) registry.register(app, { builtin: true });
}
