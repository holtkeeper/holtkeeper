# @holtkeeper/rules

What the review bot follows on a merge request. People write the rules in Markdown: a root `REVIEW.md` in the repository (or a virtual one kept in Holtkeeper), nested `REVIEW.md` files for folders, files linked from other repositories, and the context files agents already read (`AGENTS.md`, `CLAUDE.md`, editor rules). Nothing is learned behind people's backs: suggestions from dismissed and down-voted findings wait in a queue until a maintainer edits REVIEW.md (see [apps/server](../../../apps/server/docs/README.md#review-rules)).

## Sources

`readRepoRules` (with `ruleFilePaths`, `parseRuleFile`) reads a repository's rules files, read-only. Each `RepoRuleFile` has a `kind` and an `activation`:

- `review` files: the root `REVIEW.md` (always) and nested `REVIEW.md` files (for files under their folder).
- `context` files:
  - root `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, `CONTRIBUTING.md` (`ROOT_RULE_FILES` order): always;
  - nested `AGENTS.md` or `CLAUDE.md`: files under their folder;
  - `.cursor/rules/**/*.mdc`, `.agents/rules/*.md` and `.continue/rules/*.md`: `alwaysApply`, `globs`;
  - `.claude/rules/*.md`: `paths`, otherwise always;
  - `.windsurf/rules/*.md`: `trigger` (`always_on`, `glob`);
  - `.github/instructions/**/*.instructions.md`: `applyTo` globs; `excludeAgent: code-review` keeps the file out.

Files under `node_modules`, `vendor`, `dist`, `build` are ignored; at most `MAX_RULE_FILES` are read. A file that applies only on request or by hand, or whose body is blank, is skipped: the review bot has no tool to fetch it.

## REVIEW.md sections

- `## Paths` (or `## Path instructions`): ``- `glob`: rule`` bullets for files matching the glob (`pathInstructionsInReviewMd`). Indented lines continue a bullet.
- `## Ignore` (or `## Skip`): globs the review leaves alone (`ignoredInReviewMd`).

A nested REVIEW.md prefixes its globs with its folder. `sectionsOf` lists headings outside code fences and `lineOfSection` finds the line of one, for citation links. `headingPathOf(text, section)` gives the headings above a section down to it (`['Errors', 'Retries']`), which the finding's rule line shows. `rulesSummaryOf(text)` counts the rules of a REVIEW.md (bullets outside Paths and Ignore, else headings) and names up to four topics (lowercased headings), for the summary's rules list. `rulesBlockOf(prompt, label)` takes the text of one `<rules source="…">` block back out of a resolved prompt.

## Resolver

`resolveReviewRules(input)` is pure and deterministic. Blocks, strongest first:

1. the effective root REVIEW.md: the virtual one when `useVirtual` is set, or when the repository has none and the virtual text is not blank; otherwise the repository's own (`reviewMd` is `repo`, `virtual` or `none`);
2. linked files in link order, each with its read `status` (`ok`, `missing`, `unreadable`) — unreadable ones only add a warning;
3. nested REVIEW.md files of touched folders (all of them without `files`);
4. root context files;
5. nested and scoped context files that match the touched files.

Every block is wrapped in `<rules source="…">` with a stable label (`REVIEW.md`, `virtual REVIEW.md`, `linked: work:acme/base docs/review.md`, `src/api/REVIEW.md`, `AGENTS.md`) under `REVIEW_RULES_HEADER`. The model cites a rule as `rule: { source, section }`; the review package turns that into a link.

`DEFAULT_REVIEW_RULES_BUDGET`: 16 000 characters in all, REVIEW-kind sources (root, virtual, linked, nested) share up to 11 000, context files fill what is left. A block that does not fit is cut at a line break (`cutText`), or left out with less than 200 characters of room, and marked `cut` with a warning. `sources` lists every block read with its `kind`, `chars` and `cut`.

When a merge request changes a REVIEW.md, callers pass the target branch's version (`targetBranch: true`), so a merge request cannot loosen the rules it is reviewed by.
