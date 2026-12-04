// Monaco (the editor inside VS Code, the same package the playground uses), loaded the first time
// Code opens. Only the core editor and the syntax colouring of the languages a box usually holds:
// no language-service workers (TypeScript's alone is several MB), so it stays a simple editor.

import type * as Monaco from 'monaco-editor';

export type MonacoApi = typeof Monaco;

let loading: Promise<MonacoApi> | null = null;

export function loadMonaco(): Promise<MonacoApi> {
  loading ??= (async () => {
    const { default: EditorWorker } = await import('monaco-editor/esm/vs/editor/editor.worker?worker');
    (self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: () => new EditorWorker() };
    const monaco = (await import('monaco-editor/esm/vs/editor/edcore.main.js')) as MonacoApi;
    await Promise.all([
      import('monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/css/css.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/scss/scss.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/html/html.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/python/python.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/shell/shell.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/xml/xml.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/sql/sql.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/ini/ini.contribution.js'),
      import('monaco-editor/esm/vs/basic-languages/dockerfile/dockerfile.contribution.js'),
    ]);
    defineThemes(monaco);
    return monaco;
  })();
  return loading;
}

/** The desktop's window colours behind VS Code's own token colours. */
function defineThemes(monaco: MonacoApi): void {
  monaco.editor.defineTheme('lifo-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#17182a',
      'editor.lineHighlightBackground': '#1f2136',
      'editorLineNumber.foreground': '#4a4c66',
      'editorLineNumber.activeForeground': '#a6a8c0',
      'editorGutter.background': '#17182a',
      'editorWidget.background': '#23253a',
      'scrollbarSlider.background': '#ffffff1f',
    },
  });
  monaco.editor.defineTheme('lifo-light', {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#ffffff',
      'editor.lineHighlightBackground': '#f4f5f8',
      'editorLineNumber.foreground': '#b4b6c2',
      'editorLineNumber.activeForeground': '#4a4c5a',
    },
  });
}

export const monacoTheme = (theme: 'dark' | 'light') => (theme === 'light' ? 'lifo-light' : 'lifo-dark');

const BY_EXT: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript',
  json: 'javascript', jsonc: 'javascript', css: 'css', scss: 'scss', html: 'html', htm: 'html', vue: 'html', svelte: 'html',
  md: 'markdown', markdown: 'markdown', py: 'python', sh: 'shell', bash: 'shell', zsh: 'shell',
  yml: 'yaml', yaml: 'yaml', xml: 'xml', svg: 'xml', sql: 'sql', toml: 'ini', ini: 'ini', env: 'ini',
};

/** Monaco's language id for a file name (plain text when it isn't one of ours). */
export function languageFor(name: string): string {
  const base = name.split('/').pop() ?? name;
  if (base === 'Dockerfile') return 'dockerfile';
  if (/^\.(bashrc|profile|liforc|zshrc)$/.test(base)) return 'shell';
  if (base.startsWith('.env')) return 'ini';
  const ext = base.includes('.') ? base.split('.').pop()!.toLowerCase() : '';
  return BY_EXT[ext] ?? 'plaintext';
}

/** Short names for the status bar. */
export const LANGUAGE_NAMES: Record<string, string> = {
  javascript: 'JavaScript', typescript: 'TypeScript', css: 'CSS', scss: 'SCSS', html: 'HTML', markdown: 'Markdown',
  python: 'Python', shell: 'Shell', yaml: 'YAML', xml: 'XML', sql: 'SQL', ini: 'INI', dockerfile: 'Dockerfile', plaintext: 'Plain Text',
};
