// The examples the Examples app and `desktop examples` run: the playground's project templates
// (apps/playground/src/data/templates/*.ts), reused rather than copied. Vite's import.meta.glob
// finds the template files that exist on this checkout, and an example whose template file is
// missing is left out, so examples light up when their template lands in the playground.
//
// What a template doesn't say (the commands, the port, the file to open) lives here, next to the
// playground example that uses it (apps/playground/src/examples/<id>.tsx).

import { EXAMPLE_LOGOS } from './logos';

/** A template module: its exported functions build the files under a folder. */
export type TemplateModule = Record<string, unknown>;
/** Template file path to a loader, as import.meta.glob returns them. */
export type TemplateModules = Record<string, () => Promise<unknown>>;

export type ExampleCategory = 'Frontend' | 'Backend and data' | 'Full stack' | 'Mobile';
export const CATEGORIES: ExampleCategory[] = ['Frontend', 'Backend and data', 'Full stack', 'Mobile'];

export interface ExampleDef {
  /** Also the folder name under ~/Examples. */
  id: string;
  name: string;
  /** One line for the card. */
  description: string;
  category: ExampleCategory;
  /** The playground template file: apps/playground/src/data/templates/<template>.ts. */
  template: string;
  /** The example's files, absolute paths under `root`, from the template module. */
  files(mod: TemplateModule, root: string): Record<string, string>;
  /** What the Terminal runs in the example's folder. */
  command: string;
  /** Environment for that command. */
  env?: Record<string, string>;
  /** The port its server listens on. No port: it prints its results in the Terminal. */
  port?: number;
  /** The page to open on that port. */
  path?: string;
  /** The file to open in Code, relative to the folder. */
  main: string;
  /** A note for the card, e.g. that the install is large. */
  note?: string;
  /**
   * It runs esbuild (Vite does, and Lifo News builds with it): esbuild-wasm is loaded before its
   * commands are typed. Until Lifo's node counts esbuild's start-up as work, a cold `vite` returns
   * to the prompt before it listens (tasker item-mwcftl2q-jjcgu); lifo.sh's live demos warm it
   * the same way.
   */
  esbuild?: boolean;
  /** Card logo (SVG markup). */
  logo: string;
}

/** Call a template module's exported function by name, or say clearly which one is missing. */
function call(mod: TemplateModule, name: string, ...args: unknown[]): Record<string, string> {
  const fn = mod[name];
  if (typeof fn !== 'function') throw new Error(`the playground template has no ${name}()`);
  return fn(...args) as Record<string, string>;
}

const NPM_DEV = 'npm install && npm run dev';
const NPM_START = 'npm install && npm start';
/** tinbase (what `supabase start` runs in a Lifo box) in the background, then the app. */
const withSupabase = (start: string) => `npm install && (supabase start &) && ${start}`;

