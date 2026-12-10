# @holtkeeper/rules

What the review bot follows on a merge request. Each repository has one **rules page** kept in Holtkeeper: Markdown with include lines for files of the repository (`REVIEW.md`, docs), files and pages of other repositories, and Holtkeeper's own blocks. Nested `REVIEW.md` files and the context files agents already read (`AGENTS.md`, `CLAUDE.md`, editor rules) apply without being placed. Nothing is learned behind people's backs: suggestions from dismissed and down-voted findings wait next to the page until a maintainer accepts them (see [apps/server](../../../apps/server/docs/README.md#review-rules)).

## Rules page

`parseRulesPage(text)` splits a page into `PageNode`s and `printRulesPage(nodes)` gives the same text back, character for character. A directive is a whole line outside code fences, indented at most three spaces:

| Line                                  | Target                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------ |
| `@./docs/review-guide.md`             | a file of this repository (`local`)                                      |
| `@work:shapes/widget-core//REVIEW.md` | a file of another repository (`remote`)                                  |
| `@work:shapes/widget-core`            | another repository's rules page (`page`)                                 |
| `@@defaults`, `@@image-checks`        | Holtkeeper's default review practice and image checks (`PAGE_BLOCK_IDS`) |

Any other line is text. `directiveOf` writes the canonical line for a target, `includeKey(target, self)` names an include for comparisons, `includeLabel` gives the label the model cites (`docs/review-guide.md`, `shapes/widget-core › REVIEW.md`, `shapes/widget-core › rules page`).

`pageProblems(nodes, self)` lists what keeps a page from being saved: a block placed twice, more than `MAX_PAGE_DIRECTIVES` (30) directives, a local path with `..` or a leading `/`, another-repository syntax for the repository itself, the same include twice. `MAX_PAGE_CHARS` is 100 000. `normalizePageText` stores LF line breaks and one trailing line break.

`computePage({ self, repoFiles, virtual?, links })` is the page a repository has until someone saves one: `@@defaults`, then `@./REVIEW.md` when the repository has a root REVIEW.md that the old virtual REVIEW.md did not replace (or else the virtual text), then the former links (files oldest first, then pages), then `@@image-checks`. Former links used to be weaker than the root REVIEW.md; on the computed page they come after it, so they win.

`anchorSuggestion(page, nodes, proposal, self)` places a suggestion: next to the rule its evidence cites (the last item of the cited section, or the cited include's line), else at the end of the section whose heading and text hold at least a quarter of its words (`wordCoverage`), else at the end of the page. `wordOverlap` is the proposal dedupe measure. `countRules` counts list items outside code fences.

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

`resolvePageRules(input)` is pure and deterministic. The host reads the page's includes first (`ResolvedInclude`: `status`, `text`, the parsed `file` for rules files, a page target's own nodes and includes one level down) and renders the Holtkeeper blocks. Blocks, weakest first (the later block wins):

1. Holtkeeper blocks the page does not place (`implicit`, `position: 'before'`);
2. context files of the repository not on the page, as background;
3. the page top to bottom: text runs labelled `rules page`, each include as its own block, another repository's page expanded in place (its blocks dropped), placed blocks where they stand (`position: 'page'`);
4. nested REVIEW.md files of touched folders that the page does not place (`position: 'after'`).

A local include not in `includes` falls back to the repository's rules files; a file that is not there is `missing`. An include that could not be read (`IncludeStatus`: `missing`, `unreadable`, `forbidden`, `other-forge`, `unknown-repo`, `cycle`, `too-deep`) is listed with its status and a warning; the review never fails on it. Context files carry the `background` attribute and never override a review rule. `MAX_INCLUDE_DEPTH` is 3 pages deep, `MAX_INCLUDE_CHARS` 40 000 per read file.

Every block is wrapped in `<rules source="…">` with a stable label under `REVIEW_RULES_HEADER`. The model cites a rule as `rule: { source, section }`; the review package turns that into a link. `ResolvedReviewRules` also carries `hasRules` (page text or an included review file reached the prompt), `defaultsOff`, `sourceTexts` (full text per label) and `page` (`stored` or `computed`).

`DEFAULT_REVIEW_RULES_BUDGET`: 16 000 characters in all, review sources share up to 12 000 and are fitted from the last (strongest) one back, background files fill what is left; Holtkeeper blocks are not counted. A block that does not fit is cut at a line break (`cutText`), or left out with less than 200 characters of room, and marked `cut` with a warning.

When a merge request changes a REVIEW.md, callers pass the target branch's version (`targetBranch: true`), so a merge request cannot loosen the rules it is reviewed by. Local includes are read at the target branch for the same reason.

`docPaths(paths)` lists up to 200 documents of a listing that are not rules files, for the include picker.
