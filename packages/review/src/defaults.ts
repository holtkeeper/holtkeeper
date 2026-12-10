/** Groups of the Holtkeeper defaults, as the Rules tab shows them. */
export type ReviewDefaultGroup = 'correctness' | 'tests' | 'dependencies' | 'guides'

/** One switchable item of Holtkeeper's default review practice. */
export interface ReviewDefault {
  /** Stable; stored in `review.defaults`. */
  id: string
  group: ReviewDefaultGroup
  label: string
  /** Prompt lines this item adds to the defaults block, as bullet text without the dash. */
  prompt: (input: { go: boolean; npm: boolean }) => string[]
  /** Only matters when the merge request has such files. */
  appliesTo?: 'go'
  detail?: string
}

/** The groups in display order with their labels. */
export const reviewDefaultGroups: readonly { id: ReviewDefaultGroup; label: string }[] = [
  { id: 'correctness', label: 'Correctness' },
  { id: 'tests', label: 'Tests' },
  { id: 'dependencies', label: 'Dependencies and public API' },
  { id: 'guides', label: 'Language guides and tickets' },
]

const GO_PUBLIC_API = [
  'Go: packages under `internal/` and `main` packages cannot be imported by other modules, so their changes only reach callers in this module: find those with the search tools, not the package tools. Exported identifiers of other packages are public API: adding a method to an exported interface breaks every type outside the module that implements it, and removing or changing an exported function, method, field or constant breaks its callers. A new major version of a module changes its import path (`/v2`); a breaking change without it is a problem.',
  'Go: the version this repository uses is the `require` line of the go.mod that owns the file (a `replace` with a local path means the code is in this checkout). Pass it as `version` to package_api, so the signatures you check against are the ones this code compiles with.',
]

/** Holtkeeper's default review practice; with everything on, the bot gets the same guidance as before the catalogue. */
export const reviewDefaults: readonly ReviewDefault[] = [
  {
    id: 'error-paths',
    group: 'correctness',
    label: 'Error paths, retries and idempotency',
    prompt: () => ['Check error paths, retries and idempotency.'],
  },
  {
    id: 'edge-cases',
    group: 'correctness',
    label: 'Edge cases: empty, missing, boundary values',
    prompt: () => ['Check edge cases (empty, missing, boundary values).'],
  },
  {
    id: 'concurrency',
    group: 'correctness',
    label: 'Concurrency and ordering',
    prompt: () => ['Check concurrency and ordering.'],
  },
  {
    id: 'callers',
    group: 'correctness',
    label: 'Contract with callers',
    prompt: () => [
      'Check the contract with callers (types, return values, side effects).',
      'Before calling a flag, field or return value wrong, find every place that reads and writes it (code.symbol with `references: true`) and make sure your fix would not break one of them.',
    ],
  },
  {
    id: 'suspicious',
    group: 'correctness',
    label: 'Investigate suspicious patterns, report every problem',
    prompt: () => [
      'Investigate every suspicious pattern instead of explaining it away: a flag reset in one path but not another, state kept across calls, a case the old code handled and the new one does not, an early return, an ordering assumption. When in doubt, look closer and report.',
      'Report every distinct problem you find, up to the comment limit; do not stop after the first one. A single comment on a large change is right only when the rest really is clean.',
    ],
  },
  {
    id: 'tests-look',
    group: 'tests',
    label: 'Look for tests before asking for them',
    prompt: () => [
      'Before saying tests are missing, look for them: the files in scope of the merge request (other parts of a split review included) and the test files of the checkout (`__tests__/`, `*.test.*`, `*.spec.*`, the computed impact section). Name the test file you looked at in `evidence`. When the review rules say the repository has no tests, do not ask for them.',
    ],
  },
  {
    id: 'tests-new-logic',
    group: 'tests',
    label: 'Ask for tests on new logic',
    prompt: () => ['Missing tests for new logic are `minor` findings.'],
  },
  {
    id: 'upgrades',
    group: 'dependencies',
    label: 'Check upgrades against changelog and usage',
    prompt: () => [
      'A dependency version change (the computed dependency section lists `a → b`): call package_changes with `package`, `from` = a and `to` = b: it returns the API diff, for a third-party library its changelog, and the uses the upgrade affects. Report the uses in this checkout the change breaks or that need a check, at the changed manifest line, with the affected files named. No comment when nothing used changed.',
    ],
  },
  {
    id: 'public-api',
    group: 'dependencies',
    label: 'Breaking changes to shared packages',
    prompt: ({ go }) => [
      'A change to the public API of a package other repositories import (exports removed, renamed or with a new signature, a type or interface changed, behavior a caller relies on): call package_usage for the package, then with `export` for the code of the uses of the changed export, and say which repositories and how many uses break. Without users outside this repository, judge it as an internal change. A breaking change needs a major version bump; say so when the change ships under a minor or patch release.',
      ...(go ? GO_PUBLIC_API : []),
    ],
  },
  {
    id: 'org-packages',
    group: 'dependencies',
    label: 'Point to an organization package that does it',
    prompt: () => [
      'Before flagging code as reinventing something, find_packages for an organization package that already offers it; report only an exact equivalent the repository could import, as `minor`.',
    ],
  },
  {
    id: 'go-guidelines',
    group: 'guides',
    label: 'Modern Go guidelines',
    appliesTo: 'go',
    detail: 'Go files only',
    prompt: () => [],
  },
  {
    id: 'tickets',
    group: 'guides',
    label: 'Check the change against its ticket',
    prompt: () => [],
  },
  {
    id: 'lockfiles',
    group: 'guides',
    label: 'Lockfile claims only from the dependency section',
    prompt: () => [
      'Lockfiles (package-lock.json, yarn.lock, pnpm-lock.yaml, bun.lock, go.sum) are usually left out of the diff and too large for the search tools, so a search that finds nothing in them proves nothing. Never claim that a lockfile lacks a package, has a wrong entry or must be updated unless the computed dependency section or lockfiles.resolve says so; when the section says a lockfile is consistent, do not ask to update it.',
    ],
  },
]

/** The always-on note of the defaults panel: core guidance that cannot be turned off. */
export const REVIEW_CORE_NOTE =
  'Always on: only real problems, every finding grounded in code the bot read, no nitpicks a linter catches.'

/** Whether `id` names an item of `reviewDefaults`. */
export const isReviewDefault = (id: string): boolean =>
  reviewDefaults.some((item) => item.id === id)

/**
 * The defaults block of the review rules: every item not in `off`, grouped, as bullets. Groups
 * with nothing left are dropped; with everything off it says the practice is turned off.
 */
export function defaultsBlock(
  off: ReadonlySet<string>,
  input: { go: boolean; npm: boolean },
): string {
  const groups = reviewDefaultGroups.flatMap((group) => {
    const lines = reviewDefaults
      .filter((item) => item.group === group.id && !off.has(item.id))
      .flatMap((item) => item.prompt(input))
    return lines.length ? [`${group.label}:\n${lines.map((line) => `- ${line}`).join('\n')}`] : []
  })
  if (!groups.length)
    return "Holtkeeper's default review practice is turned off for this repository; follow the core rules and the repository's own rules."
  return [
    "Holtkeeper's default review practice for this repository (items a maintainer turned off are left out):",
    ...groups,
  ].join('\n')
}
