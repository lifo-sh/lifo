# lifo-pkg-ffmpeg

## 0.6.4

### Patch Changes

- `ffmpeg` loads again in the browser. ffmpeg.wasm started its worker straight from jsdelivr, which browsers refuse ("Script at ... cannot be accessed from origin"); it now starts a same-origin blob worker that imports it.
- Updated dependencies
  - @lifo-sh/core@0.6.7

## 0.6.3

### Patch Changes

- Updated dependencies [9e183ab]
  - @lifo-sh/core@0.6.6

## 0.6.2

### Patch Changes

- Updated dependencies
  - @lifo-sh/core@0.6.5

## 0.6.1

### Patch Changes

- Updated dependencies
  - @lifo-sh/core@0.6.4

## 0.6.0

### Minor Changes

- Version alignment with `@lifo-sh/core` 0.6.0.
