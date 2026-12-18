## 0.11.1

### Patch Changes

- `browser-metro --editor`: the reanimated shim covers every layout animation and builder method (lifo-sh/lifo#193). `LinearTransition` and the other layout transitions were not exported, so `LinearTransition.duration(220)` threw "Cannot read properties of undefined (reading 'duration')", and the builder lacked `easing()` and other chainable methods, so `FadeInDown.delay(80).duration(500).easing(...)` threw ".easing is not a function". Either way the artboard stayed blank. Every preset and transition reanimated exports now resolves to one chainable builder with reanimated's whole builder API, and `Keyframe` is exported.

## 0.11.0

### Minor Changes

- Frameworks in a box: Vite 8, Next.js 16 (webpack, with route handlers) and TanStack Start run in boxes (lifo-sh/lifo#132). The Next.js glue lives in the new `lifo-adapter-next` package rather than in core (#134); package adapters are the general mechanism.
- `bun` and `bunx` as the new `lifo-pkg-bun` package, and `node` runs TypeScript files directly (#133).
- Claude Code runs in a box (#144), from generic fixes: stdin as a real Readable, child stdio to file descriptors, programs that start a shell, and a blocklist for packages a box can't run.
- Nix, Alpine and Debian in a box with the new `lifo-pkg-nix` package (#160, #162): `nix`, `nix-shell`, `apk` and `apt` run real Linux binaries in a WebAssembly Linux guest, in the browser and in Node (native in containers). It loads only when one of those commands first runs.
- `node:wasi`, and napi-rs threads run the package's own worker script (#139), including when an app bundler such as Next.js built core (#145).
- Command fallbacks: a handler for names no command is registered for (#161).
- `node -p` / `--print` (#135).
- `npm` retries registry requests, and `npm install` completes a tree a failed or interrupted install left short (#140).
- Lifo packages installed in a box load their own files and get the running core (#136).
- Desktop: a public API for windows and apps, the `desktop` command, and Firefox (#143); Examples, a Code editor, apps in Activity Monitor (#148); apps as packages with a manifest, installable on the fly (#149); snapshots carry the whole desktop and reopen its windows (#163).
- Firefox in a box: `localhost` and `/etc/hosts` names reach the box's own servers before the relay (#150), it boots while the page is busy (#154) and renders at the screen's resolution (#158).

### Patch Changes

- `http`/`https`: `createServer(options, requestListener)` takes the listener after an options object, as Node does. Next.js 16.5 passes `{ maxHeaderSize }`, and every request failed with "fn.apply is not a function".
- `child_process`: `util.promisify(exec)` and `util.promisify(execFile)` resolve to `{ stdout, stderr }` with `.child`, as in Node, and the registry question (`npm config get registry`) is answered when asked asynchronously too. Next.js 16.5 asks it that way before downloading its WebAssembly compiler, which failed with "Failed to get registry from npm".
- `node`: a box program's unhandled rejection ends that program, never the Node host (#137).
- `stream`: a Transform emits 'finish' before 'end', and `finished()`/`pipeline()` call back without an error on success, so webpack stores its pack cache (#138).
- `zlib`: compression streams flush, and stay valid after a flush (#155).
- `http`: `flushHeaders()` runs writeHead hooks, and client request bodies are bytes (#156).
- ESM transform: import attributes (`with { type: 'json' }`) (#141).
- Large WebAssembly modules load synchronously on a page's main thread (#151).
- `child_process.exec` and `execFile` call back with an error when the command exits non-zero, with the exit code as `code`, as in Node (#165).
- Shell: a `#` inside a word doesn't start a comment (#159); `\$`, `\\` and `` \` `` stay literal inside double quotes (#166).
- Service worker previews: `localhost` ports are the box's own servers (#153), and a box server's redirects stay in the box (#164).
- `importSnapshot()` (and anything else that gunzips) rejects once on a corrupt archive, without also leaving an unhandled promise rejection (#163).

## 0.10.41

### Patch Changes

- `browser-metro --editor`: the nativewind shim exports `colorScheme.get()`, `.set()` and `.toggle()` (lifo-sh/lifo#172). A theme toggle that calls `colorScheme.set()` (every converted Lovable app does, through its `.dark` bridge) flipped only its icon in editor artboards; the screens stayed light. Now every artboard switches, as it does on a phone.

## 0.10.40

### Patch Changes

- `browser-metro --editor`: NativeWind's safe-area classes work in editor previews (lifo-sh/lifo#170). The artboard's Tailwind didn't get NativeWind's preset, so `pt-safe`, `pt-safe-offset-*`, `pb-safe-offset-*`, `inset-safe` and `h-screen-safe` produced no CSS and headers sat under the frame's status bar and notch. They now read `--rn-safe-area-inset-<edge>`, which the host page sets to the frame's insets, falling back to the browser's own safe-area value. Phones and the live web preview are unchanged.

## 0.10.39

### Patch Changes

- browser-metro 1.5.26 (exact pin, was 1.5.23). Brings:
  - a cut-off package-server response is never cached or bundled (RapidNative/reactnative-run#180). A truncated package body used to be bundled and the preview failed with `')' expected`.
  - new modules are sent as `added` in hot-update patches, so a patch never requires a module before it is defined (RapidNative/reactnative-run#176).
  - a deleted file that is still imported gets a stub instead of a dangling module id (RapidNative/reactnative-run#178).

## 0.10.38

### Patch Changes

- `node`: a module no longer sees the host page's AMD `define`. When the page had a module loader on it (Monaco's, for example), packages built to check for `define` first registered themselves there instead of exporting: `tslib` came back empty and `@supabase/supabase-js` failed with `tslib_1.__importDefault is not a function`. `define` is now undefined inside a module, as in Node.

## 0.10.37

### Patch Changes

- browser-metro 1.5.23 (exact pin): `rebuild()` skips a changed source file nothing imports (RapidNative/reactnative-run#174). Saving a node script under `scripts/` compiled it into the app bundle, and its errors broke the preview. New routes still arrive through the route context, and new imports through the dependency walk.

## 0.10.36

### Patch Changes

- Lifo Cloud: the `LifoCloud` client (`lifo cloud push`, pull, exec, shell, usage) and the safe env filter it uses; boxes in an isolated worker or a separate-origin frame (`WorkerSandbox`, `serveSandbox`, `serveBoxFrame`, `pageAuth` for one-hour terminal logins on a site's pages); files that survive in durable storage (`SqliteMountProvider`). Includes everything in 0.10.32 to 0.10.35 from main.

## 0.10.35

### Patch Changes

- Ships the 0.10.34 fix for real: 0.10.34 was published from a stale `dist/` (built before #126), so the preview still reported an interrupted media `play()` as an app error. `prepublishOnly` now builds the package (core and the CLI) after the pnpm check, so a publish always ships the code at that commit.

## 0.10.34

### Patch Changes

- The preview no longer reports a media element's interrupted `play()` as an app error (#126). A `<video>`'s `play()` promise rejects with an `AbortError` ("The play() request was interrupted by a new load request") when it is paused or given a new source before playback starts. That is the browser's normal answer, but expo-video's web player doesn't catch it, so the editor showed "1 Error found" with Fix with AI (ClipKit, Nov 2026). Being the first runtime error, it also hid any real one after it. Other rejections, including other `AbortError`s, are still reported.

## 0.10.33

### Patch Changes

- browser-metro 1.5.22 (exact pin): the artboard's data-bx-path plugin copies regex literals whole, and quoted strings end at the line (RapidNative/reactnative-run#172). A quote inside a regex (`.replace(/"/g, "&quot;")`) used to flip every string after it, so `"<h2>"` in a string got an attribute written into it and the whole artboard bundle failed (Knotsy, Nov 2026). A stray apostrophe in JSX text (`Don't`) no longer swallows the tags on later lines either.

## 0.10.32

### Patch Changes

- `mv` and `cp` handle several sources and their flags (#122, #123). Both read only their first two arguments, so `mv a b c dir/` ran as `mv a b`: `b` was overwritten with `a`, the rest were ignored, and it exited 0. Flags were taken as file names. They now follow coreutils:
  - every source is moved or copied
  - several sources need an existing directory as the target
  - a missing source is reported and the others still go
  - a directory can't be moved or copied into itself
  - `cp -r` copies directory trees
  - `mv` never deletes the target before renaming

  A RapidNative agent lost every screen of an app this way.

## 0.10.31

### Patch Changes

- browser-metro 1.5.20 → 1.5.21: the preview's `process` gets a silent `process.emitWarning` when it has none. three 0.187's CommonJS build calls it as it loads, so every app using `three` / `@react-three/*` showed a blank preview ("process.emitWarning is not a function").

## 0.10.30

### Patch Changes

- browser-metro 1.5.17 → 1.5.20 for the editor's artboards and web preview (the phone already runs it through rnrun 0.4.28):
  - 1.5.18: a wrapped package's real code (`<name>__original`) is never fetched from the package server on a rebuild. That fetch failed every rebuild of an app using expo-sensors ("Failed to fetch package 'expo-sensors__original@^58.0.0'"). Also Expo DOM components (`'use dom'`).
  - 1.5.19: modules that export one value under several names.
  - 1.5.20: the console exists before the console polyfill runs.

## 0.10.29

### Patch Changes

- `awk`: associative arrays (`a[k]`, `a[i,j]`, `in`, `for (k in a)`, `delete`, `length(a)`), `split()`, user functions (arrays by reference, recursion), `getline` (next record, `var`, `< file`), `close()` and `do … while`; CONVFMT/OFMT number formatting. `!seen[$0]++` and `{c[$1]++} END{…}` work (lifo-sh/lifo#117).
- Text commands (`grep`, `sed`, `awk`, `sort`, `head`, `tail`, `cut`, `uniq`, `nl`, `rev`, `wc`, `diff`) read files whose extension is missing or unknown (Makefile, Dockerfile, LICENSE, `.mjs`, `.lock`, …). These used to be skipped as "binary file" without being read. The first bytes now decide, as in GNU grep: a NUL byte means binary.

## 0.10.28

### Patch Changes

- `sed`: BRE patterns treat `| + ? ( ) { }` as literal characters and `\| \+ \? \( \) \{ \}` as the special forms, as GNU sed does. `-E`/`-r` switch to ERE. Bracket expressions keep `|` and POSIX classes. `addr,+N` addresses work. A RapidNative agent's `sed -i` rename had corrupted an 831-line file, because `|` was read as alternation and every repair matched nothing (lifo-sh/lifo#115).
- `tr`: POSIX classes (`[:print:]`, `[:space:]`, …), ranges, escapes and octal, `-c/-C/-d/-s/-t` and combined flags, SET2 padding, `[c*n]` and `[=c=]`.
- `awk`: a real expression parser, adding the ternary, comparisons, arithmetic, regex match, concatenation, `printf`, `if/while/for`, `next/exit`, expression and range patterns, `-v`, FS/OFS/ORS, and the string builtins with `sub/gsub/match`. Arrays, `split()`, functions and `getline` fail with a clear "not supported" message instead of printing wrong output.

## 0.10.27

### Patch Changes

- browser-metro 1.5.17 (pinned from 1.5.10). Apps using pdfjs-dist 6 bundle again: its worker wrapper writes `import("${url}")` inside a string, and the bundle failed fetching the package "${url}" (reactnative-run#153). Brings 1.5.11-1.5.16 along (JSON imports, first-scan speed-up, shared host cache), which the RapidNative editor already ran through its own override.

## 0.10.26

### Patch Changes

- `grep -c "" file` counts lines again. grep treated an empty pattern as no pattern and took the file as the pattern, so the command failed with "missing file operand".
- An unquoted word that expands to nothing (`$UNSET`, `$(true)`) is removed from the arguments, as in POSIX sh. Quoted empty words (`""`, `''`, `"$UNSET"`) stay as empty arguments.
- `printf` reuses its format until every argument is consumed: `printf '%s\n' a b c` prints three lines.

## 0.10.25

### Patch Changes

- A node script's `fetch` to `localhost`, `127.0.0.1` or `[::1]` on a port bound inside the VM now reaches that server. It used to go to the browser's `fetch`, so the real machine's localhost answered instead, and in the RapidNative editor a project's `api/` could not reach the tinbase running beside it ("sending a message failed"). Other hosts and unbound ports still go to the browser's `fetch`.
- `http.request` to a loopback port now waits for the server. It called the handler synchronously and read the response at once, so async servers such as Express and tinbase answered with an empty 200.

## 0.10.24

### Patch Changes

- `browser-metro` watches the project before its first build. A cold first build waits on the package server (minutes for a large Expo app), and anything written meanwhile was lost because the watcher only started after it; when that write was `package.json`, the build checked imports against the stale file ("Unable to resolve \"expo-crypto\" from \"src/lib/id.ts\"") until a reload. Writes during the first build now queue and replay right after it.

## 0.10.23

### Patch Changes

- `sandbox.commands.run()` now honours `signal` and `timeout`. They were wired to an internal `AbortController` that was never passed to the shell, so aborting did nothing, a timeout never fired, and — because `run()` is a serial queue — every command queued behind a long-running one (such as `browser-metro`) waited forever. `Shell.execute` accepts a `signal` and threads it to the interpreter, the same path `kill <pid>` uses. In the RapidNative editor this is what lets a saved `EXPO_PUBLIC_*` env change (a user's own Supabase key) restart browser-metro instead of hanging behind the old run.

## 0.10.22

### Patch Changes

- Editor preview: `tailwind.config.js` files that build their theme from top-level helpers (e.g. font sizes scaled from `text-scale.json` via `require('tailwindcss/defaultTheme')`) no longer lose the whole theme. The extractor sliced out only the `module.exports` literal, so the helpers were undefined, the eval threw, and it fell back to `{darkMode:"class"}`, dropping every color, font and radius on the artboard. It now runs the whole file as CommonJS first: relative `.json` comes from the VFS, and `tailwindcss/*` modules are fetched from the package server at the project's tailwindcss version. If that fails it falls back to the old slicer.
- `ProcessRegistry.reset()` keeps every shell process and numbers new processes after them, instead of keeping only PID 1 (which shells no longer have) and reusing the shell's PID.

## 0.10.21

### Patch Changes

- browser-metro 1.5.9 -> 1.5.10. 1.5.10 is cut from 1.5.5 (the version 0.10.18 shipped) plus one fix, because 1.5.8 and 1.5.9 are deprecated; the 1.5.8/1.5.9 changes are not in it. The fix: an import that cannot be resolved yet (an extensionless path or an alias such as `@/src/lib/id`, written before the file exists) got a throwing stub keyed by its raw specifier, and creating the file later never replaced it, so the web preview kept showing `Unable to resolve "@/src/lib/id" ... The file does not exist on the project filesystem.` until a full page reload. The bundler now re-resolves exactly the importers of such stubs when a file is created.

## 0.10.20

### Patch Changes

- browser-metro 1.5.8 -> 1.5.9. Fixes a regression from 1.5.8: the guard that discards empty prefetched chunks also rejected valid subpath re-export stubs (for example `expo-router/js-tabs`, about 100 characters). Those were refetched individually, which re-bundled the base package and created a second copy of its singletons, so expo-router threw "No filename found" in the web preview. Chunks that reference `globalThis.__rnSubpaths` are now used as-is.

## 0.10.19

### Patch Changes

- browser-metro 1.5.5 -> 1.5.8. Three bundler fixes reach the web preview: expo-router's `ExpoRoot` is now resolved defensively, so a package chunk that fails to initialize shows a readable diagnostic instead of React's "Element type is invalid"; a prefetched combined-bundle chunk that came back empty or as a bare IIFE wrapper is discarded and refetched individually, instead of evaluating to `{}` and silently exporting nothing; and `nativewind/jsx-runtime` + `nativewind/jsx-dev-runtime` are requested as explicit subpaths, so projects using `jsxImportSource: "nativewind"` get one css-interop copy in the combined bundle rather than a duplicate runtime from a standalone build.

## 0.10.18

### Patch Changes

- Web preview className patch: a React Native `transform` array (`[{ scale }, { translateX }]`) on an element that also has `className` is now written as a CSS transform list. The patch applies such styles straight onto the DOM node, bypassing react-native-web, so the array stringified to "[object Object]" and the browser dropped it — scale-to-fit content rendered at full size inside a correctly sized, clipping parent in every artboard while the same source was correct on device. The `[x, y, z]` array form of `transformOrigin` is handled too.

## 0.10.17

### Patch Changes

- Bump browser-metro to 1.5.5: the web preview's `react-native` shim now gives react-native-web an `Appearance.setColorScheme` with native semantics ('light'/'dark' pins the scheme, null/'unspecified' follows the OS again, listeners are notified). Apps with a theme setting that call it — required on RN 0.86 for a "system" option — no longer throw "Appearance.setColorScheme is not a function" and blank every artboard.

## 0.10.16

### Patch Changes

- Bump browser-metro to 1.5.2: saving a non-source file (eas.json, package-lock.json) no longer surfaces as a bogus "Build error: /eas.json: Unexpected token" — rebuild only re-transforms files already in the module graph; the web preamble defines `process.env.EXPO_OS = "web"` so packages that branch on it (expo-router, expo-modules-core) take the web path in the preview; NATIVE_DEPS_VERSION 6.

# @lifo-sh/core

## 0.10.15

### Patch Changes

- Bump browser-metro to 1.4.4: web-preview stubs for react-native-purchases (RevenueCat), @sentry/react-native, and react-native-google-mobile-ads (AdMob), so apps using the native SDK skills render in the editor preview instead of failing to resolve native-only packages.

## 0.10.14

### Patch Changes

- browser-metro preview: stop stripping `className` from user components. The classname patch converted `className` → `$$css` style on every element type, deleting the prop before user components that read it (e.g. `({ className }) => <View className={base + ' ' + className} />`) ever saw it — the caller's classes silently vanished, observed as images sized by a caller-passed `h-36` collapsing to 0px. Conversion is now gated to react-native(-web) primitives (collected lazily by identity), matching real nativewind semantics; if the require fails it falls back to converting everywhere.

## 0.10.13

### Patch Changes

- 7239775: Bump browser-metro to 1.4.2: transitive react-dom is now pinned to the project's declared react version, fixing the "Incompatible React versions" preview boot crash in projects whose package.json declares react but not react-dom (react-dom drifted to npm latest via the package server's isolated peer resolution).

## 0.10.12

### Patch Changes

- 8fdc02d: browser-metro: assets written to the VFS after the command started (a chat
  attachment uploaded mid-session, an image the agent downloads) are now
  registered in the bundler VFS as external entries and reported as a change.
  They used to be dropped from the change list, so a `require()` of a new image
  crashed the preview with "Module not found: /assets/<file>" until the sandbox
  was recreated.

## 0.10.11

### Patch Changes

- 2ba6a3a: Update the package description to match Lifo's positioning: "A tiny Linux-like
  OS in TypeScript for browsers, Node and serverless". No code change — but the
  npm description is the first thing most people read, so it should not describe a
  narrower set of runtimes than the library supports.
- b4398bb: NativeWind shim: color-scheme preference moves from localStorage to sessionStorage, so editor tabs no longer share one theme key across projects (cross-tab theme flicker); same-tab iframe sync is preserved.

## 0.10.5

### Patch Changes

- b305914: Bump browser-metro to 1.0.33: `Alert.alert` / `Alert.prompt` now work in the web preview — the react-native shim renders an iOS-style DOM dialog (all button counts, cancel/destructive styles, prompt input) instead of react-native-web's silent no-op. Also carries the router-shim blob-uuid route fix line (1.0.32).

## 0.10.3

### Patch Changes

- 6c89b00: browser-metro className patch: merge forwarded `$$css` token objects instead of dropping them. When a custom component's caller-supplied `className` (already converted to a `$$css` style object) was spread via `{...rest}` onto an inner element that had its own `className`, the patch treated it as a plain user style and deferred it to per-property `el.style["gap-3"] = "gap-3"` writes — invalid CSS properties, silently discarded — so the caller's classes never rendered. Token objects are now merged into one `$$css` object, caller tokens last, matching `cn(base, className)` precedence.
- Depend on browser-metro 1.0.32, which fixes the preview router shim treating a
  blob URL's own uuid as the current route.

  `browser-metro` was pinned exactly at 1.0.31, so consumers that had already moved
  to `^1.0.32` got a _second_, nested copy at
  `node_modules/@lifo-sh/core/node_modules/browser-metro@1.0.31` — and since the
  shim is injected by whichever copy core imports, the fix never reached the running
  preview. The pin stays exact to match this package's existing style; it just moves
  to the fixed version.

  The upstream fix is RapidNative/reactnative-run#41: `parseUrl` no longer reads a
  `blob:` URL's inner pathname (which _is_ the blob uuid), so a router calling
  `history.replaceState(state, '', location.href)` on init — React Navigation does —
  can no longer latch `/<blob-uuid>` as the current route and strand the preview on
  Expo Router's "Unmatched Route".

  Note this is one of two copies of that shim; `@lifo-sh/ui` carries its own, fixed
  separately in the same release.

- 421ba7f: `lifo install <name>` can now install a lifo command that ships inside an
  ordinary npm package, not just a `lifo-pkg-*` one. The runtime always keyed
  command discovery on the `lifo` field in package.json rather than the package
  name, but the install/remove sugar unconditionally rewrote `foo` to
  `lifo-pkg-foo` — so `lifo install orchd` could never find the package actually
  called `orchd`. It now tries the convention first and falls back to the bare
  name; `lifo remove` resolves against whichever is installed.
- Updated dependencies [4c3257c]
  - @lifo-sh/ui@0.10.3

## 0.10.2

### Patch Changes

- browser-metro: treat a numeric `lineHeight` as pixels

  The className patch used React DOM's unitless-property list verbatim, which
  includes `lineHeight` — correct for CSS, where a bare `line-height` is a font-size
  multiplier, but wrong for React Native. `lineHeight: 24` in an app's style means
  **24 pixels**; applied as `line-height: 24` it became a 24× multiplier, so text
  rendered with enormous line spacing in the preview.

  `lineHeight` is removed from that list, so it gets the `px` suffix like every other
  dimensional property, matching RN and react-native-web. String values are still
  passed through untouched, so `lineHeight: '1.5'` keeps working for anyone who wants
  CSS semantics deliberately.

  Also adds the first tests for these shims — the unit-suffix rule is now pinned
  (`lineHeight` → px; `opacity`/`flex`/`fontWeight` untouched; strings preserved),
  plus a check that the injected module still parses, since a syntax error there is
  silent until an app renders.

## 0.10.0

### Minor Changes

- Publish in-VM ports on the host, one portable snapshot format, and two CLI fixes

  **`exposePort()` / `lifo --expose`** — bind a real host port to a server inside the
  box. A box's ports are entries in a map, so nothing outside the process could reach
  them; in the browser that's what the service worker or blob preview is for, but on a
  host with real sockets neither is needed.

  ```bash
  lifo --expose 3000            # in-VM 3000 → http://127.0.0.1:3000
  lifo --expose 3000:5000       # in-VM 3000 → http://127.0.0.1:5000
  lifo --detach --expose 5173   # background sessions too
  ```

  Forwards HTTP through the shared dispatcher and WebSockets at the byte level (the
  client's socket goes to the in-VM server, which does its own handshake — so HMR
  works and nothing between has to parse a frame). Loopback-only by default, since a
  box runs project code. Binding doesn't require the server to exist yet: requests get
  `404` + `x-lifo: no-server` until it's live, which reads better than a refused
  connection while a dev server boots. `node:http` is injected rather than imported,
  as `NativeFsProvider` does with `fs`, so the browser bundle is unaffected.

  This is **not** `tunnel`: the in-shell `tunnel` shares a port PUBLICLY via the
  `tunnel.lifo.sh` relay, while `--expose` binds a local socket with no relay and no
  network. They compose — expose locally, then `lifo tunnel <hostPort>`.

  **One snapshot format everywhere.** There were two: core wrote a `.tar.gz` of files
  while the CLI wrote a zip wrapping a JSON-serialized VFS — because the tar had
  nowhere to keep `cwd`/`env`/`mountPath`. So a snapshot saved by the CLI could not be
  opened in the browser, and vice versa, which is a strange gap for a project whose
  point is running the same VM everywhere.

  Snapshots now carry a `lifo-snapshot.json` manifest beside the files (VFS paths all
  start with `/`, so a relative entry can't collide, and it's never restored as a
  file). `sandbox.exportSnapshot()` embeds `cwd` + `env` automatically;
  `importSnapshot()` applies them and returns the manifest. `readSnapshotMetadata()`
  reads it without a VFS, for decisions that come before you have anywhere to restore
  into. `{ metadata: false }` gives a files-only archive — which is also exactly how
  pre-manifest snapshots behave, so old `.tar.gz` files keep restoring.

  The CLI now emits and reads that archive (built by the daemon, which owns the
  filesystem). **The zip format is gone**; a zip written by lifo ≤ 0.9.0 is rejected
  with a clear message rather than half-working, and `adm-zip` is no longer a
  dependency.

  **Two pre-existing CLI bugs**, found because `--expose` couldn't be demonstrated
  without fixing them:

  - **`lifo --detach` / `lifo new` crashed on startup.** `new Shell(...)` was called
    with 4 arguments but needs 5 — `processRegistry` was missing, so `shell.start()`
    threw `Cannot read properties of undefined (reading 'spawn')`. Confirmed identical
    without any new flag.
  - **`ps` / `top` / `kill` threw** `processRegistry.getAll is not a function`: the CLI
    passed `shell.getJobTable()` where a `ProcessRegistry` was expected.

  Both are the same class of stale wiring the failing `shell.test.ts` /
  `system-extra.test.ts` suites point at (lifo#69). `Sandbox.create` had it right; the
  CLI wasn't updated when the signature changed.

### Patch Changes

- Updated dependencies
  - @lifo-sh/ui@0.10.0

## 0.9.0

### Minor Changes

- `sandbox.connect()` — WebSockets into the VM from the host, plus one shared ws pipe

  Completes the host network API. `sandbox.fetch()` covered HTTP; this covers the other
  half, so a test or a bench can drive an in-VM ws server (Vite/Metro HMR, supabase
  realtime) the way app code does:

  ```js
  await sandbox.waitForPort(5173);
  const ws = await sandbox.connect(5173, "/hot");
  ws.onmessage = (e) => console.log(e.data);
  ws.send("ping");
  await ws.nextMessage(); // convenient in tests
  ```

  The promise resolves only after the server's handshake, so a `send()` straight after
  `await` is safe. Text frames arrive as strings, binary as `Uint8Array`. It is
  WebSocket-_shaped_, not a real `WebSocket` — there is no socket and no URL a browser
  could open, so pretending harder would mislead.

  **One ws pipe instead of two.** `kernel/network/ws-pipe.ts` now owns the socket
  stand-in and the handshake/frame handling that `ServiceWorkerBridge` and
  `WebSocketTunnel` each carried a copy of: forging the upgrade, splitting the 101
  response from frame bytes that arrive in the same write, reassembling fragments, and
  auto-ponging. `ServiceWorkerBridge` 454 → 260 lines, `WebSocketTunnel` 590 → 485.

  The tunnel shares only the **socket**, not the frame loop — it forwards raw bytes and
  lets the relay frame them, so a frame-level API would have meant re-framing bytes it
  had just received unframed.

  Also fixes two bugs found by testing against a real in-VM `ws` server:

  - **`Buffer.writeUIntBE` was missing** from the node-compat shim. `ws` uses it for the
    64-bit length header, so **every in-VM WebSocket message over ~64 KB threw**
    (`target.writeUIntBE is not a function`) while smaller ones worked — affecting HMR
    and realtime payloads generally, not just this API. `writeUIntLE`, `readUIntBE` and
    `readUIntLE` were added with it.
  - **A server greeting sent in the same write as the handshake could never reach an
    event handler.** The caller only gets the socket after `await`, and `resolve()` costs
    extra microtask ticks, so even a deferred emit ran first. Message events are buffered
    until a handler exists and flushed when one is attached.

  New exports: `openWsPipe`, `VirtualUpgradeSocket`, and the `VmWebSocket` /
  `SandboxConnectOptions` types.

### Patch Changes

- Updated dependencies
  - @lifo-sh/ui@0.9.0

## 0.8.2

### Patch Changes

- Fix SW-free preview routing on a deployed origin (it only worked on localhost)

  The SW-free preview decided whether a URL belonged to the embedding page by
  comparing against `location.host` — read inside the preview document. **Inside a
  `blob:` document `location.host` is the empty string** (only `location.origin`
  survives), so every non-loopback embedder was treated as a foreign origin and its
  URLs were never tunnelled.

  That made the previous release's fix work only where the embedder happened to be
  loopback. In production:

  | deployment                      | app requests                         | before                                                                                                   |
  | ------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------- |
  | `https://lifo.sh`               | `https://lifo.sh/_sw/54321/…`        | not tunnelled → network → a registered service worker answered it, so it looked fine but was not SW-free |
  | a host that unregisters `sw.js` | `https://<site>/_sw/<boxId>/54321/…` | not tunnelled → nothing answers → the app's API calls fail outright                                      |

  The embedder's origin is now captured in the PARENT document, where
  `location.host` is real, and passed into the shim. A URL on that origin is
  same-origin: a `/_sw/<port>/` prefix on it is ours to route, and without a prefix
  it is the embedder's own asset and goes to the real network. Loopback is still
  accepted for local dev, and a genuinely foreign origin is still rejected even if
  its path contains `/_sw/`.

  **Signature change to two exports introduced in 0.8.0:**

  ```diff
  - resolveVmTarget(url, previewPort, hostPort, locationHost)
  + resolveVmTarget(url, previewPort, hostOrigin)

  - buildPreviewShim({ port, hostPort: location.port })
  + buildPreviewShim({ port, hostOrigin: location.origin })
  ```

  Comparing by port could never distinguish a deployed embedder (no port) from an
  in-VM one, so the port form was unfixable rather than merely awkward.
  `mountNoSwPreview` and `PreviewBrowser` are unaffected — they pass this
  themselves.

- Updated dependencies
  - @lifo-sh/ui@0.8.2

## 0.8.1

### Patch Changes

- Fix both preview engines against a server that sets security headers, and stop the SW-free preview depending on a service worker

  Two bugs that only surfaced once tinbase 0.10.1 shipped a hardened studio and the
  SW-free preview was driven for real.

  **A server's anti-framing headers blanked the service-worker preview.**
  `tinbase@0.10.1` began serving its studio with `x-frame-options: DENY` and a CSP
  containing `frame-ancestors 'none'`. The service worker forwards real response
  headers, so the browser refused to render the preview — while the SW-free engine
  worked, because re-serving the document as a blob drops those headers. That
  asymmetry is what made it look like the service worker had broken.

  This is not specific to tinbase: `helmet()` sets `X-Frame-Options: DENY` by
  default, so any in-VM Express app using it would blank a preview the same way.
  `stripPreviewBlockingHeaders()` now removes `x-frame-options`,
  `content-security-policy` and `content-security-policy-report-only` **on the
  preview path only** — tunnels, `curl` and `sandbox.fetch` still see exactly what
  the server sent. There is nothing for those headers to protect on a preview: the
  "server" is a JavaScript object in the very tab doing the framing. CSP goes too,
  not just its `frame-ancestors`, because preview transports inject an inline script
  into VM-served documents and a `script-src 'self'` policy blocks it.

  **The SW-free preview was quietly using the service worker.** React Native needs
  absolute URLs, so an app resolves its configured `/_sw/54321` against
  `location.origin` — which inside a `blob:` document is the EMBEDDER's origin. The
  app therefore requests `http://localhost:5173/_sw/54321/rest/v1/todos`. The
  embedder-port exclusion (which keeps the embedding page's own assets and CORS
  proxy on the real network) ran before the `/_sw/<port>/` prefix check, so that URL
  fell through to the network, where a registered service worker answered it. It
  appeared to work while masking a total failure on any browser without a
  dependable worker — the case the SW-free engine exists for.

  An explicit `/_sw/<port>/` prefix is now honoured before the embedder-port
  exclusion, and still after the foreign-origin rejection, so a hostile origin can't
  route itself into the VM by putting `/_sw/` in its path.

- Updated dependencies
  - @lifo-sh/ui@0.8.1

## 0.8.0

### Minor Changes

- 1781e47: Host-side network API (`sandbox.fetch`), one shared in-VM dispatcher, and a multi-port SW-free preview

  **`sandbox.fetch()` / `sandbox.waitForPort()`** — a host program can now make an HTTP request to a
  server running inside the VM with no service worker, no port forwarding and no host networking:

  ```js
  await sandbox.waitForPort(54321);
  const res = await sandbox.fetch("http://localhost:54321/rest/v1/todos", {
    headers: { apikey },
  });
  const todos = await res.json(); // a real WHATWG Response
  ```

  The URL's port selects the in-VM server, so the host must be loopback; pass `{ port }` for a bare
  path. Transport failures are responses, not exceptions — an unbound port resolves as `404` with
  `x-lifo: no-server` and a timeout as `504`, matching the service worker so host and browser see the
  same thing for the same box. This also answers whether `@lifo-sh/core` can reach an in-VM tinbase
  from Node without a service worker: it can.

  **`kernel/network/dispatch.ts`** is now the single implementation of the `handler → await
_donePromise → bodyBytes` contract, and `_donePromise` moved onto the public `VirtualResponse` type.
  Seven places each hand-rolled it: `ServiceWorkerBridge`, `PortBridge`, `curl`, `WebSocketTunnel`,
  `tunnel`, `prune`, and the SW-free preview.

  **Bug fix:** public `PortBridge.handleRequest` never awaited `_donePromise` — it called the handler
  and returned the response object immediately, so **every async server (Vite, Express, tinbase)
  answered with an empty 200**. Only trivial synchronous handlers ever worked. Per-site behaviour is
  preserved: `curl` still exits 7 on timeout, the `tunnel` command keeps its deliberate 25s bound (it
  must answer before the relay's 30s), and `prune` still throws. Synthetic responses are tagged
  `x-lifo: no-server | timeout | handler-error` so callers can tell them from an app's own status.

  **The SW-free preview is multi-port.** The injected iframe shim hardcoded a single port, so an Expo
  app whose `.env` says `EXPO_PUBLIC_SUPABASE_URL=/_sw/54321` had its REST calls sent to Metro on 8081.
  `resolveVmTarget` now resolves `/_sw/<port>/…`, `/_sw/<boxId>/<port>/…` and `http://localhost:<port>/…`
  across `fetch`, XHR **and** WebSocket (supabase realtime), with **no app-code changes**. The
  embedding page's own port is excluded — in local dev the embedder is on loopback too, and routing its
  origin into the port registry hits nothing.

  **tinbase's Studio now mounts SW-free** at `/_/`. The mount also fetches the requested entry path
  instead of always `/` (tinbase answers `/` with a JSON health check, so mounting the studio used to
  blob the health JSON), and both preview engines now render the same tabs — the SW-free path rendered
  only the first, hiding the Studio entirely. Requires `tinbase@^0.10.1`, which the templates now pin.

  **The iframe patches are modular** (`@lifo-sh/ui/preview-shims`, `@lifo-sh/ui/vm-routing`) so other
  embedders can compose them:

  ```js
  buildPreviewShim({ port: 8081, hostPort: location.port }); // everything
  buildPreviewShim({ port: 3000, include: ["fetch", "xhr"] }); // HTTP only
  ```

  Patches are `fetch | xhr | websocket | images | fonts | css`; the asset ones require `fetch` (they
  re-enter through it). The routing rules live once — `resolveVmTarget` is inlined into the iframe via
  `toString()`, so the sandboxed copy and the tested copy are the same function. New export paths
  (`./preview-nosw`, `./preview-shims`, `./vm-routing`) don't pull in xterm. The playground's forked
  copy of the transport is deleted.

### Patch Changes

- Updated dependencies [1781e47]
  - @lifo-sh/ui@0.8.0

## 0.7.1

### Patch Changes

- node: fix ESM transform crashing on a regex literal inside a `${…}` template expression

  `npx tinbase --engine pgmem` — the backend behind both Supabase examples — died on startup with:

  ```
  TypeError: [/…/node_modules/tinbase/dist/index.js] Cannot read properties of undefined (reading 'slice')
  ```

  The ESM→CJS string masker was at fault, not tinbase (which runs fine on the host on both 0.8.1 and
  0.10.0). `scanBracedExpr` called the three-parameter `isRegexStart(prevChar, prevIdx, src)` with two
  arguments:

  ```js
  const kind = isRegexStart(src, i); // src lands in prevChar, i in prevIdx, src is undefined
  ```

  `prevChar` then held the entire source, so the `/[A-Za-z_$]/` keyword check passed on any file
  containing a letter and fell through to `src.slice(…)` on `undefined`. Every `/` inside a `${…}`
  template expression — division or regex — threw.

  Only the pgmem path happened to contain that shape, which is why just that engine broke:
  `pg-mem/index.js`, `tinbase/dist/db/pgmem-engine.js` and `tinbase/dist/db/schema-diff.js` all build
  SQL with `` `${l.replace(/'/g, "''")}` ``. A sweep of `transformEsmToCjs` over all 175 files in the
  example's `node_modules` fails on exactly those three before the fix and none after.

  `scanBracedExpr` now tracks `prevChar`/`prevIdx` the same way `maskStringLiterals` does — comments
  transparent, a string or regex literal reported as a value — and passes all three arguments.

  **Debugging note for next time:** the error names the _parent_ module being executed, not the module
  whose transform threw. `tinbase/dist/index.js` was never the problem.

- Updated dependencies
  - @lifo-sh/ui@0.7.1

## 0.7.0

### Minor Changes

- d6084b5: grep: implement BRE, the default dialect (and add -F / -G)

  The pattern was passed straight to `new RegExp`, so grep was always ERE. GNU grep defaults to BRE,
  and the two dialects are inverted for the most useful metacharacters:

  | pattern             | BRE (GNU default) | what lifo did                    |
  | ------------------- | ----------------- | -------------------------------- |
  | `\|`                | alternation       | literal text `\|` → **no match** |
  | `\|` (bare `\|`)    | literal pipe      | alternation                      |
  | `\(` `\)`           | group             | literal → no match               |
  | `\+` `\?` `\{n,m\}` | quantifiers       | literal → no match               |

  So `grep "createClient\|supabase-js"` — valid GNU grep, and the natural way to search for two things
  at once — compiled to the literal string `createClient|supabase-js` and matched nothing. It exited 1
  with no output, which is indistinguishable from a genuine absence, so callers acted on the empty
  result. That is the worst failure mode a search tool has.

  - BRE is now the default, translated to JS regex (`breToJs`)
  - `-E` / `--extended-regexp` selects ERE, as before
  - `-F` / `--fixed-strings` is new: every metacharacter literal
  - `-G` / `--basic-regexp` selects BRE explicitly; last mode flag wins, as in GNU
  - `\<` `\>` map to `\b`; bracket expressions are copied verbatim so `[+?]` is not mangled

  **Behaviour change:** a pattern like `grep "a|b"` previously alternated and now matches the literal
  text `a|b`, which is what GNU grep does. Add `-E` to keep the old behaviour. Hence minor, not patch.

  Not covered: BRE's positional rules where a metacharacter is literal because of where it sits (a `^`
  that is not at the start, a `$` that is not at the end). A leading `*` is handled.

### Patch Changes

- browser-metro: fix an infinite reload loop in blob-served previews.

  The HMR client's `/__bmhmr` poll called `location.reload()` when the server's
  bundleVersion advanced. Under the SW transport that refetches fresh HTML, but a
  blob-URL page (the SW-free preview transport) reloads the SAME blob with the
  OLD embedded bundleVersion — whose poll immediately sees `reload: true` again,
  reloading forever and making every mounted preview flicker until manually
  remounted. Blob-served pages now post `hmr-full-reload` to the host (which
  remounts them with fresh HTML) instead of reloading themselves, and stop
  polling until remounted.

- @lifo-sh/ui@0.7.0

## 0.6.8

### Patch Changes

- fec16db: browser-metro: surface build errors instead of breaking the preview.

  - A failed initial build no longer exits without binding the port (which left
    the preview stuck on the "nothing on this port" spinner / host timeouts).
    Like real Metro, the dev server now always binds and stays alive; build
    errors are state, not fatal.
  - Build/rebuild errors are published on `GET /__bmhmr` as `buildError`
    (message + code frame, `null` when the bundle is good) so hosts embedding
    the preview can display them in their own UI — and know when they clear.
  - stderr distinguishes `bundle failed:` (no working bundle exists — every
    screen is down) from `rebuild failed:` (the last good bundle keeps serving;
    only the broken module's screen is affected), so hosts can scope error UI.
  - After a failed initial build, fixing the file triggers a fresh full build
    and reloads clients automatically.

  ui: the no-SW preview no longer executes a failed bundle response (Metro's
  500 JSON error) as JavaScript — it renders the error message in the iframe
  instead.

- Updated dependencies [fec16db]
  - @lifo-sh/ui@0.6.8

## 0.6.7

### Patch Changes

- Republish so the packages install from npm.

  Both were last published with `npm publish`, which does not rewrite the `workspace:*` protocol the
  way pnpm does. The tarballs therefore carried it literally:

  - `lifo-sh` shipped `"@lifo-sh/core": "workspace:*"` as a dependency
  - `@lifo-sh/core` shipped `"@lifo-sh/ui": "workspace:*"` as a peer dependency

  Either one fails a default `npm install` with `EUNSUPPORTEDPROTOCOL: Unsupported URL Type
"workspace:"`. The peer was the less obvious of the two — it is still a hard failure, and it only
  went unnoticed because the consumers that had it installed set `legacy-peer-deps=true`.

  No source change; this release exists only to ship manifests pnpm has resolved to real versions.
  A `prepublishOnly` guard now refuses to publish through npm so it cannot recur.

## 0.6.6

### Patch Changes

- 9e183ab: grep: support long options, and stop treating them as filenames

  `--include`, `--exclude` and `--exclude-dir` are now implemented, along with long
  aliases for the existing short flags (`--ignore-case`, `--line-number`,
  `--recursive`, `--invert-match`, `--files-with-matches`, `--count`,
  `--word-regexp`, `--extended-regexp`) and `-R`.

  Previously the parser only recognised single-dash flags, so `grep -rn
--include="*.ts" foo src` treated `--include=*.ts` as a file operand: it printed
  "no such file or directory" to stderr, searched every file anyway, and still
  exited 0. An unrecognised long option now exits 2 with a message rather than
  quietly searching the wrong set.

  Also fixes `--` handling. It ended option parsing before the pattern was read, so
  `grep -- pattern file` failed with "missing pattern" and pushed the pattern into
  the file list.

  `--exclude-dir` prunes during the directory walk rather than filtering afterwards,
  so excluding `node_modules` avoids reading it.

## 0.6.5

### Patch Changes

- Fix webpack build error caused by static `node:module` import in bundled output

## 0.6.4

### Patch Changes

- Bug fixes and improvements
- Updated dependencies
  - @lifo-sh/ui@0.6.4

## 0.6.0

### Minor Changes

- node-compat fixes: prompt-based CLIs like `create-expo-app` return to the shell prompt on their own (raw-mode leftover + in-flight child-process tracking in the `node` runner); output is silenced after `process.exit()` so error stacks match Node; `npm run` no longer prints internal debug lines. Version realigned across the linked `@lifo-sh` suite.

## 0.3.0

### Minor Changes

- **VFS: Large file support** -- Content-addressable blob storage with FNV-1a hashing, chunked storage for files >= 1MB (256KB chunks), and LRU eviction cache with configurable memory budget (64MB default)
- **VFS: MIME type detection** -- Auto-detect MIME types on file write via extension lookup (70+ extensions), file category utilities (text/image/video/audio/binary), binary-safe command audit for 12 text commands
- **VFS: Mount system** -- Mount table with longest-prefix-first matching, `MountProvider` interface for full CRUD, `NativeFsProvider` for Node.js with path sandboxing and read-only mode
- **VFS: Watch API** -- File system event watching with scoped and global listeners, event types for create/modify/delete/rename
- **Persistence overhaul** -- Pluggable `PersistenceBackend` interface with IndexedDB and Memory backends, updated serializer with chunk manifests
- **Snapshot import/export** -- `exportSnapshot()` / `importSnapshot()` via tar.gz for VFS state
- **Node.js fs shim** -- File descriptor APIs (open/close/read/write/fstat), stream APIs (createReadStream/createWriteStream), watch API, realpath, truncate, symlink stubs
- **Git command** -- Built-in `git` powered by isomorphic-git (init, add, commit, status, log, diff, branch, checkout, remote, push, pull, fetch)
- **CLI: Host filesystem mounting** -- `--mount <path>` flag to mount a host directory at `/mnt/host` via NativeFsProvider, temp session fallback when no mount provided
- **New examples** -- Git basics and branching shell scripts

## 0.2.0

### Minor Changes

- Initial public release of Lifo packages -- a Linux-like OS running natively in JavaScript.
