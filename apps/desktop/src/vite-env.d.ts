/// <reference types="vite/client" />

// Monaco's core editor without the language services (src/apps/code/monaco.ts). The package ships
// types for its full entry, which has the same API.
declare module 'monaco-editor/esm/vs/editor/edcore.main.js' {
  export * from 'monaco-editor';
}
