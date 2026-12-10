# @holtkeeper/web-paths

Paths of the web panel's pages, for everything outside `apps/web` that links into the panel: Home's Needs action items, chat cards, merge request comments, analysis reports, MCP tool answers and config warnings. It has no dependencies, so any package can use it.

```ts
import { webPaths, webUrl } from '@holtkeeper/web-paths'

webPaths.runs({ status: 'failed', analyzer: 'widgets' }) // '/ops/runs?status=failed&analyzer=widgets'
webPaths.releases({ repo: 'gitlab:acme/widget-kit' }) // '/releases?repo=gitlab%3Aacme%2Fwidget-kit'
webPaths.repo('gitlab:acme/widget-kit', { tab: 'overview', section: 'branches' }) // '/repos/gitlab/acme/widget-kit?tab=overview&section=branches'
webUrl('https://hk.acme.dev/', webPaths.chat('t-2')) // 'https://hk.acme.dev/chat?thread=t-2'
```

## Guarantees

- Every path starts with `/` and is relative to the panel's origin; `webUrl(publicUrl, path)` makes it absolute, ignoring trailing slashes of `publicUrl`.
- Search parameters that are `undefined` or empty are left out; values are URL-encoded. Repository keys are `forge:path`.
- Single path segments (ids) are encoded whole.
- `repo` puts the `forge:path` key in the path, `/repos/<forge>/<path>`, encoding each segment on its own. `tab` is one of `overview`, `security`, `libraries`, `reviews`, `rules`, `releases`, `settings`; `section` names an area of the tab (`branches` on Overview, `licenses` on Security, `stack` on Libraries, `suggestions` on Rules, `updates` on Settings).

## Paths

| Builder                                                                       | Path                                                                                |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `repos({ setup? })`                                                           | `/repos?setup=missing`                                                              |
| `repo(repo, { tab?, section?, file?, ref? })`                                 | `/repos/<forge>/<path>?tab=&section=&file=&ref=` (hub)                              |
| `reviews({ mr?, scope? })`                                                    | `/reviews?mr=<forge>:<path>!<iid>&scope=mine\|active\|all`                          |
| `reviewStats()`                                                               | `/reviews/stats`                                                                    |
| `security({ view?, repo?, severity?, urgent?, finding? })`                    | `/security?view=allowlist&repo=&severity=&urgent=only&finding=<advisory>:<package>` |
| `secretReports(report?)`                                                      | `/security/secret-reports[?report=<id>]`                                            |
| `libraries()`                                                                 | `/libraries`                                                                        |
| `releases({ repo? })`                                                         | `/releases?repo=` (the repository's timeline in a side sheet)                       |
| `chat(thread?)`                                                               | `/chat?thread=`                                                                     |
| `runs({ repo?, status?, analyzer?, trigger?, schedule?, signature?, view? })` | `/ops/runs`                                                                         |
| `account(section)`                                                            | `/account/<section>` (`profile`, `access`, `agents`, `reviews`, `preferences`)      |
| `settings(section)`                                                           | `/settings/people\|ai\|integrations\|analyzers\|policies\|system\|audit`            |

Builders exist only for pages something outside `apps/web` links to; a module that starts linking to another page adds its builder here. The web app's router must serve each of these paths. A renamed page changes its builder here, and links already posted (merge request comments, reports) stop working: there are no redirects.
