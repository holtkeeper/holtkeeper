# Releases overview

Part of the web app's [Releases](README.md#releases) docs.

`/releases` (`ReleasesPage`) reads `GET /api/releases/overview`: one row per repository with releases on (`releases.enabled`), with the repository filter: _My activity_ sends `activity=` and lists only the active repositories (no unlisted section then). The header has the `/` search (path, latest or next version: `filterOverview`), a ghost **Configure** (the `releases` setting), **Read the forges again** in the ⋯ menu (a background read; the page refetches every 3 s until it finishes) and, when the viewer may set up a repository that is not listed, the primary **Set up releases** (to `/releases/setup?repo=`).

Holtkeeper only reads releases here: nothing on the page creates merge requests, tags or deploys. The page has two parts, each over the rows in scope:

- **Strip** (`overviewCounts`): repositories that release here, and only when present how many wait for a version, have a release MR open, deploy, failed a deploy or could not be read; unreleased commits on the targets (`+` when a count was capped); and when the forges were last read.
- **All repositories**: a `FleetTable` of every row, by state, then by path (`byState`). Columns: repository, stage in words (`overviewTag`), latest version with its age, next version with its bump, unreleased commits on the target with the task count, the target branch pipeline in a word (`targetPipeline`) and one column per environment with its status and version. Environment columns are the union of environment names across the rows in the order they first appear (`environmentColumns`); with more than three they collapse into one tick strip.

States (`overviewState`), most urgent first: could not read the forge, deploy failed, waiting for a version, release MR open, unreleased changes, manual deploy ready, deploying, released, nothing to release, released elsewhere. Helpers live in `lib/release-overview.ts`.
