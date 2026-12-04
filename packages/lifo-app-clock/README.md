# lifo-app-clock

A clock for [Lifo Desktop](https://lifo.sh/desktop), and the smallest complete example of a
desktop app package: a `package.json` whose `lifo.app` field is the app's manifest, an icon
(`icon.svg`), the entry module (`app.js`, plain ES, no build step) and a terminal command
(`clock.js`, declared in `lifo.commands`).

In a Lifo Desktop Terminal:

```bash
desktop install lifo-app-clock      # from npm, once it's published
desktop install ~/lifo-app-clock    # or from a folder in the box
desktop open clock                  # or click it in the Dock, Spotlight or /Applications
clock                               # the command it adds
desktop uninstall clock
```

The format is described in the Lifo docs, "Build a desktop app" (docs/build/desktop.md).
