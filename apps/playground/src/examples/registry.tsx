import { lazy, type ComponentType } from 'react';
import { codeSnippets } from '@/data/code-snippets';

// Each example is code-split: its module (and any heavy deps — Monaco, VFS
// templates) loads only when the example is first activated.
const GitExample = lazy(() => import('@/examples/git'));
const InteractiveExample = lazy(() => import('@/examples/interactive'));
const HeadlessExample = lazy(() => import('@/examples/headless'));
const IsolationExample = lazy(() => import('@/examples/isolation'));
const AgentExample = lazy(() => import('@/examples/agent'));
const HttpExample = lazy(() => import('@/examples/http'));
const ExpressExample = lazy(() => import('@/examples/express'));
const NpmExample = lazy(() => import('@/examples/npm'));
const BunExample = lazy(() => import('@/examples/bun'));
const ExplorerExample = lazy(() => import('@/examples/explorer'));
const FfmpegExample = lazy(() => import('@/examples/ffmpeg'));
const PythonExample = lazy(() => import('@/examples/python'));
const AlpineExample = lazy(() => import('@/examples/alpine'));
const DebianExample = lazy(() => import('@/examples/debian'));
const NixExample = lazy(() => import('@/examples/nix'));
const ViteReactExample = lazy(() => import('@/examples/vite-react'));
const ViteReactTsExample = lazy(() => import('@/examples/vite-react-ts'));
const NextAppExample = lazy(() => import('@/examples/next-app'));
const ClaudeCodeExample = lazy(() => import('@/examples/claude-code'));
const CreateNextAppExample = lazy(() => import('@/examples/create-next-app'));
const StaticAssetsExample = lazy(() => import('@/examples/static-assets'));
const TanStackStartExample = lazy(() => import('@/examples/tanstack-start'));
const CreateTanStackExample = lazy(() => import('@/examples/create-tanstack'));
const CreateViteExample = lazy(() => import('@/examples/create-vite'));
const TinbaseExample = lazy(() => import('@/examples/tinbase'));
const LifoNewsExample = lazy(() => import('@/examples/lifo-news'));
const PgliteExample = lazy(() => import('@/examples/pglite'));
const ExpoExample = lazy(() => import('@/examples/expo'));
const ExpoRouterExample = lazy(() => import('@/examples/expo-router'));
const CreateExpoAppExample = lazy(() => import('@/examples/create-expo-app'));
const BrowserMetroExample = lazy(() => import('@/examples/browser-metro'));
const ExpoSupabaseExample = lazy(() => import('@/examples/expo-supabase'));
const CliExample = lazy(() => import('@/examples/cli'));
const LifoPkgExample = lazy(() => import('@/examples/lifo-pkg'));
const BuildPkgExample = lazy(() => import('@/examples/build-pkg'));
const OrchdExample = lazy(() => import('@/examples/orchd'));

export type ExampleGroup = 'Examples' | 'Real-World Stacks' | 'Installable Packages' | 'Develop';

export interface ExampleConfig {
  id: string;
  label: string;
  group: ExampleGroup;
  /** Optional collapsible sub-section within a group (e.g. Real-World Stacks). */
  subgroup?: string;
  /** Hide the Code column for docs-style examples (cli/lifo-pkg/build-pkg). */
  hideCode?: boolean;
  Component: ComponentType;
}

