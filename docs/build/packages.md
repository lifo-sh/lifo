# Packages

There are two kinds of packages in a box: npm packages, which programs `require` and
`import`, and Lifo packages, which add commands to the shell.

## npm

`npm` in a box talks to the real npm registry and unpacks packages into the box's
filesystem.

```bash live
mkdir -p ~/demo && cd ~/demo
npm init -y > /dev/null
npm install ms
node -e "console.log(require('ms')('2 days'))"
npm ls
```

Supported: `install` (`i`, `add`), `uninstall` (`remove`, `rm`), `ls`, `run`, `start`, `test`, `init`, `pack`, `info` (`view`) and `search`.
`npm install -g <pkg>` puts the package's `bin` commands on the `PATH`, and `npx <pkg>` runs
one without installing it globally.

Things to know:

- Installs are real downloads. In a browser, ship a [snapshot](files.md#shipping-a-box-with-your-site)
  with `node_modules` already installed when you can.
- Packages that compile native code on install, or ship `.node` binaries, won't work, unless
  Lifo has a WebAssembly stand-in for them (esbuild, SWC, Rollup's parser, Tailwind's oxide).
- `NPM_REGISTRY` in the box's environment points npm at another registry or a proxy.

## Lifo packages

A Lifo package is an npm package that registers shell commands. Install one by name:

```bash
lifo install ffmpeg        # installs lifo-pkg-ffmpeg, adds `ffmpeg`
lifo list
lifo search git
lifo remove ffmpeg
```

`lifo install x` tries `lifo-pkg-x` first, then `x`. Published packages include `git`,
`ffmpeg` (WebAssembly), `nano`, `vi`, `less`, `man`, `cal`, `bc` and `fastfetch`, plus
[`python`](python.md) (CPython via Pyodide, with `pip`). `git`, `vi`, `nano`, `less` and
`python` are already there in `lifo-sh` and in the boxes on lifo.sh. `bun` (Bun's CLI on the
box's npm and node, with `bunx`) is a package too, `lifo-pkg-bun`, included in `lifo-sh`.

In your own boxes, register a package's command directly:

```js
import gitCommand from 'lifo-pkg-git';   // npm install lifo-pkg-git
box.commands.register('git', gitCommand);
```

## Package adapters

Some npm packages pick a native-only path by default. An adapter fits such a package to a box
without changing it on disk: it can rewrite a module's source as `node` loads it, and give a
program environment defaults. Core has none built in; register the ones you want once per page,
worker or process:

```js
import { registerPackageAdapter } from '@lifo-sh/core';
import nextAdapter from 'lifo-adapter-next';   // npm install lifo-adapter-next
registerPackageAdapter(nextAdapter);
```

`lifo-adapter-next` runs Next.js 16 with webpack, because Turbopack is native only (without it,
`next dev` stops with Next's own "Turbopack is not supported on this platform"). It also carries
a project's `turbopack.rules` loaders over to webpack, which is how create-next-app sets up
Tailwind. The playground and `lifo-sh` register it.

## Writing a Lifo package

```bash
npm create lifo-pkg hello
```

A package exports a command, an `async (ctx) => exitCode` function, and names it in
`package.json`:

```json
{
  "name": "lifo-pkg-hello",
  "type": "module",
  "main": "dist/index.js",
  "lifo": { "commands": { "hello": "./dist/index.js" } },
  "keywords": ["lifo-pkg"]
}
```

```js
export default async function hello(ctx) {
  ctx.stdout.write(`hello, ${ctx.args[0] ?? 'world'} from ${ctx.cwd}\n`);
  return 0;
}
```

`ctx` gives the command its `args`, `env`, `cwd`, `stdin`, `stdout`, `stderr`, `signal` and
the box's filesystem (`vfs`).

Once installed, a package's files load from the box, so a build can split into chunks.
`@lifo-sh/core` is the core already running the box. Other packages it imports load from
`LIFO_CDN` (esm.sh), so bundle the ones whose exact version matters. While developing, `lifo link <path>` makes a local package's
commands available without publishing; `lifo unlink <name>` removes the link. Publish to npm
with the `lifo-pkg` keyword and `lifo search` finds it.
