# Holtkeeper — plan

Holtkeeper is a knowledge service for a fleet of Git repositories (GitLab and GitHub): it reads repositories, the packages they publish and the packages they depend on, and serves what it learns: package APIs and usages, code review, dependency updates, vulnerability audits, releases. It never builds repositories, runs their tests or executes their code. People use it through the web panel; AI agents through its MCP endpoint.

This repository holds the public engine and its analyzers. The infrastructure (storage, secrets, sign-in, workers) lives in `holtkeeper.config.ts`, often in a separate private repository that depends on the `@holtkeeper/*` packages; forges with their fleet, schedules, triggers, rules and analyzer options are managed in the panel.

## Principles

- **Everything behind interfaces.** Git hosting, LLM, chat, storage and command execution are adapters behind abstractions. A new provider is a new adapter package; the core does not change.
- **Analyzers, not features.** Every automation is an analyzer with one contract (options schema, scope, what it needs, run); webhooks, schedules, comment commands and the panel all queue the same analyzers.
- **Config as code for infrastructure.** `defineConfig()` with full typing holds what a deployment needs (server, job execution, limits, AI providers); repository traits, forges and automation live in the panel.
- **Panel first.** Work runs on the server — on webhooks, schedules or a button in the panel. Agents get the same data and actions over MCP.
- **Safe by default.** `dryRun` mode, every change goes through an MR rather than a direct push, dangerous actions (release, deploy) require human confirmation.
- **No build step.** Libraries export TypeScript source and Bun runs it directly; see [development.md](development.md#no-build-step).
- **Reuse, don't rewrite.** osv-scanner for vulnerabilities, Chat SDK for bots, Claude Agent SDK for agentic tasks, gitbeaker/octokit for APIs.

## Stack

| Area                                     | Choice                                                                                                                                             | Why                                                                                                                              |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Runtime, package manager, tests, bundler | **Bun 1.4**                                                                                                                                        | One tool instead of node+pnpm+vitest+tsup, runs TypeScript without a build, built-in workspaces, `bun:sqlite`, `Bun.$` for shell |
| Type checking                            | **TypeScript 7** (tsgo, the native Go compiler)                                                                                                    | Stable since 7.0, much faster type checking; used only as a checker (`tsc --noEmit`), Bun runs the code                          |
| Linter                                   | **oxlint** (+ type-aware rules via tsgolint)                                                                                                       | Fastest option, compatible with ESLint/typescript-eslint rules, runs on the same tsgo                                            |
| Formatter                                | **oxfmt**                                                                                                                                          | Prettier-compatible output, an order of magnitude faster; same Oxc ecosystem                                                     |
| Dead code                                | **knip**                                                                                                                                           | Unused files, exports and dependencies across the monorepo                                                                       |
| Git hooks                                | **lefthook**                                                                                                                                       | Single binary, parallel execution                                                                                                |
| Validation, config schema                | **zod 4**                                                                                                                                          | Types from schemas, `toJSONSchema()` for config autocompletion and UI forms                                                      |
| HTTP server, API                         | **Hono**                                                                                                                                           | Runs on `Bun.serve`, typed RPC client for the web app, webhook middleware                                                        |
| Database                                 | **SQLite (`bun:sqlite`)** behind the `Store` contract                                                                                              | Zero infrastructure; another database is another `Store` implementation passing the shared contract tests                        |
| Job queue                                | Custom, on top of the same database                                                                                                                | Retries, per-repository concurrency, run history; no Redis to start                                                              |
| Web                                      | **Vite 8 + React 19 + TanStack Router/Query**                                                                                                      | Fast builds, typed routing, Hono RPC as the client                                                                               |
| UI kit                                   | **HeroUI 3** (React Aria + Tailwind CSS 4), **Motion** for page and list transitions, **Recharts** for charts, **TanStack Table** for large tables | Polished, animated components out of the box with strong accessibility; Motion covers transitions HeroUI's CSS animations do not |
| Chat bot                                 | **Chat SDK** (`chat` + `@chat-adapter/slack`)                                                                                                      | Already an abstraction over Slack/Teams/Discord/Google Chat with cards, buttons and slash commands                               |
| GitLab / GitHub API                      | **@gitbeaker/rest**, **@octokit/rest**                                                                                                             | Complete typed clients                                                                                                           |
| AI agent                                 | **Claude Agent SDK**                                                                                                                               | An agent that reads a repository checkout through read-only tools; it never edits files or runs commands                         |
| Vulnerability scanning                   | **OSV-Scanner** (binary)                                                                                                                           | Lockfile-based, many ecosystems, OSV ids                                                                                         |
| CI for this repository                   | GitHub Actions                                                                                                                                     | lint → typecheck → test → knip                                                                                                   |

Turborepo is not needed yet: `bun run --filter` is enough. Revisit if builds get slow.

## Monorepo layout

- `apps/` — `cli`, `server`, `web`
- `packages/` — contracts (`core`, `forge`, `exec`, `store`, `access`, `auth`, `report`, `changes`, `analyzer`, `vuln`, `quality`, `agent`) and their replaceable implementations
- `fixtures/` — vulnerable sample projects for tests
- `examples/dev/` — local development config and demo data

The full module list with links is in [docs/README.md](README.md). Every module has its own `docs/` folder.

## Core abstractions

### GitForge

A single interface over GitLab and GitHub. It covers what analyzers need, not the whole API:

- repositories: listing by group/organization, reading files, default branch;
- branches, commits (including multi-file commits through the API without cloning);
- MRs/PRs: create, update, find an existing one by branch, labels, reviewers, merge, auto-merge;
- diffs and line comment threads, **suggestions** (GitLab ` ```suggestion:-0+0 `, GitHub ` ```suggestion `), resolving threads;
- pipelines and jobs: status, running manual jobs (`play`), retry, waiting for completion;
- tags and releases;
- webhooks: signature verification and normalization into shared event types (`mr.opened`, `mr.updated`, `mr.comment`, `pipeline.finished`, `tag.pushed`…).

Terminology differences (MR/PR, group/org, pipeline/workflow) are hidden inside adapters. Provider-specific features are exposed through `capabilities` and an explicit escape hatch to the native client.

### Analyzer

The contract lives in [@holtkeeper/analyzer](../packages/analyzer/docs/README.md): a `kind`, an options schema, a `scope` (one repository or a forge's whole fleet), what the run `needs` (checkout, forge, agent, history) and `run`. Triggers: schedule, webhook event, MR comment command (`/holtkeeper review`), chat command, a button in the panel. The outcome of every run (created MRs, comments, errors) is stored and visible in the UI.

### Config

`holtkeeper.config.ts` holds infrastructure only: store, artifacts, sign-in, vault key, listener, worker execution and egress, shared limits and AI provider plugins.

```ts
export default defineConfig({
  server: {
    auth: usersAuth({
      store: store.users,
      kv: store.kv,
      sessionSecret: env('SESSION'),
      origin,
      signIn: gitlabSignIn({ url, clientId, clientSecret }),
      superAdmins: ['ann.admin'],
    }),
    store,
    vaultKey: env('HOLTKEEPER_VAULT_KEY'),
  },
  jobs: { execution: { mode: 'mise' }, concurrency: 2 },
  limits: { distributed: true },
})
```

Forges, repository traits, schedules, triggers, policies, analyzer options and budgets live in the database and are edited in the panel, which seeds sensible defaults on first start. Keys the file no longer takes are warned about and ignored.

### Workspace

Checkouts are worktrees of a cached bare mirror per repository, read-only for Holtkeeper: it never commits or pushes through them. Commands in a checkout (dependency installs without lifecycle scripts, `go list`, scanners) run through an executor behind an interface: the host, mise in the worker, or a container per job. Changes Holtkeeper proposes go through the forge API as merge requests.

### Agent

An interface of "give the agent a checkout, a task and tools, get back a report". The default adapter is Claude Agent SDK, with a configurable model. Used by review and audit (classifying whether a vulnerability applies).

## Automations

### 1. Code review

- Triggers: MR opened/updated, `/holtkeeper review` command.
- Context: the diff, full content of touched files, and one rules block ([packages/rules](../packages/rules/docs/README.md)): REVIEW.md (in the repository, or virtual in the panel), linked files of other repositories, nested REVIEW.md files of touched folders, then context files (`AGENTS.md`, `CLAUDE.md`, Copilot and Cursor rules). Findings cite the REVIEW.md section they apply.
- Suggestions: dismissed and down-voted findings, thread replies with a general reason and the `rule-miner` analyzer (merged MR threads that led to changes) add REVIEW.md suggestions; nothing reaches a review until a person puts it into REVIEW.md from the repository's Rules tab.
- Output: line threads with suggestions, a summary comment, optional approve/request changes.
- On re-push: incremental review of the new diff only, no duplicates; the bot resolves its own threads once the issue is fixed.
- Replies to bot threads continue the conversation in the thread.
- Settings: ignored paths, diff size limit, strictness, draft vs ready MRs.

### 2. Browserslist

Status: removed. Holtkeeper is a knowledge service and its workers never run repository code, so the `update-browserslist-db` merge requests went away together with the bundle and coverage analyzers.

### 3. Package updates

Status: removed. Holtkeeper reports how far behind each library is (**Libraries**) and what an upgrade breaks, but does not open update merge requests; repositories keep their own update bots.

### 4. Vulnerability audit

Status: scanner and allowlist run as the server's `audit` analyzer (see [packages/vuln](../packages/vuln/docs/README.md)); for npm and Go the fleet vulnerability index ([packages/vuln-index](../packages/vuln-index/docs/README.md)) matches every repository's dependency graph against OSV in one batch without checkouts and writes the audit records. Other ecosystems still need a checkout and have no automatic refresh yet. Holtkeeper never changes dependencies: a finding's fixed versions are the upgrade hint.

- One contract for every language: a `Scanner` produces `Finding`s; Holtkeeper applies the allowlist after scanning.
- Scanning: **OSV-Scanner** reads lockfiles of any supported ecosystem (JS, Go, Python, Java, PHP, Rust, Ruby…) without installing dependencies.
- Allowlist: entries with a reason, author, expiry date, package, path globs and trait conditions (`when: { ssr: false }`), applied by Holtkeeper after scanning so it is scanner-independent. Expired entries surface again. The agent will later propose entries for a human to confirm.
- Optional sources later: Trivy for containers and IaC, Dependabot alerts when the forge is GitHub.

### 5. Releases

Status: Holtkeeper only reads releases. The release assistant ([packages/release](../packages/release/docs/README.md)) proposes the next version from conventional commits and builds the changelog preview; the **Releases** pages show the overview, a version timeline per repository, comparisons and deploy state read from the forge, and Slack announces new tags. Merge requests, tags, releases and deploys stay on the forge: Holtkeeper never creates or runs them.

**QA tasks.** Status: Releases › QA ([packages/qa](../packages/qa/docs/README.md)) lists tasks (ticket keys) with changes in the last 7, 30 or 90 days across repositories: merged merge requests, open ones (testing before the merge) and commits pushed without a merge request (marked as unreviewed). Histories are read from the forges on demand, incrementally, and cached; a task shows the files of its changes, and an AI summary (test cases, ideas per kind of testing, autotest ideas, risks) is written only when a person asks and is marked outdated when new changes arrive. Placeholder keys (`ABC-000`) are ignored through the `qa` setting's `catchAllKeys`. MCP tokens can read tasks with `qa_tasks` and `qa_task` once their owner turns the QA toolset on (it is off by default, like every toolset a token can be given or denied in Account › Connect agents). Later: library changes linked to the products that pick them up, cut-offs by release (what a version or candidate brings), `/holtkeeper qa` in chat, tracker statuses and write-back of test notes.

## Analyses

Every analysis produces its own data and renders it into the universal report format of [`@holtkeeper/report`](../packages/report/docs/README.md), so one UI shows all of them and compares any two runs (by default the previous release):

- **Changelog** — commits between releases or tags, grouped by type and scope, identical messages collapsed, links to commits, merge requests and tickets.
- **Dependencies** — workspace graph, package graph from lockfiles, module imports; cycles and libraries in several versions. JS and Go sources; more are new `GraphSource`s.
- **Package usage** — which exports, members and JSX props of each dependency a repository uses and where, through imports and the TypeScript 7 checker; joined across repositories into "used by" and the uses an upgrade breaks, for people and for agents over MCP.

Workers never run repository code: app builds and test runs (bundle size, coverage) were removed. The size of a published npm package is measured from its archive by the library index ([`@holtkeeper/package-size`](../packages/package-size/docs/README.md)).

Suggested code changes from any analysis share one shape ([`@holtkeeper/changes`](../packages/changes/docs/README.md)) and can be accepted from a report as a patch or a merge request.

Ideas next: fleet drift (library versions and shared configs across repositories); CI health; secret and license scanning; asset budgets; i18n gaps; repository rules checked on every merge request; Sentry errors per release.

## Interfaces

- **Web panel** — the primary interface for people. _Started: workspaces Home (vulnerabilities, reviews, what needs action, AI spend), Repos (cards with review setup, the repository hub), Reviews (live and statistics), Security, Libraries, Releases, Chat and Ops (AI spend, runs), plus Settings and Account. There is no Inbox and no automation editor: reviews start from webhooks and mentions, analyses stay current through freshness._
- **MCP** — the interface for developers' AI agents: package APIs, usages, library docs, commit conventions, and the review state of their merge requests (`POST /mcp`, see [apps/server](../apps/server/docs/README.md)); see [MCP for developers](#mcp-for-developers) for open points.
- **CLI** — only the server's entrypoint: `holtkeeper serve` (the Helm chart's command) and `holtkeeper users` for operator account tasks such as an agent's login link ([agent-access.md](agent-access.md)).
- **Server** — webhook intake, scheduler, queue, API for the web app and bot. _Started: API for audits, repositories, credentials, settings and history; audit ingestion; credential rotation._
- **Chat bot** — notifications, confirmation buttons (release, allowlist), commands (`/holtkeeper release games/app-x`), replies in threads. Slack first, the rest through Chat SDK adapters. _Started: [@holtkeeper/chat](../packages/chat/docs/README.md) with commands, cards, forms and the merge request surface; `release` and `jobs.commands` run through it, acting as the Holtkeeper user who signed in with the note author's GitLab account; the Slack integration was removed for now and will come back differently: its stored app credential and the Block Kit rendering in [@holtkeeper/chat-slack](../packages/chat-slack/docs/README.md) remain, and the Slack app marks merge request links in every channel it is in with a review status emoji ([Slack review status](../apps/server/docs/slack.md))._
- **Digests** — scheduled summaries of what analyses found (license problems, images to optimize, stale merge requests…) per folder, to Slack channels and panel chats. _A first version was removed together with the Slack integration; not started again yet._

### Access

Sign-in is a replaceable `AuthProvider`; permissions are the same everywhere:

1. `usersAuth()` with `gitlabSignIn()` — people sign in with one GitLab. Their repository access follows their GitLab roles (guest and up read, the manage role and up manage), read at each sign-in and synced every 6 hours. Super admins are GitLab usernames in the config; they make admins. Agent accounts (no GitLab) sign in with single-use login links.
2. `noAuth()` — no sign-in, one root user; local development and tests only.

Repositories keep the forge's own folder tree (`acme/round/web`); access comes from people's GitLab roles, and repository lists filter by each person's own activity read from the forge ([activity.md](activity.md)). Credentials (forge accounts, API keys), grants and settings (models, keys, audit policy) are scoped to everything or path patterns (optionally forge-qualified, `work:acme/**`); the most specific entry wins. The scope chain, broad to narrow: everything → path pattern (the deeper folder first) → repository ([path patterns](../packages/access/docs/README.md#path-patterns)). GitLab tokens rotate automatically before they expire.

## Milestones

**0. Foundation**

- Bun workspaces monorepo, TS 7, oxlint + oxfmt, knip, lefthook, CI.
- `core`: config schema, `defineConfig`, config loading.
- `forge` + `forge-gitlab` (primary), `forge-github` skeleton, contract tests.
- `workspace`, `apps/cli`.

**1. Browserslist** — the first end-to-end scenario without AI. _Done, later removed: workers no longer run repository code._

**2. Audit** — without the agent: report normalization, autofix, allowlist. _Done; fixes are accepted from the report as a patch or a merge request._

**3. Releases via CLI** — develop → main MR, tags, running jobs.

**4. Server** — `storage`, queue, scheduler, webhooks; moving automations to server-side triggers.

**5. Agent and code review** — `agent` package, `review` analyzer, comment commands.

**6. Package updates** — dropped; agent classification in audit (vuln-triage).

**7. Chat bot** — Slack notifications and confirmations.

**8. Web interface.**

**9. GitHub** — bringing the adapter to parity, running the contract tests.

After milestone 0 every next milestone is immediately useful at work: plug it into the private config and use it.

## Open questions

- Publishing `@holtkeeper/*` packages: packages ship TypeScript source; still open is npm (changesets) vs the private repository pulling them from git.
- Where the server is hosted and where tasks run: a dedicated machine/container or GitLab CI runners (then the CLI mode stays primary for a long time).
- Authentication: a bot account with a PAT, a GitLab group access token or an OAuth app (GitHub App) — this determines permissions and API limits.
- Web interface access: is SSO via GitLab OAuth enough?

### Changes without a task

Releases › QA lists only changes that name a real ticket key; changes without one, or with only placeholder keys such as `ABC-000`, are counted and left out. They still need testing. Open: show them as a stream by time windows (a day, a week) and by areas (repository, top-level folders, packages touched) instead of per task, how to keep a long-lived placeholder from growing without bound, and whether summaries of such a window are worth their tokens.

### MCP for developers

The MCP endpoint serves developers at work in one repository: read tools (the `packages` tools, `check_commit_message`, ...), `ask` for whole questions where `mcp.ask` is on, plus `code_review`, which asks for a review of their merge request (at most one per head) and reads its findings. Open points:

- **Token scope `release`.** The API still accepts it and old tokens keep it, but no MCP tool uses it and Account › Connect agents no longer offers it. Remove it from `McpTokenScope`, the stored tokens and the docs, or keep it in case write tools come back.
- **Agents in review threads.** Let a developer's agent answer Holtkeeper's review threads (explain why a finding is wrong, or say it is fixed) and get Holtkeeper's answer. Open: whether the agent posts through the developer's own forge access (honest authorship, Holtkeeper already answers replies) or through a Holtkeeper write tool (posts as the bot, which Holtkeeper ignores today); how agent-written replies are marked so 👍/👎 counts, and review quality keep measuring people; and how an agent waits for a review (`wait` on `code_review`, an MCP prompt) since MCP cannot wake it.

### Faster split reviews

In a split review the cross-part pass starts after every part is done and adds about 2.5–3 minutes (Chip Drag bench: parts ~5 min, cross-part ~2.7 min). It is also where the most important findings come from, so it should not get worse. To check: start it together with the parts (it needs only the scenario plan to begin), and move what it takes from the parts — the list of findings not to repeat, `duplicates`, the merged summary and walkthrough — into a short assembly step after them (`main` tier, no tools, one answer). A variant keeps the context: the cross-part pass runs in parallel and, near its end, asks for the parts' findings through a tool, so it still marks duplicates knowing the code. Ship it behind a setting with the sequential mode kept, run it twice on the bench and compare the reference majors found, duplicate comments and time with the sequential runs; keep the sequential mode if majors go missing or duplicates appear.

Tried and reverted: steering review passes to locate code before reading it (`code.symbol` returning the definition's source, `code.references` instead of grep, outlines before long files, no second reads). On the bench it halved what tools returned, but prompt tokens, turns and cost barely moved (about −5%) and the run found 2 of 6 reference problems instead of 4–5: reading whole files is how passes notice state spread through a file. The cost of a pass follows its turns, since each turn sends the prompt with the diff (about 34k tokens) again; giving parts their diff through `mr.diff`, as the cross-part pass gets it, is the lever to try instead.

## Decisions

- Web UI kit: HeroUI 3. App code uses it through our own thin components where a swap would otherwise touch many screens (tables, forms, layout).

- License: MIT.
- No build step for libraries; consumers run Bun.
- Agent instructions live in `AGENTS.md`; `CLAUDE.md` imports it.