export const examples: ExampleConfig[] = [
  // ── Examples ──
  { id: 'interactive', label: 'Interactive Shell', group: 'Examples', Component: InteractiveExample },
  { id: 'headless', label: 'Headless / AI Agent', group: 'Examples', Component: HeadlessExample },
  { id: 'agent', label: 'Browser agent (WebLLM + Firefox)', group: 'Examples', Component: AgentExample },
  { id: 'isolation', label: 'Isolation: page vs worker', group: 'Examples', Component: IsolationExample },
  { id: 'http', label: 'HTTP Server', group: 'Examples', Component: HttpExample },
  { id: 'explorer', label: 'File Explorer', group: 'Examples', Component: ExplorerExample },
  { id: 'npm', label: 'npm', group: 'Examples', Component: NpmExample },
  { id: 'bun', label: 'Bun', group: 'Examples', Component: BunExample },
  { id: 'claude-code', label: 'Claude Code', group: 'Examples', Component: ClaudeCodeExample },
  { id: 'cli', label: 'CLI (Node.js)', group: 'Examples', hideCode: true, Component: CliExample },
  // ── Real-World Stacks ──
  { id: 'create-vite', label: 'create-vite (1:1)', group: 'Real-World Stacks', subgroup: 'Frontend', Component: CreateViteExample },
  { id: 'vite-react', label: 'Vite with React', group: 'Real-World Stacks', subgroup: 'Frontend', Component: ViteReactExample },
  { id: 'vite-react-ts', label: 'Vite with React + TS', group: 'Real-World Stacks', subgroup: 'Frontend', Component: ViteReactTsExample },
  { id: 'create-next-app', label: 'create-next-app (1:1)', group: 'Real-World Stacks', subgroup: 'Frontend', Component: CreateNextAppExample },
  { id: 'next-app', label: 'Next.js (App Router)', group: 'Real-World Stacks', subgroup: 'Frontend', Component: NextAppExample },
  { id: 'create-tanstack', label: 'TanStack CLI (1:1)', group: 'Real-World Stacks', subgroup: 'Frontend', Component: CreateTanStackExample },
  { id: 'tanstack-start', label: 'TanStack Start', group: 'Real-World Stacks', subgroup: 'Frontend', Component: TanStackStartExample },
  { id: 'static-assets', label: 'Static assets (absolute URLs)', group: 'Real-World Stacks', subgroup: 'Frontend', Component: StaticAssetsExample },
  { id: 'express', label: 'Node.js + Express', group: 'Real-World Stacks', subgroup: 'Backend & Data', Component: ExpressExample },
  { id: 'pglite', label: 'Postgres (PGlite)', group: 'Real-World Stacks', subgroup: 'Backend & Data', Component: PgliteExample },
  { id: 'tinbase', label: 'Supabase (tinbase)', group: 'Real-World Stacks', subgroup: 'Fullstack Web', Component: TinbaseExample },
  { id: 'news', label: 'Lifo News (link board)', group: 'Real-World Stacks', subgroup: 'Fullstack Web', Component: LifoNewsExample },
  { id: 'expo', label: 'Expo (React Native Web)', group: 'Real-World Stacks', subgroup: 'Mobile (Expo)', Component: ExpoExample },
  { id: 'expo-router', label: 'Expo Router', group: 'Real-World Stacks', subgroup: 'Mobile (Expo)', Component: ExpoRouterExample },
  { id: 'create-expo-app', label: 'create-expo-app (1:1)', group: 'Real-World Stacks', subgroup: 'Mobile (Expo)', Component: CreateExpoAppExample },
  { id: 'browser-metro', label: 'browser-metro (light)', group: 'Real-World Stacks', subgroup: 'Mobile (Expo)', Component: BrowserMetroExample },
  { id: 'expo-supabase', label: 'Expo Router + Supabase', group: 'Real-World Stacks', subgroup: 'Fullstack Mobile', Component: ExpoSupabaseExample },
  // ── Installable Packages ──
  { id: 'git', label: 'Git', group: 'Installable Packages', Component: GitExample },
  { id: 'python', label: 'Python', group: 'Installable Packages', Component: PythonExample },
  { id: 'alpine', label: 'Alpine (apk)', group: 'Installable Packages', subgroup: 'Linux packages', Component: AlpineExample },
  { id: 'debian', label: 'Debian (apt)', group: 'Installable Packages', subgroup: 'Linux packages', Component: DebianExample },
  { id: 'nix', label: 'Nix (nixpkgs)', group: 'Installable Packages', subgroup: 'Linux packages', Component: NixExample },
  { id: 'ffmpeg', label: 'FFmpeg', group: 'Installable Packages', Component: FfmpegExample },
  { id: 'orchd', label: 'ORCHD (orchd.json)', group: 'Installable Packages', Component: OrchdExample },
  // ── Develop ──
  { id: 'lifo-pkg', label: 'Lifo Package Manager', group: 'Develop', hideCode: true, Component: LifoPkgExample },
  { id: 'build-pkg', label: 'Build Lifo Packages', group: 'Develop', hideCode: true, Component: BuildPkgExample },
];

export const exampleGroups: ExampleGroup[] = ['Examples', 'Real-World Stacks', 'Installable Packages', 'Develop'];

/** Ids that moved: old links keep working. */
const RENAMED: Record<string, string> = { linux: 'alpine' };

export function findExample(id: string): ExampleConfig {
  id = RENAMED[id] ?? id;
  return examples.find((e) => e.id === id) ?? examples[0];
}

export function snippetFor(id: string): string | undefined {
  return codeSnippets[id];
}

/** Examples in a group, keyed by subgroup (in first-seen order). The `''` key
 *  holds items with no subgroup (rendered directly, before any subgroups). */
export function sectionsFor(group: ExampleGroup): { subgroup: string; items: ExampleConfig[] }[] {
  const order: string[] = [];
  const byKey = new Map<string, ExampleConfig[]>();
  for (const e of examples) {
    if (e.group !== group) continue;
    const key = e.subgroup ?? '';
    if (!byKey.has(key)) { byKey.set(key, []); order.push(key); }
    byKey.get(key)!.push(e);
  }
  return order.map((subgroup) => ({ subgroup, items: byKey.get(subgroup)! }));
}
