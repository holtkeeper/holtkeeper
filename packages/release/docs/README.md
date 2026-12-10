# @holtkeeper/release

The release assistant: where a repository is in its release flow, what the next version should be, the changelog and a short "what changed" since the previous version, past versions and what runs on each deploy environment. Everything is read from `GitForge`; the package never creates merge requests, tags, releases or deploys.

## Flow

```
candidate ──▶ proposed ──▶ awaiting-version ──▶ version ──▶ deploy
(source ahead)  (candidate MR open) (target has changes  (tag on the  (environments
                                     no version holds)    forge)       report it)
```

`releaseStage(settings, facts)` gives the most advanced pending stage: `awaiting-version`, `proposed`, `candidate`, `released`, `idle` or `external`. The flow mode decides which apply:

- `merge-request` — a merge request brings `flow.source` (default `development`) into `flow.target` (default: the default branch). The version is tagged later on the target.
- `trunk` — work lands on the target directly; versions are tagged on it. No candidate.
- `external` — another tool (changesets, release-please) releases the repository; versions and deploys are shown.

## Settings

The scoped setting `releases` (`releaseSettingsDefinition`, schema `releaseSettingsSchema`, every field defaulted so `{}` is valid). The most specific scope wins, like every setting. `releaseSettings(value)` parses a stored value and never throws: fields that no longer fit the schema (rows written for an older, larger shape) are dropped one by one, then their parents, and unknown fields are ignored.

