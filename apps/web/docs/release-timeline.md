# Release timeline

Part of the web app's [Releases](README.md#releases) docs.

`ReleaseTimelineView` (`features/releases/ReleaseTimeline.tsx`) shows one repository's releases: in the `?repo=` side sheet of Releases › Overview and on the repository hub's **Releases** tab (`features/repo/tabs/RepoReleasesTab.tsx`), above the notification setup. It reads `GET /api/releases/repo` (`useReleaseRepo`, polled every 5 s while a deploy of the latest version runs), the versions from `GET /api/releases/timeline` a page at a time and one version from `GET /api/releases/version`. Timeline-only helpers live in `lib/release-timeline.ts`; stage words and plan helpers shared with other pages in `lib/releases.ts`. The page only reads: it never creates merge requests, tags or deploys.

## Header

The sheet's ⋯ menu has **Read the forge again** (a background read of every repository) and **Open repository**. The search field (`/`) narrows the versions table by tag, version, commit prefix or task key.

## Next release

`NextCard` shows the pending changes read-only: the version when the target branch has unreleased changes, the release MR when the source branch is ahead, with a switch when both wait.

- **Bump row**: current → suggested version in mono, the bump, the commit count on the branch and how long the version has waited (`row.waitingSince`), then the reasons for the bump from the commit conventions.
- **Changes** grouped by type with left-out ones counted and the forge's compare link, **Tasks** with tracker status, and **What changed** (a digest of the changelog).

## Environments

`EnvironmentsPanel` (in `DeployStrip.tsx`), only when the repository deploys somewhere: one card per configured environment in order with the latest version's deploy status there (live from `GET /api/releases/deploy`, polled while a job runs, else `row.environments`), the version it runs now (`row.environments[].tag`), the job and the newest attempt with its link and duration (`attemptLine`).

## Versions

`VersionList`: a table of past versions, newest first, with the bump, changes (`changesText`), one column per environment saying whether the version runs there now (`versionDeployCell`: _Live_ or _Not live_, from `row.environments`), the release date and the short commit. **Bump** and **Environment** filters and the page search narrow the loaded versions (`filterVersions`). The footer counts loaded versions against the total, loads older ones and hints J/K. A row opens the version sheet; J and K step through the shown rows.

## Version sheet

`VersionSheet` opens a version in the `SideSheet`: the tag (copyable), the repository, a progress bar with one segment per environment (`versionTicks`, `deployProgress`) captioned "Live on N of M", **Compare versions** (opens [Compare](release-compare.md) from the previous version to this one) and **Forge diff** (the forge's compare page against the previous version, when the forge gives one). Tabs:

1. **Deploys** (`VersionDeploys`): per environment its status and every attempt newest first with its status, start time and duration (`attemptLine`), then the version facts (tag on the target branch, bump, previous version and commit count, commit, release date).
2. **Changelog**: the version's changelog Markdown.
3. **Tasks**: its tracker keys with titles and status.
