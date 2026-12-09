# @holtkeeper/assets

Static optimization advice for images a merge request adds or changes. A pure, deterministic function: it reads no files, runs no encoder and needs no configuration. Nothing calls it yet.

## API

`recommendImageOptimizations(images)` takes `ChangedImage { path, bytes, width?, height?, format?, vectorLike? }[]` and returns `ImageRecommendation { path, rule, severity, message, suggestedFormat?, estimatedSaving? }[]`, in input order and then rule order. `format` falls back to the extension, compared case-insensitively.

| Rule            | Severity         | When                                                                                         |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------- |
| `oversized`     | warning or error | Above 500 kB (warning) or 1 MB (error).                                                      |
| `dimensions`    | warning          | A raster image wider or taller than 2560 px. SVGs are never checked.                         |
| `legacy-format` | info             | PNG, APNG, JPEG, GIF, BMP or TIFF from 8 KiB whose WebP estimate saves at least 5% and 1 kB. |
| `could-be-svg`  | info             | A raster image the caller marks `vectorLike` (an icon, logo or diagram), suggested as `svg`. |

`estimatedSaving` comes from fixed WebP size ratios (PNG 0.74, JPEG 0.7, GIF 0.36, BMP and TIFF 0.1); it is a rule of thumb, never measured. `imageLimits` exposes the fixed thresholds.