| Field                                     | What it controls                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `enabled`                                 | Off by default. Only repositories with releases on are listed and read from the forge                        |
| `flow.mode`, `flow.source`, `flow.target` | See [Flow](#flow)                                                                                            |
| `version.scheme`                          | `semver` or `calver` (`calverFormat`, `YYYY.MM.MICRO`, UTC dates; zero-padded months of older tags continue) |
| `version.tagFormat`                       | Tag around the version, default `v{version}`                                                                 |
| `version.prerelease`                      | Release candidates first: `1.3.0-rc.1`, `rc.2`, ... (`prereleaseChannel`)                                    |
| `changelog.excludeTypes`                  | Commit types left out of the changelog, e.g. `ci`                                                            |
| `changelog.ticketUrl`                     | Tracker URL with `{id}` for ticket links                                                                     |
| `deploy.environments`                     | `name`, `job` glob                                                                                           |

Everything else is fixed:

- **Bumps** follow the commit conventions: `bumpFor` of [@holtkeeper/commit-conventions](../../commit-conventions/docs/README.md) per commit (breaking → major, `feat` → minor, anything else → patch), breaking changes bump the minor version while the major version is 0, the first version is `initialVersion` (`0.1.0`).
- **Changelog**: merge commits left out, a commit and its revert in the same range both left out, entries grouped by section with links to tickets, merge requests or the commit.
- **Release notes style** (audience, language, tone) is a Guide rule in the `releases` section, not a setting.

`releases.announce` (`releaseAnnounceDefinition`, schema `releaseAnnounceSchema`, `releaseAnnounceSettings(value)` parses and falls back to the defaults) says where new versions are announced in Slack; see [Announcements](#announcements).

## Reading

- `collectFacts({ forge, repo, settings })` → `ReleaseFacts`: branch heads, version tags (`versionTags`, only tags that follow `tagFormat` and the scheme, newest first; the newest 100 tags, doubling up to 3200 while none of them is a version), commits on the source not on the target (`ahead`) and on the target since the latest version (`unreleased`), each capped at `commitCap` (300), the open and the last merged candidate, latest pipelines. Needs `GitForge.listCommits`; throws `UnsupportedForgeError` without it.
- `boardRow(settings, facts, now, { deploy?, edits? })` → `ReleaseBoardRow` for the board: stage, latest version, counts, candidate, pipelines, since when a version waits, and from the plan of the pending step (`pendingStep(settings, facts)`: `version` while the target has unreleased changes, else `propose` while the source is ahead, with `edits` applied) the next version and bump, `reasons` (the bump's `because`), `tickets` and their count `tasks` and `leftOut` (entries left out). `environments` has one `EnvironmentSummary` per configured environment (`environmentSummaries(settings, deploy)`): the tag and version running there (what the forge reports deployed, else the latest version once its job succeeded), the status of the latest version's job and when it last moved; `deploy` is the full deploy state when given.
- `releaseLinks(kind, facts, deploy?)` → `ReleaseLink[]` on GitLab or GitHub: `current` links to the candidate and merged merge requests, the latest tag, the unreleased and candidate diffs and the pipelines (with status), then `pages` of the project (repository, merge requests, branches, tags, releases, pipelines, environments).
- `detectFlow(input)` / `detectRepositoryFlow(forge, repo)` → `FlowDetection`: a suggested `mode` and settings from what the repository already does (a `.changeset` folder or package tags → `external`; merged merge requests from `development`/`develop`/`dev` → the merge request flow into the branch they are merged into most, which becomes `flow.target` when it is not the default branch (repositories whose default branch is the development branch); else trunk; tag prefix and calendar or semantic versions from the tags), with reasons. It also suggests `deploy.environments` (deploy jobs of the newest tag's pipeline, else the default branch's); release labels, a root changelog and branch protection are read as signals only. `signals` carries the evidence: release labels, the changelog file, the Conventional Commits and tracker shares (with tracker keys), deploy jobs and the target branch. `provenance` maps each suggested setting path (`flow.mode`, `version.scheme`, `deploy.environments`, ...) to its source `{ kind, value, where, at? }`; a setting without an entry is a Holtkeeper default. Missing or failing forge reads (`listCommits`, `listPipelineJobs`) count as empty. Detection reads several forge lists, so the server runs it only on demand (`GET /api/releases/detect`) and never for the board.

## Version timeline

Past versions are read from the forge alone, no checkout:

- `collectRangeFacts({ forge, repo, from?, to, cache? })` → `ReleaseRange { commits, capped }`: commits reachable from `to` but not from `from` (`listCommits({ ref, since })`), at most `commitCap`. When both ends are full commit shas (two version tags) the range can never change, so it is kept in `cache` (`RangeCache`, e.g. `Store.kv`) for good under `rangeKey(repo, from, to)` = `release:range:<forge>:<path>:<from>:<to>` and read from there next time.
- `releaseTasks(commits, links?)` → `ReleaseTask[]`: tracker keys (`ABC-123`, by `ticketKeys` of the commit conventions) found in commit subjects and bodies, so squash commits, merge commits (merge request titles and branch names) and plain commits count, each with up to five distinct titles, its commit count and a tracker link from `changelog.ticketUrl`. Ordered by the newest commit naming them. Without a tracker a task is its key plus those titles.
- `withIssues(tasks, issues)` → the tasks with `issue` (an `Issue` of [@holtkeeper/issues](../../issues/docs/README.md): title, status, category, type, page) for each key `issues` has, the issue's page replacing `url`; keys without one stay as they are. The package never calls a tracker itself.
- `rangeChanges({ forge, repo, settings, from?, to, cache?, links?, current? })` → `RangeChanges { commitCount, capped, entries, changelog, tasks, bump }`: everything one range holds (`collectRangeFacts`, then entries, changelog markdown, tasks and the bump against `current`); `versionDetail` describes a version with it.
- `versionTimeline({ forge, repo, settings, versions, complete?, cache?, links?, offset?, limit? })` → `{ versions: ReleaseVersion[], total, nextOffset? }`: one page of versions, newest first, each with `previous`, `commitCount`, `capped`, `tickets` and the `bump` its changes called for. `timelineVersions(settings, versions)` leaves out release candidates unless `version.prerelease` is on. With `complete: false` (the tags came from a capped list) the oldest version only starts the range of the next one and is not listed; `versionDetail` answers `undefined` for it.
- `versionDetail({ ..., tag })` → `ReleaseVersionDetail` (the version plus `entries`, `changelog` markdown, `tasks` and `compareUrl`), or `undefined` for a tag that is not a version. A release candidate is described against the version before it.

## Planning

`planRelease({ step, facts, settings, edits?, links?, now })` → `ReleasePlan` for `propose` (source commits not on the target) or `version` (target commits since the latest version):

1. **Entries** — `buildEntries(commits, settings.changelog, edits)`: commits grouped as in [Commits](#commits) (same section, type, scope and normalized message → one entry, so repeated messages appear once), trailing `(#12)`/`(!12)` dropped from the text, each with the `bump` its commits call for. `excludeTypes` and WIP commits mark entries `excludedBy: 'rule'`; a commit and its revert in the same range are both `excludedBy: 'revert'`; a person's `edits.excluded`, `edits.included` and `edits.texts` win. Entry ids are stable while the message stays the same, so edits survive new commits.
2. **Version** — `suggestBump(entries, { current })` with `reasons` (`minor ← 2 feat`), then `nextVersion(settings, current, bump, versions, now)`: semantic bumps from `initialVersion`, calendar versions by the UTC date (`MICRO` counts within the month), release candidates (`1.3.0-rc.2`) with `version.prerelease`. `edits.version` replaces the suggestion.
3. **Text** — `renderChangelog(entries, links?)` (markdown with a `###` heading per section) and the notes (`edits.summary`, else `digestSummary` of the entries).

`writeSummary(agent, entries, { version?, previous?, language? })` has the agent write the notes in one cheap call (task kind `release-notes`, model tier `fast`, no repository access). Prose is in `language` (English by default; the server passes the repository's AI language); code, identifiers, versions, package names and file paths stay unchanged (`proseLanguageRule`). Section headings come back in the same language (`headingsSchema`, `headingOf` falls back to the English ones); `writeRangeSummary` does the same. Audience and style come from the team: the server's agent adds the repository's Guide (sections `releases` and `commits`) as context to tasks of this kind. Notes are written only on demand or when a person proposes with notes; announcements of new tags use `writeAnnouncementNotes` (see [Announcements](#announcements)). It rejects on failure so callers keep the digest.

`writeRangeSummary(agent, { entries, from?, to, code?, dependencies?, language? })` describes what changed between any two points (two versions, or a version and a branch) for the compare page: one call (task kind `release-notes`, tier `fast`, or `main` when `code` is given), no repository access, returning markdown with an overview, highlights, code changes (only with `code`), dependency changes (only with `dependencies`, a markdown dependency diff) and what to check, with prose in `language` as for `writeSummary`. Rejects on failure. `code` comes from `rangeCodeDiff(files, { maxChars? })`, which prepares a forge's `DiffFile[]` for the prompt: it drops binary and collapsed files, lockfiles and generated, vendored, minified or snapshot files (and `CHANGELOG.md`), orders source before other files, tests and docs (smaller diffs first), keeps diff text up to `maxChars` (60000 by default, cutting the file that crosses the cap when enough room is left) and reports `omitted` files and whether it was `truncated`. `isRangeNoise(path)` is that lockfile and generated-file filter on its own, shared with [@holtkeeper/upgrade-check](../../upgrade-check/docs/README.md).

## Commits

The changelog rules, all pure:

- `parseCommit(subject, body)` → `ParsedCommit`. Conventional type (synonyms normalized: `feature` → `feat`, `bugfix` → `fix`; leading ticket keys such as `[ABC-123] feat: ...` are skipped), scope, breaking (`!` or a `BREAKING CHANGE:` footer, kept as `breakingNote`), description without the prefix, leading ticket keys and a trailing `(#12)`, tickets (`ABC-123`, `[ABC-123]`, `#123`; `UTF-8`-like keys are not tickets), merge or pull request numbers (`(#123)`, `!123`, `See merge request group/x!12`, `Merge pull request #12`), merges (title taken from the body, as GitLab and GitHub write it), reverts (`Revert "..."`, `This reverts commit <sha>`), `Co-authored-by` trailers and `WIP`/`fixup!`/`squash!`/`amend!` markers. Never throws: anything unrecognized leaves `type` unset and the subject as the description. `findTickets(text)` lists the ticket references alone.
- `groupCommits(commits)` → `{ sections, merges }`. Sections follow `sectionOrder` (Breaking changes, Features, Fixes, Performance, Refactoring, Reverts, Docs, Tests, Build & CI, Chores, Other; titles in `sectionTitles`), scoped clusters first, then unscoped ones. `sectionOf(commit)` maps types to sections (`ci` → Build & CI, `style`/`deps`/`release` → Chores, unknown → Other); breaking changes always go to Breaking changes. Commits with the same section, type, scope and `normalizeMessage` result (lowercased, without ticket and merge request references, markers, extra spaces and trailing punctuation; any script) collapse into one `CommitCluster` with all commits, tickets, merge requests and authors; merge commits are collapsed apart.
- `forgeLinks({ kind: 'gitlab' | 'github', webUrl, ticketUrl? })` → `ChangelogLinks`: `commit`, `compare`, `mergeRequest`, `tag` and `ticket` URLs (`#12` goes to the forge's issues, other keys to `ticketUrl` with `{id}`, else none).

## Versions and tags

- `compareVersions(a, b)` orders tag names by semantic version precedence, with or without a leading `v` (pre-releases before their release, numeric identifiers numerically); non-versions compare as equal. `isVersion(name)` tells whether a tag name is one.
- Release tools for monorepos tag every package they publish: `@scope/name@1.2.3` and `name@1.2.3` (changesets, lerna), `path/to/module/v1.2.3` (Go modules), `name-v1.2.3` (release-please). `parsePackageTag(tag)` reads them into `{ tag, package, version }`; plain versions such as `v1.2.3` are not package tags (`isPackageTag`).
- `releaseTarget(tag)` is the ref a job for a tag should run on: the commit sha for package tags, so the tags of one commit are one release, and the tag itself otherwise.

## Release merge requests

The pure and forge-reading parts of the release overview the review bot posts on release merge requests (see [@holtkeeper/review](../../review/docs/README.md#release-merge-requests)):

- `releaseMergeRequests(forge, repo, { source, target })` → `{ mergeRequests, capped }`: the merge requests merged into `source` whose merge, squash or head commit is among the commits `target` lacks (at most `RELEASE_COMMIT_CAP`, 300, commits; `capped` beyond), or that those commits' messages name; oldest merge first, each with its `group`, `breaking` and ticket keys. Empty when the forge cannot list commits or merge requests.
- `changeGroupOf({ title, description?, sourceBranch? })` → `{ group, breaking }`: `features`, `fixes` or `internal` from the Conventional Commits title, else the branch prefix; `breaking` for `type!:` and `BREAKING CHANGE:`.
- `suggestVersion(latest, changes)` → `{ version, bump, features, fixes, internal, breaking }`: breaking bumps major (minor while major is 0), a feature minor, anything else patch; `0.1.0` without a latest version.
- `tagStyleOf(tags)` → `{ prefix, latest? }`: the most common prefix of the repository's plain version tags (`v` when none) and its newest version.
- `newTagUrl(webUrl, ref, tag)` → `<webUrl>/-/tags/new?ref=<ref>&tag_name=<tag>`, both values URL-encoded.
- `outsideCodeOf(files)` → dependency changes of `package.json` and `go.mod`, variables added to env example files, added migration files.

## Deploys

`readDeployState(forge, repo, settings, tag)` → `DeployState`: the newest pipeline of the tag and, per configured environment, its status (`no-pipeline`, `missing`, `ready`, `pending`, `running`, `success`, `failed`, `canceled`, `skipped`), every attempt of its job including retried ones (`listJobRuns` when the forge has it), and what the forge reports deployed there now. `deployState` is the pure part.

## Announcements

The pure parts of the server's Slack release announcements ([apps/server/docs/slack.md](../../../apps/server/docs/slack.md#release-announcements)):

- `releaseAnnounceSchema` — `{ channels: string[] (Slack channel ids), tags?: string[] (globs over tag names), ignore: string[] (globs over tag names and versions, never announced), groupWindowMinutes (10), notes (true), tasks (true), impact (true), language? }`. No channels, no announcements.
- `announcedTag(settings, announce, tag)` → `AnnouncedTag { name, sha, package?, version }` or `undefined` when the setting does not cover the tag. A tag whose name or parsed version matches an `ignore` glob is never covered. With `tags` a tag must match one of the globs (a tag that names no version keeps its name as the version); without them tags that follow `version.tagFormat` with a valid version under the scheme count, and package tags (`parsePackageTag`) with their package.
- `previousTag(settings, tag, tags)` → the highest lower version of the same package among `tags` (of the repository for plain tags, compared by the scheme), release candidates only when `tag` is one or `version.prerelease` is on; `undefined` for a first release.
- `breakingEntries(entries)` — included entries the commit conventions mark breaking.
- `packageEntries(entries, packageName)` — the entries of a monorepo range that belong to one package, by conventional-commit scope (the short name `widgets` or `@acme/widgets`; comma-separated scopes count each): when some entry is scoped to the package, entries scoped only to something else are left out; unscoped entries stay. Without any entry naming the package every entry is kept.
- `writeAnnouncementNotes(agent, { packages, language? })` → per package `{ name, overview, highlights, breaking: { change, migration? }[] }`, one call for all packages of an announcement (task kind `release-notes`, tier `fast`, no repository access). Each package brings its entries and `apiBreaking` (removed exports and declarations that lost members, from the API diff), so breaking changes and migration hints come from both. Prose is in `language` (English by default), code and technical terms in English; the Guide's `releases` rules reach the agent as for `writeSummary`. Rejects on failure, so callers announce without notes.

## Testing

`@holtkeeper/release/testing` exports `FakeForge`: one repository with a real commit graph (branches, merges, tags, merge requests, pipelines and jobs, releases, files) for flow tests.
