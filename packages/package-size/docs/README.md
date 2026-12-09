# @holtkeeper/package-size

What one published npm package version weighs, measured from the files of its archive. Nothing is built, installed or run: the library index hands over the unpacked tarball and gets numbers back.

## Public API

- `measurePackage(files: ReadonlyMap<string, Uint8Array>): Promise<PackageSize>` — `files` maps paths relative to the package root (`package.json`, `dist/index.js`, ...) to their bytes. Throws when `package.json` is missing or not JSON.
- `PackageSize`:
  - `main?` — gzip bytes of the JS and CSS the main entrypoint (`.`) loads through static imports; absent when the package declares no main entry.
  - `gzip` — gzip bytes of every JS and CSS file the package ships.
  - `entrypoints` — entrypoints measured, at most 100; `entrypointsFound` says how many were declared when there were more.
  - `unpacked` and `files` — bytes and count of every file in the archive, declarations, docs and source maps included.
  - `dependencies` — runtime dependencies the manifest declares.

## Behavior

- Entrypoints are what a browser bundler resolves for each `exports` subpath (conditions `browser`, `import`, `module`, `default`, `require`, `node`; never `types`). Without `exports`: `module`, a string `browser`, `main`, else `index.js`. A package with none of these falls back to every script no other file imports.
- Gzip runs at level 9 in memory. Declarations, source maps, Markdown, licenses, changelogs and `package.json` count towards `unpacked` only.
- Own code only: dependencies are not resolved or added.