export const EXAMPLES: ExampleDef[] = [
  {
    id: 'vite-react',
    name: 'React + Vite',
    description: "A React app on Vite's dev server, with hot reload.",
    category: 'Frontend',
    template: 'vite-react',
    files: (m, root) => call(m, 'viteReactAppFiles', root, false),
    command: NPM_DEV,
    port: 5173,
    main: 'src/App.jsx',
    esbuild: true,
    logo: EXAMPLE_LOGOS.react,
  },
  {
    id: 'vite-react-ts',
    name: 'React + TypeScript',
    description: 'The same Vite app in TypeScript, .tsx files and all.',
    category: 'Frontend',
    template: 'vite-react',
    files: (m, root) => call(m, 'viteReactAppFiles', root, true),
    command: NPM_DEV,
    port: 5173,
    main: 'src/App.tsx',
    esbuild: true,
    logo: EXAMPLE_LOGOS.reactTs,
  },
  {
    id: 'next-app',
    name: 'Next.js',
    description: 'App Router: server components, a route handler and Fast Refresh.',
    category: 'Frontend',
    template: 'next-app',
    files: (m, root) => call(m, 'nextAppFiles', root),
    command: NPM_DEV,
    env: { NEXT_TELEMETRY_DISABLED: '1' },
    port: 3000,
    main: 'app/page.js',
    logo: EXAMPLE_LOGOS.next,
  },
  {
    id: 'tanstack-start',
    name: 'TanStack Start',
    description: 'File routes and a server function, rendered on the server, on Vite.',
    category: 'Frontend',
    template: 'tanstack-start',
    files: (m, root) => call(m, 'tanstackStartFiles', root),
    command: NPM_DEV,
    port: 3000,
    main: 'src/routes/index.tsx',
    esbuild: true,
    logo: EXAMPLE_LOGOS.tanstack,
  },
  {
    id: 'express',
    name: 'Express',
    description: 'A JSON API on Node and a page that talks to it.',
    category: 'Backend and data',
    template: 'express',
    files: (m, root) => call(m, 'expressAppFiles', root),
    command: NPM_START,
    port: 3000,
    main: 'server.js',
    logo: EXAMPLE_LOGOS.express,
  },
  {
    id: 'pglite',
    name: 'Postgres (PGlite)',
    description: 'Real Postgres in WebAssembly: tables, row level security, JSONB.',
    category: 'Backend and data',
    template: 'pglite',
    files: (m, root) => call(m, 'pgliteFiles', root),
    command: 'npm install && node test.mjs',
    main: 'test.mjs',
    logo: EXAMPLE_LOGOS.postgres,
  },
  {
    id: 'tinbase',
    name: 'Supabase todos',
    description: 'A todo app on tinbase, a Supabase-compatible backend, with Studio.',
    category: 'Full stack',
    template: 'tinbase',
    files: (m, root) => call(m, 'tinbaseTodoAppFiles', root),
    command: withSupabase('npm run dev'),
    port: 5173,
    main: 'src/App.tsx',
    esbuild: true,
    logo: EXAMPLE_LOGOS.supabase,
  },
  {
    id: 'lifo-news',
    name: 'Lifo News',
    description: 'A link board with accounts, votes and comment threads, on tinbase.',
    category: 'Full stack',
    template: 'lifo-news.gen',
    files: (m, root) => call(m, 'lifoNewsFiles', root),
    // The dev server (Vite, proxying the API to tinbase), so edits hot-reload. `npm start` is
    // the production server: it bundles src/ once when it starts and never updates the page.
    command: withSupabase('npm run dev'),
    port: 5173,
    main: 'src/App.jsx',
    esbuild: true,
    logo: EXAMPLE_LOGOS.news,
  },
  {
    id: 'expo',
    name: 'Expo',
    description: 'A React Native app on Metro, shown with React Native Web.',
    category: 'Mobile',
    template: 'expo',
    files: (m, root) => call(m, 'expoAppFiles', root),
    command: NPM_START,
    port: 8081,
    main: 'App.js',
    note: 'Large install',
    logo: EXAMPLE_LOGOS.expo,
  },
  {
    id: 'expo-router',
    name: 'Expo Router',
    description: 'File-based routes in a React Native app, with Fast Refresh.',
    category: 'Mobile',
    template: 'expo-router',
    files: (m, root) => call(m, 'expoRouterAppFiles', root),
    command: NPM_START,
    port: 8082,
    main: 'app/index.js',
    note: 'Large install',
    logo: EXAMPLE_LOGOS.expoRouter,
  },
  {
    id: 'expo-supabase',
    name: 'Expo + Supabase',
    description: 'An Expo Router app with a Supabase-style backend in the same box.',
    category: 'Mobile',
    template: 'expo-supabase',
    files: (m, root) => call(m, 'expoSupabaseAppFiles', root),
    command: withSupabase('npm start'),
    port: 8083,
    main: 'app/index.js',
    note: 'Large install',
    logo: EXAMPLE_LOGOS.expoSupabase,
  },
];

/** The playground's templates on this checkout. Lazy: a template loads when its example opens. */
export const PLAYGROUND_TEMPLATES: TemplateModules = import.meta.glob('../../../playground/src/data/templates/*.ts');

/** "../../../playground/src/data/templates/vite-react.ts" -> "vite-react" */
export const templateName = (key: string) => key.replace(/^.*\//, '').replace(/\.ts$/, '');

/** A set of examples over a set of template modules (the real ones, or a test's). */
export class ExampleRegistry {
  private loaders = new Map<string, () => Promise<unknown>>();

  constructor(
    modules: TemplateModules = PLAYGROUND_TEMPLATES,
    private defs: ExampleDef[] = EXAMPLES,
  ) {
    for (const [key, load] of Object.entries(modules)) this.loaders.set(templateName(key), load);
  }

  /** The examples whose template exists here, in display order. */
  list(): ExampleDef[] {
    return this.defs.filter((d) => this.loaders.has(d.template));
  }

  get(id: string): ExampleDef | undefined {
    const t = id.trim().toLowerCase();
    return this.list().find((d) => d.id === t);
  }

  /** The examples left out because their template file isn't on this checkout. */
  missing(): ExampleDef[] {
    return this.defs.filter((d) => !this.loaders.has(d.template));
  }

  /** The example's files under `root` (absolute paths). */
  async files(def: ExampleDef, root: string): Promise<Record<string, string>> {
    const load = this.loaders.get(def.template);
    if (!load) throw new Error(`the ${def.name} example needs apps/playground/src/data/templates/${def.template}.ts`);
    const files = def.files((await load()) as TemplateModule, root);
    const outside = Object.keys(files).find((p) => !p.startsWith(root + '/'));
    if (outside) throw new Error(`the ${def.name} template wrote ${outside}, outside ${root}`);
    return files;
  }
}
