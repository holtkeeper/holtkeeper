# @holtkeeper/access

Who may do what, on which repositories. Every auth provider produces a `Principal` with grants; every route checks them with `can`. Nothing here knows how people sign in.

## Model

```ts
interface Grant {
  scope: Scope
  actions: (Action | '*')[]
}

interface Scope {
  all?: boolean // everything, including global objects
  repos?: string[] // path patterns, optionally forge-qualified: 'work:acme/**', 'acme/*/web'
}
```

Entries of a scope combine with OR. A `repos` pattern is a `Bun.Glob` over the repository path: `*` stays within one folder, `**` crosses folders and needs at least one segment when it ends the pattern (`acme/**` does not match `acme` itself). A pattern without a forge prefix matches every forge.

Scopes hold path patterns only; there is no other way to group repositories. Repositories that are alike but live in different folders meet through a pattern (`acme/*/game-frontend`), never through a stored list.

Actions: `repos:read`, `audits:read`, `audits:run`, `analyses:read`, `analyses:run`, `catalog:read` (implied by `analyses:read` on the same scope), `releases:read`, `releases:run`, `settings:read`, `settings:write`, `credentials:read`, `credentials:write`, `knowledge:read`, `knowledge:write`, `ai:read`, `ai:admin` (includes `ai:read` for the AI usage views), `users:read`, `users:write`, `audit:read` (the tamper-evident audit log; only checked globally); `*` allows all.

`catalog:read` covers derived, low-sensitivity metadata about a repository: its package and version inventory, public API, stack and tool versions, usage counts and knowledge entries marked `shared`. It never covers findings, audits, jobs, releases, review output or code. The server widens it past a principal's grants under the `access.catalogReach` setting; see `apps/server/docs/README.md`.

## Checks

| Function                         | Answers                                                                                                                                                                                                                                        |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `can(principal, action, target)` | May the principal do `action` on a repository (`{ kind: 'repo', repo }`), on an object owned by a scope such as a credential or setting (`{ kind: 'scope', scope }`), or on the whole system (`{ kind: 'global' }`, needs a grant with `all`)? |
| `scopeCoversRepo(scope, repo)`   | Does the scope include the repository?                                                                                                                                                                                                         |
| `scopeWithin(inner, outer)`      | Is everything `inner` covers also covered by `outer`? Never too generous.                                                                                                                                                                      |
| `scopeSpecificity(scope)`        | How narrowly the scope targets repositories, for picking the entry that applies when several cover one.                                                                                                                                        |
| `grantsWithin(grants, parent)`   | Do `grants` give nothing beyond `parent`?                                                                                                                                                                                                      |

**Containment.** `scopeWithin` compares path patterns segment by segment (`patternWithin`): `acme/*/web` is within `acme/**`, `acme/round/web` within `acme/*/web`, `acme/**` within neither `acme/*/web` nor `acme/round/**`. It agrees with `Bun.Glob` on every pattern built from literal segments, `*` and `**`; a segment with a partial wildcard (`app-*`, `{a,b}`) is only within an equal segment or one that matches it literally, so delegation can be too strict but never too generous. This is what lets an admin of `acme/**` delegate `acme/*/game-frontend`.

**Specificity.** Everything (0) < path globs (2, plus 0.1 per leading literal folder, at most 2.9: `acme/round/**` 2.2 outranks `acme/**` 2.1) < exact paths (3). Entries are OR-ed, so a scope ranks by its broadest entry; an empty scope ranks 0. Settings, merge request policies, knowledge and AI budgets use it.

## Paths

`paths.ts` (also `@holtkeeper/access/paths`, no dependencies, for the web app) holds the path tree. Folders are derived: every prefix of a repository path is one; nothing about them is stored.

| Helper                           | Answers                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| `splitPattern(pattern)`          | `{ forge?, glob }`                                                                     |
| `globMatches(glob, path)`        | whether a forge-less glob matches a path, like `Bun.Glob` but browser-safe             |
| `patternMatches(p, forge, path)` | whether the pattern matches the repository                                             |
| `patternWithin(inner, outer)`    | containment of two patterns, as above                                                  |
| `literalDepth(pattern)`          | how many leading folders the pattern pins (`acme/round/**` → 2)                        |
| `isExactPattern(pattern)`        | whether it names one path                                                              |
| `pathAncestors(path)`            | the folders holding a path, deepest first: `a/b/c` → `['a/b', 'a']`                    |
| `parentFolder(path)`             | the folder directly holding a path                                                     |
| `commonFolder(paths)`            | the deepest folder holding every path                                                  |
| `folderPattern(folder, forge?)`  | `work:acme/round/**`                                                                   |
| `sharedShape(paths)`             | one pattern for paths differing in exactly one segment: `['a/x/c', 'a/y/c']` → `a/*/c` |

### Path patterns

A pattern is a `Bun.Glob` over the repository path, optionally forge-qualified: `acme/**`, `work:acme/round/*`, `acme/*/game-frontend`. Anything before the first `:` is the forge id (`splitPattern`); a bare pattern matches every forge. The folder tree is derived from the repository listing; the forge id is its root, hidden while only one forge is configured. `pathPatternSchema` validates one pattern.

- Repository traits, fleet `include` / `exclude`, triggers, settings, grants, credentials and budgets all scope by these patterns; a pattern on `acme/round/**` is a folder scope.
- Moving a project on the forge changes its path. Scopes keyed by path follow it only when the forge reports the move; until then an exact-path scope stops covering the moved repository and never covers another one.

## Roles

`roleOf(grants)` reads a set of grants as one coarse `Role` that every surface shows the same way (Account, the Forbidden card): `admin` for `*` on every repository (`scope.all`), `viewer` when every action only reads, `none` without grants and `custom` otherwise. It lives in `@holtkeeper/access/roles` too, so the web app can import it without the schemas.

## Repository roles

People's repository access comes from their forge role (`src/repo-roles.ts`). `ManageRole` is `reporter`, `developer`, `maintainer` or `owner`; `manageLevels` maps it to GitLab's access level (20, 30, 40, 50) and `forgeAccessLevels` names every level (guest 10 to owner 50). `READ_ACTIONS` are `repos:read`, `analyses:read`, `audits:read`, `releases:read`, `knowledge:read` and `settings:read`; `MANAGE_ACTIONS` add `analyses:run`, `audits:run`, `knowledge:write`, `releases:run`, `settings:write` and `ai:read`.

`accessGrants(rows, manageLevel)` turns `{ forge, path, level }` rows into at most two grants with exact `forge:path` patterns: manage actions for rows at or above `manageLevel`, read actions for rows from guest up. Rows below guest are ignored and the result never has a global scope. `repoRoleOf(level, manageLevel)` answers `manage`, `read` or `none` for one level.

## Examples

- An admin of `games/**` with `*` can invite an admin of `games/app/**` or `games/*/web`, but not of `tools/**` or everything.
- Someone with `settings:write` on `acme/round/**` can write settings scoped to `work:acme/round/web`, but not to `acme/**`.
- A credential scoped to `{ repos: ['games/**'] }` is visible to anyone with `credentials:read` on a scope covering `games/**`, or on everything.
- `rootPrincipal(provider)` has `*` on everything; the `none` provider uses it.

`grantSchema` and `scopeSchema` validate grants and scopes from config, API input or storage; an unknown action fails.
