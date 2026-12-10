import {
  type MessageCatalog,
  type Messages,
  defineCatalog,
  sourceMessages,
} from '@holtkeeper/messages'

/**
 * The fixed texts the review posts on merge requests, in English. Prose, headings, collapsed
 * summaries follow the review language; the summary title, labels (`Must fix`, `Should fix`,
 * `Suggestion`), button labels, the step panel and the fixed terms on badges are marked
 * `translate: false` and stay English. Counted texts use plural blocks
 * (`{count, plural, one {# file} other {# files}}`), never "(s)".
 */
export const reviewMessageCatalog = defineCatalog({
  id: 'review',
  title: 'Code review',
  terms: ['Start review', 'My review preferences', 'Auto-review off for this MR', 'Turn back on'],
  messages: {
    'progress.running': {
      text: '**Holtkeeper is reviewing this merge request.** Its comments and the summary appear here when it finishes.',
      note: 'First line of the progress note of an automatic review; the note is removed when the review ends.',
    },
    'progress.left': {
      text: '{time} left',
      note: 'After the step row of the progress note. {time} is a duration such as "~5 min".',
      translate: false,
    },
    'step.prepare': { text: 'Prepare', note: 'Step of the review step row.', translate: false },
    'step.review': { text: 'Review', note: 'Step of the review step row.', translate: false },
    'step.cross': {
      text: 'Cross-check',
      note: 'Step of the review step row: a pass over the whole merge request after a split review.',
      translate: false,
    },
    'step.verify': {
      text: 'Verify',
      note: 'Step of the review step row: a second reviewer tries to disprove each finding.',
      translate: false,
    },
    'step.post': { text: 'Post', note: 'Step of the review step row.', translate: false },
    'steps.title': {
      text: 'Review steps',
      note: 'Start of the alt text of the step panel image.',
      translate: false,
    },
    'steps.parts': {
      text: '{done} of {parts} parts',
      note: 'Under the running Review step of the step panel when the review is split into parts.',
      translate: false,
    },
    'steps.findings': {
      text: '{count, plural, one {# finding} other {# findings}}',
      note: 'Under the running Verify step of the step panel: findings being verified.',
      translate: false,
    },
    'steps.state.done': {
      text: 'done',
      note: 'State of a step in the step panel alt text.',
      translate: false,
    },
    'steps.state.running': {
      text: 'running',
      note: 'State of a step in the step panel alt text.',
      translate: false,
    },
    'steps.state.pending': {
      text: 'to do',
      note: 'State of a step in the step panel alt text.',
      translate: false,
    },
    'steps.state.failed': {
      text: 'failed',
      note: 'State of a step in the step panel alt text.',
      translate: false,
    },
    'steps.state.canceled': {
      text: 'canceled',
      note: 'State of a step in the step panel alt text.',
      translate: false,
    },
    'steps.state.skipped': {
      text: 'skipped',
      note: 'State of a step in the step panel alt text.',
      translate: false,
    },
    'details.findingsIn': {
      text: '{counts} in {files, plural, one {# file} other {# files}}',
      note: 'Summary line of the collapsed list of findings by file; {counts} such as "4 findings, 2 suggestions".',
    },
    'details.settings': {
      text: 'Settings: my review preferences, auto-approve rules',
      note: 'Summary line of the collapsed block with the less used settings buttons of a review summary.',
    },
    'human.col.file': { text: 'File', note: 'Header of the reading order table.' },
    'human.col.lines': { text: 'Lines', note: 'Header of the reading order table.' },
    'human.col.hint': {
      text: 'How',
      note: 'Header of the reading order table: how closely to read.',
    },
    'chip.bannerHidden': {
      text: 'Suggestion hidden',
      note: 'State chip that replaces the auto-approve suggestion after a maintainer hid it.',
    },
    'chip.autoApproveOn': {
      text: 'Auto-approve on',
      note: 'State chip that replaces the auto-approve suggestion once auto-approve was set up.',
    },
    'chip.revoked': {
      text: 'Approval revoked {time}',
      note: 'State chip of the approval comment after the approval was taken back; {time} such as "14:02 UTC".',
    },
    'release.beforeMergeClear': {
      text: 'Before you merge: all checks pass',
      note: 'Summary line of the collapsed "Before you merge" list when nothing needs attention.',
    },
    'progress.done': {
      text: '✅ The automatic review has finished; see its summary.',
      note: 'Replaces the progress note when the forge cannot delete it.',
    },
    'progress.failed': {
      text: '**The automatic review of this merge request could not finish.** Mention {bot} in a comment to try again.',
      note: 'Replaces the progress note when the review fails. {bot} is the bot\'s @mention or "Holtkeeper".',
    },
    'title.review': {
      text: 'Review of `{head}`: {counts}',
      note: 'Bold title of every review summary. {head} is a short commit hash, {counts} the counts below.',
      translate: false,
    },
    'title.findings': {
      text: '{count, plural, one {# finding} other {# findings}}',
      note: 'Count in the summary title: Must fix and Should fix findings.',
      translate: false,
    },
    'title.suggestions': {
      text: '{count, plural, one {# suggestion} other {# suggestions}}',
      note: 'Count in the summary title: optional remarks.',
      translate: false,
    },
    'title.none': {
      text: 'no findings',
      note: 'The summary title when nothing was posted.',
      translate: false,
    },
    'title.skipped': {
      text: 'not reviewed',
      note: 'The summary title when the review was skipped.',
      translate: false,
    },
    'label.mustFix': {
      text: 'Must fix',
      note: 'Severity label of critical and major findings and its counter.',
      translate: false,
    },
    'label.shouldFix': {
      text: 'Should fix',
      note: 'Severity label of minor findings and its counter.',
      translate: false,
    },
    'label.suggestion': {
      text: 'Suggestion',
      note: 'Severity label of optional remarks.',
      translate: false,
    },
    'label.suggestions': {
      text: 'Suggestions',
      note: 'Counter card of the summary: how many optional remarks.',
      translate: false,
    },
    'label.imagesChecked': {
      text: 'Images checked',
      note: 'Counter of the summary: images the review checked.',
      translate: false,
    },
    'scope.effort': {
      text: 'Review effort: {effort}/5.',
      note: 'How hard the change is for a person to review, from 1 to 5.',
    },
    'scope.time': {
      text: 'Estimated review time: {time}.',
      note: '{time} is a duration such as "~45 min".',
    },
    'scope.timeWhole': {
      text: 'Estimated review time of the whole merge request: {time}.',
      note: 'Incremental reviews: the estimate still covers the whole merge request, not only the new commits. {time} is a duration such as "~45 min".',
    },
    'duration.minutes': {
      text: '~{minutes} min',
      note: 'Approximate duration under an hour; keep it short.',
    },
    'duration.hours': { text: '~{hours} h', note: 'Approximate duration in whole hours.' },
    'duration.hoursMinutes': {
      text: '~{hours} h {minutes} min',
      note: 'Approximate duration in hours and minutes.',
    },
    'threads.earlier': {
      text: 'Earlier threads: {resolved} resolved, {open} still open.',
      note: 'Review comments from earlier runs; {open} counts the ones that still apply.',
    },
    'details.findings': {
      text: '{count, plural, one {# finding} other {# findings}} in {files, plural, one {# file} other {# files}}',
      note: 'Summary line of the collapsed list of findings by file.',
    },
    'details.line': {
      text: 'line {line}',
      note: 'Where a finding sits, in the list of findings by file.',
    },
    'details.image': {
      text: 'image',
      note: 'Where an image finding sits, in the list of findings by file: on the image itself.',
    },
    'details.more': {
      text: 'More',
      note: 'Summary line of the collapsed rest of a long verdict.',
    },
    'details.cost': {
      text: 'Cost: {time}, ${cost}',
      note: 'Summary line of the collapsed review cost.',
    },
    'details.images': {
      text: 'Images: {count, plural, one {# more image} other {# more images}}',
      note: 'Summary line of the collapsed list of images that got no comment of their own.',
    },
    'details.rules': {
      text: 'Rules used: {names}',
      note: 'Summary line of the collapsed rules list.',
    },
    'details.rulesMore': {
      text: '{names} + {count} more',
      note: 'Rule file names in details.rules when there are more than two.',
    },
    'details.notReviewed': {
      text: 'Not reviewed: {items}',
      note: 'Summary line of the collapsed list of what was not reviewed.',
    },
    'details.files': {
      text: '{count, plural, one {# file} other {# files}}',
      note: 'Count in details.notReviewed.',
    },
    'details.below': {
      text: '{count, plural, one {# finding} other {# findings}} below the threshold',
      note: 'Count in details.notReviewed.',
    },
    'details.overLimit': {
      text: '{count, plural, one {# finding} other {# findings}} over the limit',
      note: 'Count in details.notReviewed.',
    },
    'details.checks': {
      text: '{count, plural, one {# check} other {# checks}} failed',
      note: 'Count in details.notReviewed.',
    },
    'details.rejected': {
      text: '{count, plural, one {# comment} other {# comments}} rejected',
      note: 'Count in details.notReviewed.',
    },
    'details.human': {
      text: 'Where the time goes, read in this order',
      note: 'Summary line of the collapsed human review summary.',
    },
    'details.walkthrough': {
      text: 'Walkthrough',
      note: 'Heading inside the collapsed Details section.',
    },
    'notReviewed.ignored': { text: 'ignored path', note: 'Why a file was not reviewed.' },
    'notReviewed.binary': { text: 'binary', note: 'Why a file was not reviewed.' },
    'notReviewed.collapsed': {
      text: 'diff too large for the forge',
      note: 'Why a file was not reviewed.',
    },
    'notReviewed.deleted': { text: 'deleted', note: 'Why a file was not reviewed.' },
    'notReviewed.unchanged': {
      text: 'no new lines to review',
      note: 'Why a file was not reviewed.',
    },
    'notReviewed.tooLarge': {
      text: 'merge request over the size limit',
      note: 'Why a file was not reviewed.',
    },
    'notReviewed.belowSeverity': {
      text: '{count, plural, one {# finding} other {# findings}} below the severity threshold',
    },
    'notReviewed.overLimit': {
      text: '{count, plural, one {# finding} other {# findings}} over the comment limit',
    },
    'notReviewed.checkFailed': {
      text: 'check {name} failed: {error}',
      note: '{name} is a check such as "secrets"; {error} stays in English.',
    },
    'notReviewed.rejected': {
      text: '{count, plural, one {# comment} other {# comments}} the forge rejected',
    },
    'summary.tooLarge': {
      text: 'The diff has {lines} changed lines, more than the limit of {limit}; it was not reviewed. Split the merge request or review it with `/holtkeeper review maxDiffLines=<n>`.',
    },
    'summary.nothingNew': { text: 'Nothing new to review.' },
    'summary.cost': {
      text: 'The review took {time} and cost ${cost}.',
      note: '{time} is a duration such as "~8 min"; {cost} is a USD amount such as 1.84, keep the $ sign before it.',
    },
    'rules.targetBranch': {
      text: 'changed in this merge request, the target branch version was used',
      note: 'After a REVIEW.md the merge request changes.',
    },
    'rules.skipped': {
      text: 'skipped: {reason}',
      note: 'After an included rules file that could not be read; {reason} stays in English, e.g. "missing" or "no access".',
    },
    'rules.kind.review': {
      text: 'repository',
      note: 'Kind of a rules file: the REVIEW.md committed to the repository.',
    },
    'rules.kind.virtual': {
      text: 'virtual, edited in Holtkeeper',
      note: 'Kind of a rules file: the REVIEW.md kept in Holtkeeper.',
    },
    'rules.kind.nested': {
      text: 'nested, for touched files',
      note: 'Kind of a rules file: a REVIEW.md of a folder the merge request touches.',
    },
    'rules.kind.context': {
      text: 'context',
      note: 'Kind of a rules file: AGENTS.md, CLAUDE.md, editor rules.',
    },
    'rules.kind.include': {
      text: 'included',
      note: 'Kind of a rules source: a file the rules page includes.',
    },
    'rules.kind.linked': {
      text: 'from another repository',
      note: 'Kind of a rules source read from another repository.',
    },
    'rules.linked': {
      text: 'Linked:',
      note: 'Before the label of a linked rules file.',
    },
    'rules.count': {
      text: '{count, plural, one {# rule} other {# rules}}',
      note: 'Rule count of a rules file.',
    },
    'rules.noneTitle': {
      text: 'No review rules for this repository',
      note: 'Bold heading of the callout shown instead of the rules list when no review rule was read.',
    },
    'rules.noneBody': {
      text: 'Holtkeeper reviewed with general practices and {files} only. Add a `REVIEW.md` to the repository, or write one in Holtkeeper without a commit.',
      note: 'Under rules.noneTitle. {files} lists the context files used, e.g. `AGENTS.md`.',
    },
    'rules.noneBodyBare': {
      text: 'Holtkeeper reviewed with general practices only. Add a `REVIEW.md` to the repository, or write one in Holtkeeper without a commit.',
      note: 'Under rules.noneTitle when no context file was used either.',
    },
    'finding.rule': {
      text: 'Rule',
      note: 'Label before the REVIEW.md rule a comment applies.',
    },
    'finding.dismiss': {
      text: 'Not relevant, dismiss',
      note: 'Link text of the Dismiss button under a finding.',
      translate: false,
    },
    'finding.dismissHint': {
      text: 'Resolves the thread and suggests a REVIEW.md change to maintainers.',
      note: 'Next to the Not relevant, dismiss button.',
    },
    'finding.dismissNote': {
      text: "Want to explain why? Reply in this thread: Holtkeeper won't answer here, so the thread stays yours, but your words are used when it suggests REVIEW.md changes. Need the bot? Mention {bot}.",
      note: 'Under the Dismiss button; {bot} is the bot mention such as @holtkeeper-bot.',
    },
    'finding.dismissed': {
      text: 'Dismissed via link. A suggestion to adjust {rule} is waiting for maintainers.',
      note: 'Replaces a dismissed finding. {rule} links the REVIEW.md (and section) the suggestion is for.',
    },
    'finding.viewSuggestions': {
      text: 'View suggestions',
      note: 'Link to the REVIEW.md suggestions of the repository.',
      translate: false,
    },
    'finding.waitingFor': {
      text: '{count} waiting · {matching} for {file}',
      note: 'Count on the View suggestions button of a dismissed finding: open suggestions, those for its REVIEW.md.',
      translate: false,
    },
    'finding.waiting': {
      text: '{count} waiting',
      note: 'Count on the View suggestions button: open REVIEW.md suggestions.',
      translate: false,
    },
    'finding.fixedIn': {
      text: 'Fixed in `{head}`',
      note: 'Replaces the buttons of a finding comment once a later push fixed it; {head} is a short commit sha.',
    },
    'off.repository': {
      text: 'Automatic review is off for this repository.',
      note: 'Bold first line of the off note.',
    },
    'off.personal': {
      text: 'Automatic review is off for your merge requests',
      note: 'Bold first line of the off note when the author turned automatic review off; off.personalReason follows.',
    },
    'off.personalReason': { text: '(your preference).', note: 'After off.personal.' },
    'off.mergeRequest': {
      text: 'Automatic review is off for this merge request.',
      note: 'Bold first line of the off note.',
    },
    'off.reason': { text: 'Reason: {reason}', note: '{reason} is written by a person.' },
    'off.howTo': {
      text: 'Anyone can start one:',
      note: 'After the bold line of the off note, before the Start review button.',
    },
    'off.orWrite': {
      text: 'or write {command} in a comment',
      note: 'Next to the Start review button. {command} is a code span such as `@bot review`.',
    },
    'off.resumed': {
      text: '**Automatic review is on again for this merge request.** New commits start a review.',
      note: 'Replaces the off note after someone turned automatic review back on.',
    },
    'off.howToNoButton': {
      text: 'Anyone can start one: write {command} in a comment.',
      note: 'Off note without buttons. {command} is a code span such as `@bot review`.',
    },
    'started.button': {
      text: '**Review started at {time}** from the button in this comment. Findings appear as threads on the diff.',
      note: '{time} is a time of day such as "14:02 UTC".',
    },
    'started.by': {
      text: '**Review requested by {user} at {time}.** Findings appear as threads on the diff.',
      note: '{user} is a username such as @jane; {time} a time of day such as "14:02 UTC".',
    },
    'started.done': {
      text: '**Review finished at {time}.** Its findings are threads on the diff and the summary is posted.',
      note: 'Replaces the started line once the requested review ended; {time} is a time of day such as "14:02 UTC".',
    },
    'started.failed': {
      text: '**The review could not finish ({time}).** Start review tries again.',
      note: 'Replaces the started line when the requested review failed; {time} is a time of day.',
    },
    'started.canceled': {
      text: '**The review was stopped at {time}.** Start review runs it again.',
      note: 'Replaces the started line when the requested review was canceled; {time} is a time of day.',
    },
    'started.cancelHint': {
      text: "Stops the agents now; new commits won't start a review until auto-review is turned back on.",
      note: 'Next to the Cancel review button, inside its image.',
    },
    'canceled.link': {
      text: "**Review canceled at {time} via link.** New commits won't start a review here until auto-review is turned back on.",
      note: '{time} is a time of day such as "14:02 UTC".',
    },
    'requested.footer': {
      text: 'Automatic review is off here: mention {bot} again to review new commits.',
      note: 'Alt text of the "Auto-review off here" chip in the summary of a review someone asked for; {bot} is the bot mention.',
    },
    'request.capped': {
      text: 'This merge request already had {count} requested reviews in the last 24 hours; ask again later.',
      note: 'Reply when someone asks for too many reviews.',
    },
    'button.startReview': { text: 'Start review', note: 'Button label.', translate: false },
    'button.cancelReview': {
      text: 'Cancel review, no auto-review for this MR',
      note: 'Button label: stops a running review and turns automatic review off for this merge request.',
      translate: false,
    },
    'button.noAutoReview': {
      text: 'No auto-review for this MR',
      note: 'Button label: turns automatic review off for this merge request.',
      translate: false,
    },
    'button.editReview': { text: 'Edit REVIEW.md', note: 'Button label.', translate: false },
    'button.repoSettings': { text: 'Repository settings', note: 'Button label.', translate: false },
    'button.myPreferences': {
      text: 'My review preferences',
      note: 'Button label.',
      translate: false,
    },
    'button.liveProgress': {
      text: 'Live progress',
      note: 'Button label; only drawn for notes posted by older versions.',
      translate: false,
    },
    'button.autoReviewOff': {
      text: 'Auto-review off for this MR',
      note: 'State chip that replaces the No auto-review button once it was used.',
      translate: false,
    },
    'button.turnBackOn': {
      text: 'Turn back on',
      note: 'Button label: turns automatic review back on for this merge request.',
      translate: false,
    },
    'button.autoReviewOffHere': {
      text: 'Auto-review off here',
      note: 'State chip of a requested review while automatic review is off.',
      translate: false,
    },
    'live.alt': {
      text: 'Live status: {state}',
      note: 'Alt text of the live review status image; {state} such as "done, 4 findings".',
      translate: false,
    },
    'button.changePreference': {
      text: 'Change my preference',
      note: 'Button label.',
      translate: false,
    },
    'button.writeReview': {
      text: 'Write REVIEW.md in Holtkeeper',
      note: 'Button label.',
      translate: false,
    },
    'button.howToWrite': {
      text: 'How to write one',
      note: 'Button label: opens the guide to review rules.',
      translate: false,
    },
    'button.imageSettings': {
      text: 'Image check settings',
      note: 'Button label.',
      translate: false,
    },
    'button.connectMcp': { text: 'Connect MCP', note: 'Button label.', translate: false },
    'mcp.promoLead': {
      text: 'Your coding agent can ask Holtkeeper too.',
      note: 'Bold first sentence of the MCP banner.',
    },
    'mcp.promoBody': {
      text: "Connect the MCP server and Claude Code, Cursor or Copilot get your organization's packages, their docs and usage, and vulnerability data while you write code.",
      note: 'After mcp.promoLead.',
    },
    'mcp.statsTitle': {
      text: 'This review asked Holtkeeper {count, plural, one {# time} other {# times}}. Your coding agent can too.',
      note: 'Heading of the MCP suggestion when the review agents called public MCP tools at least 3 times.',
    },
    'mcp.statsBody': {
      text: 'While reviewing, the agents used the same MCP tools you can connect to Claude Code, Cursor or Copilot:',
      note: 'After mcp.statsTitle, before the list of tools with call counts.',
    },
    'mcp.example': {
      text: 'For example: {example}',
      note: '{example} is written by the model in English.',
    },
    'button.setupMcp': {
      text: 'Set up MCP in 2 minutes',
      note: 'Link of the MCP suggestion.',
      translate: false,
    },
    'mcp.compact': {
      text: 'Holtkeeper can answer your coding agent too: packages, docs, usage, vulnerabilities.',
      note: 'One-line suggestion under the review started note.',
    },
    'human.time': {
      text: '~{minutes} min to review',
      note: 'Estimated time a person needs to review the merge request; top of the first review message and its badge.',
      translate: false,
    },
    'human.linesToRead': {
      text: '{lines, plural, one {# line} other {# lines}} to read in {files, plural, one {# file} other {# files}}',
      note: 'Under the review time.',
    },
    'human.linesLeftOut': {
      text: '{lines, plural, one {# line} other {# lines}} left out: {what}',
      note: '{what} lists kinds of files such as "lockfile, snapshots".',
    },
    'human.whatItDoes': {
      text: 'What this MR does',
      note: 'Heading of the human review summary.',
    },
    'human.whereTimeGoes': {
      text: 'Where the time goes',
      note: 'Heading: review time split by kind of file.',
    },
    'human.areaTime': {
      text: '{minutes} min · {files, plural, one {# file} other {# files}}',
      note: 'Time spent on one kind of file.',
    },
    'human.readOrder': {
      text: 'Read in this order',
      note: 'Heading of the reading order table.',
    },
    'human.group': {
      text: '{label} ({count, plural, one {# file} other {# files}})',
      note: 'A row of the reading order that groups files of one kind, e.g. "Tests (3 files)".',
    },
    'human.and': {
      text: '{first} and {second}',
      note: 'Joins two groups of one reading order row.',
    },
    'human.worthLook': {
      text: 'Worth a human look',
      note: 'Heading of a short list.',
    },
    'human.outsideCode': {
      text: 'Changes outside code',
      note: 'Heading: dependencies, environment variables, migrations, public API.',
    },
    'human.howEstimate': {
      text: 'How the estimate is made',
      note: 'Collapsed section title.',
    },
    'human.howEstimateBody': {
      text: 'Lines a person has to read (generated files, lockfiles and snapshots left out), how many places they are spread over, and new files versus edits. Calibrated on how long reviews in this repository took, once there are enough of them. Bands: {quick} under 10 min, {medium} 10–30, {long} 30–60, {split} over 60.',
      note: 'Body of the collapsed "How the estimate is made". {quick}, {medium}, {long} and {split} are the English band names.',
    },
    'band.quick': { text: 'Quick', note: 'Review time band, under 10 minutes.', translate: false },
    'band.medium': {
      text: 'Medium',
      note: 'Review time band, 10 to 30 minutes.',
      translate: false,
    },
    'band.long': { text: 'Long', note: 'Review time band, 30 to 60 minutes.', translate: false },
    'band.split': { text: 'Split it', note: 'Review time band over 60 minutes.', translate: false },
    'hint.lookClosely': {
      text: 'look closely',
      note: 'How to read a file of the reading order.',
    },
    'hint.newCode': {
      text: 'new code',
      note: 'How to read a file of the reading order.',
    },
    'hint.skim': {
      text: 'skim',
      note: 'How to read a file of the reading order.',
    },
    'why.new': {
      text: 'new',
      note: 'Reason of a reading order row when the agent gave none: a new file.',
    },
    'why.deleted': { text: 'deleted', note: 'Reason of a reading order row: a deleted file.' },
    'why.styles': { text: 'styles', note: 'Reason of a reading order row: style sheets.' },
    'why.docs': { text: 'docs', note: 'Reason of a reading order row: documentation.' },
    'area.code': { text: 'Code', note: 'Kind of changed file.' },
    'area.tests': { text: 'Tests', note: 'Kind of changed file.' },
    'area.config': { text: 'Config, deps', note: 'Kind of changed file.' },
    'area.styles': { text: 'Styles', note: 'Kind of changed file.' },
    'area.docs': { text: 'Docs', note: 'Kind of changed file.' },
    'leftOut.lockfile': { text: 'lockfile', note: 'Kind of file a person does not read.' },
    'leftOut.snapshots': { text: 'snapshots', note: 'Kind of file a person does not read.' },
    'leftOut.generated': { text: 'generated code', note: 'Kind of file a person does not read.' },
    'leftOut.vendored': { text: 'vendored code', note: 'Kind of file a person does not read.' },
    'leftOut.binary': { text: 'binary files', note: 'Kind of file a person does not read.' },
    'action.pending': {
      text: 'Working…',
      note: 'Large headline of the page an action link opens, while the action is sent.',
    },
    'action.hint': {
      text: 'Click anywhere to close this tab',
      note: 'Under the result on the action page.',
    },
    'action.review.done': {
      text: 'Review started',
      note: 'Large headline of the action page once a Start review link queued a review.',
    },
    'action.review.doneDetail': {
      text: 'Findings appear as threads on the diff.',
      note: 'Under action.review.done.',
    },
    'action.review.already': {
      text: 'A review is already running',
      note: 'Headline when Start review found a review queued or running.',
    },
    'action.dismiss.done': {
      text: 'Finding dismissed',
      note: 'Headline of the action page after Not relevant, dismiss.',
    },
    'action.dismiss.doneDetail': {
      text: 'A REVIEW.md suggestion is waiting for maintainers.',
      note: 'Under action.dismiss.done.',
    },
    'action.dismiss.already': {
      text: 'Already dismissed',
      note: 'Headline when the finding had been dismissed before.',
    },
    'action.cancel.done': {
      text: 'Auto-review off for this MR',
      note: 'Headline after No auto-review for this MR.',
    },
    'action.cancel.doneDetail': {
      text: "New commits won't start a review. Turn back on brings it back.",
      note: 'Under action.cancel.done and action.stop.done.',
    },
    'action.cancel.already': {
      text: 'Auto-review was already off',
      note: 'Headline when automatic review had been turned off before.',
    },
    'action.stop.done': {
      text: 'Review canceled',
      note: 'Headline after Cancel review, no auto-review for this MR.',
    },
    'action.stop.already': {
      text: 'Nothing left to cancel',
      note: 'Headline when no review was running and automatic review was already off.',
    },
    'action.resume.done': {
      text: 'Auto-review back on',
      note: 'Headline after Turn back on.',
    },
    'action.resume.doneDetail': {
      text: 'New commits start a review again.',
      note: 'Under action.resume.done.',
    },
    'action.resume.already': {
      text: 'Auto-review was already on',
      note: 'Headline when automatic review had not been turned off.',
    },
    'action.unapprove.done': {
      text: 'Approval revoked',
      note: 'Headline after Revoke approval.',
    },
    'action.unapprove.already': {
      text: 'Nothing to revoke',
      note: 'Headline when Holtkeeper had not approved the merge request.',
    },
    'action.hideBanner.done': {
      text: 'Suggestion hidden',
      note: 'Headline after hiding the auto-approve banner.',
    },
    'action.hideBanner.doneDetail': {
      text: 'Release MRs of this repository will not show it again.',
      note: 'Under action.hideBanner.done.',
    },
    'action.hideBanner.already': {
      text: 'Already hidden',
      note: 'Headline when the banner had been hidden before.',
    },
    'action.failed': {
      text: 'Something went wrong',
      note: 'Headline of the action page when the action failed.',
    },
    'action.failedDetail': {
      text: 'Nothing was changed. Try the button again in a minute.',
      note: 'Under action.failed.',
    },
    'action.back': { text: 'Back to the merge request', note: 'Link on the action page.' },
    'release.badge.label': {
      text: 'Suggested',
      note: 'Release overview badge: word before the suggested version, e.g. "Suggested 2.14.0".',
      translate: false,
    },
    'release.badge.counts': {
      text: '{mergeRequests, plural, one {# MR} other {# MRs}} · {tasks, plural, one {# task} other {# tasks}}',
      note: 'Release overview badge: merge requests and tracker tasks inside the release.',
      translate: false,
    },
    'release.badge.allReviewed': {
      text: 'all reviewed ✓',
      note: 'Release overview badge: every merge request inside was reviewed by Holtkeeper.',
      translate: false,
    },
    'release.badge.someReviewed': {
      text: '{reviewed} of {total} reviewed',
      note: 'Release overview badge: how many merge requests inside Holtkeeper reviewed.',
      translate: false,
    },
    'release.since': {
      text: 'since {tag} ({days} days)',
      note: 'Release overview: the last version tag and how long ago it was made.',
    },
    'release.firstRelease': {
      text: 'first release',
      note: 'Release overview: the repository has no version tag yet.',
    },
    'release.pipeline.success': { text: 'pipeline passed', note: 'Release overview line.' },
    'release.pipeline.failed': { text: 'pipeline failed', note: 'Release overview line.' },
    'release.pipeline.running': { text: 'pipeline running', note: 'Release overview line.' },
    'release.pipeline.none': { text: 'no pipeline', note: 'Release overview line.' },
    'release.bump.major': {
      text: 'Major bump: {breaking, plural, one {# breaking change} other {# breaking changes}}, {features, plural, one {# feature} other {# features}}, {fixes, plural, one {# fix} other {# fixes}}. The version is yours to pick.',
      note: 'Why the suggested version: a breaking change.',
    },
    'release.bump.minor': {
      text: 'Minor bump: {features, plural, one {# feature} other {# features}}, {fixes, plural, one {# fix} other {# fixes}}, no breaking changes. The version is yours to pick.',
      note: 'Why the suggested version: a feature and no breaking change.',
    },
    'release.bump.patch': {
      text: 'Patch bump: {fixes, plural, one {# fix} other {# fixes}}, {internal, plural, one {# other change} other {# other changes}}, no features. The version is yours to pick.',
      note: 'Why the suggested version: no feature and no breaking change.',
    },
    'release.createTag': {
      text: 'Create tag {tag}',
      note: "Button that opens the forge's new-tag form; {tag} is a tag name such as v2.14.0.",
      translate: false,
    },
    'release.createTagHint': {
      text: "Opens GitLab's new-tag form with the name and the branch {branch} filled in.",
      note: 'Next to the Create tag button, inside its image; {branch} is a branch name such as main.',
    },
    'release.tasksSummary': {
      text: '{features, plural, one {# feature} other {# features}}, {fixes, plural, one {# fix} other {# fixes}}, {internal} internal',
      note: 'Summary line of the collapsed list of tasks and merge requests.',
    },
    'release.migrationTables': {
      text: 'Migration {name} adds {tables}',
      note: 'Changes outside code; {tables} lists table names.',
    },
    'release.apiChange': {
      text: 'Package API: {change}',
      note: 'Changes outside code; {change} is a change of a package export other repositories import, such as added `makeWidget` in `@acme/widgets`.',
    },
    'release.forUsers': {
      text: 'What changes for users',
      note: 'Release overview heading.',
    },
    'release.tasks': {
      text: 'Tasks and merge requests',
      note: 'Release overview heading.',
    },
    'release.group.features': {
      text: 'Features',
      note: 'Group of merge requests.',
    },
    'release.group.fixes': { text: 'Fixes', note: 'Group of merge requests.' },
    'release.group.internal': {
      text: 'Internal',
      note: 'Group of merge requests.',
    },
    'release.noTask': {
      text: 'no task',
      note: 'Release table: the merge request names no tracker task.',
    },
    'release.breaking': {
      text: 'breaking',
      note: 'Marks a breaking change in the release table.',
    },
    'release.noMergeRequests': {
      text: 'No merged merge requests were found between {source} and {target}.',
      note: 'Release overview when nothing could be matched.',
    },
    'release.capped': {
      text: 'Only the newest {count} commits were read.',
      note: 'Release overview: the release is too long to read whole.',
    },
    'release.outsideCode': {
      text: 'Changes outside code',
      note: 'Release overview heading.',
    },
    'release.dependencyUpdated': {
      text: 'Dependency updated: {name} {from} → {to}',
      note: 'Changes outside code.',
    },
    'release.dependencyAdded': {
      text: 'Dependency added: {name} {to}',
      note: 'Changes outside code.',
    },
    'release.dependencyRemoved': {
      text: 'Dependency removed: {name}',
      note: 'Changes outside code.',
    },
    'release.envVar': {
      text: 'New env variable {name}, default {value}',
      note: 'Changes outside code; {value} is the value from the example file.',
    },
    'release.envVarBare': { text: 'New env variable {name}', note: 'Changes outside code.' },
    'release.migration': { text: 'Migration {path}', note: 'Changes outside code.' },
    'release.nothingOutside': {
      text: 'Nothing found outside code: no dependency, env variable, migration or public API changes.',
      note: 'Changes outside code when there are none.',
    },
    'release.beforeMerge': {
      text: 'Before you merge',
      note: 'Release overview heading.',
    },
    'release.reviewedAll': {
      text: 'All {count, plural, one {# MR was} other {# MRs were}} reviewed by Holtkeeper; {findings, plural, one {# open finding} other {# open findings}}',
      note: 'Before you merge.',
    },
    'release.reviewedSome': {
      text: '{reviewed} of {count, plural, one {# MR} other {# MRs}} reviewed by Holtkeeper ({missing} not); {findings, plural, one {# open finding} other {# open findings}}',
      note: 'Before you merge; {missing} lists merge request references.',
    },
    'release.vulnerabilitiesNone': {
      text: 'No critical vulnerabilities in the repository',
      note: 'Before you merge.',
    },
    'release.vulnerabilitiesSome': {
      text: '{count, plural, one {# critical vulnerability} other {# critical vulnerabilities}} open in the repository',
      note: 'Before you merge.',
    },
    'release.vulnerabilitiesUnknown': {
      text: 'Critical vulnerabilities unknown: the repository has no recent audit',
      note: 'Before you merge.',
    },
    'release.blockedPaths': {
      text: 'Touches protected paths, so it cannot be approved automatically: {paths}',
      note: 'Before you merge; {paths} lists file paths.',
    },
    'release.setEnv': {
      text: 'Set {name} in production if {value} is not right',
      note: 'Before you merge, for a new env variable with a default.',
    },
    'release.setEnvBare': { text: 'Set {name} in production', note: 'Before you merge.' },
    'release.draftNotes': {
      text: 'Draft release notes',
      note: 'Collapsed block title.',
    },
    'release.draftNotesHint': {
      text: 'Copy the block into the changelog.',
      note: 'First line inside the collapsed release notes.',
    },
    'approve.lead': {
      text: 'Approved automatically',
      note: 'Bold start of the auto-approval note; approve.byRule follows.',
    },
    'approve.byRule': {
      text: 'by the rule “{rule}” in {file}',
      note: 'After approve.lead. {file} links the approval rules file.',
    },
    'approve.virtual': {
      text: 'virtual',
      note: 'After APPROVALS.md when the file lives only in Holtkeeper.',
    },
    'approve.releaseRule': {
      text: 'Release MRs',
      note: 'Name of the built-in release rule.',
      translate: false,
    },
    'approve.condition.release': {
      text: 'Release MR: {source} → {target}',
      note: 'A condition that held for the approval.',
    },
    'approve.condition.pipeline': { text: 'Pipeline passed', note: 'A condition that held.' },
    'approve.condition.reviewed': {
      text: '{count, plural, =1 {The MR inside was reviewed} other {All # MRs inside were reviewed}}, {findings, plural, one {# open finding} other {# open findings}}',
      note: 'A condition that held.',
    },
    'approve.condition.findings': {
      text: 'No open review findings',
      note: 'A condition that held.',
    },
    'approve.condition.vulnerabilities': {
      text: 'No critical vulnerabilities',
      note: 'A condition that held.',
    },
    'approve.condition.paths': {
      text: 'No changes in protected paths (CI, auth, CODEOWNERS)',
      note: 'A condition that held.',
    },
    'approve.condition.hours': {
      text: 'Inside the approval hours',
      note: 'A condition that held.',
    },
    'approve.condition.reviewClean': {
      text: 'Reviewed by Holtkeeper with no open findings',
      note: 'A condition that held for a rule approval.',
    },
    'approve.condition.notBot': {
      text: 'Opened by a person, not a bot',
      note: 'A condition that held for a rule approval.',
    },
    'approve.condition.rule': {
      text: 'Matches the rule: {reason}',
      note: 'A condition that held; {reason} is written by the model.',
    },
    'approve.footer': {
      text: "The approval counts toward the project's approval rules. Merging is still up to you.",
      note: 'Last line of the approval comment.',
    },
    'approve.revokedPush': {
      text: 'Approval revoked at {time}: new commits arrived after it. Holtkeeper checks again after the next review.',
      note: 'Replaces the approval comment after a push.',
    },
    'approve.revokedLink': {
      text: 'Approval revoked at {time} from the link in this comment.',
      note: 'Replaces the approval comment after someone revoked it.',
    },
    'button.autoApproveRules': {
      text: 'Auto-approve rules',
      note: 'Button label; only drawn for notes posted by older versions.',
      translate: false,
    },
    'button.hideBanner': {
      text: 'Hide',
      note: 'Button label; only drawn for notes posted by older versions.',
      translate: false,
    },
    'button.revokeApproval': {
      text: 'Revoke approval',
      note: 'Button under the approval comment.',
      translate: false,
    },
    'button.editApprovalRules': {
      text: 'Edit approval rules',
      note: 'Button that opens the Auto-approve tab of the repository.',
      translate: false,
    },
    'button.setUpAutoApprove': {
      text: 'Set up auto-approve',
      note: 'Button of the auto-approve banner on release merge requests.',
      translate: false,
    },
    'banner.autoApproveLead': {
      text: 'Release MRs here could be approved automatically.',
      note: 'Bold first sentence of the auto-approve banner.',
    },
    'banner.autoApprove': {
      text: 'Every MR in this release was already reviewed, the pipeline passed and nothing touches protected paths. A maintainer can turn on auto-approve for release MRs, and for other MRs that match simple rules, such as dependency-only updates.',
      note: 'After banner.autoApproveLead.',
    },
    'banner.hidden': {
      text: '**The auto-approve suggestion is hidden for this repository.** It can be set up any time on the Auto-approve tab.',
      note: 'Replaces the auto-approve banner after a maintainer hid it.',
    },
    'banner.setUp': {
      text: '**Auto-approve is on for this repository.**',
      note: 'Replaces the auto-approve banner once auto-approve was set up.',
    },
    'thread.resolved': {
      text: 'Resolved at `{head}`: {note}',
      note: 'Reply that closes a fixed review comment; {note} is written by the model.',
    },
    'thread.stillApplies': {
      text: 'Still applies at `{head}`: {note}',
      note: 'Reply to a review comment that is still relevant; {note} is written by the model.',
    },
    'assets.size': { text: 'Size', note: 'Column of the image finding table.', translate: false },
    'assets.dimensions': {
      text: 'Dimensions',
      note: 'Column of the image finding table.',
      translate: false,
    },
    'assets.format': {
      text: 'Format',
      note: 'Column of the image finding table.',
      translate: false,
    },
    'assets.measured': {
      text: '**This {format} image is {size} at {dimensions}.**',
      note: 'First sentence of an image finding. {format} such as "PNG", {size} such as "1.8 MB", {dimensions} such as "3200×1200".',
    },
    'assets.measuredSize': {
      text: '**This {format} image is {size}.**',
      note: 'First sentence of an image finding when its dimensions are unknown.',
    },
    'assets.oversized': {
      text: 'It is above the limit of {limit}.',
      note: 'Image finding, after the measured sentence. {limit} such as "1000 kB".',
    },
    'assets.dimensionsTooLarge': {
      text: 'It is larger than the limit of {limit} px on its longest side.',
      note: 'Image finding, after the measured sentence.',
    },
    'assets.legacyFormat': {
      text: 'A modern format such as {suggested} is usually much smaller.',
      note: 'Image finding, after the measured sentence. {suggested} such as "WebP".',
    },
    'assets.couldBeSvg': {
      text: 'It has few colors and could be an SVG.',
      note: 'Image finding, after the measured sentence.',
    },
    'assets.limitSize': {
      text: 'The limit is {size}.',
      note: 'Image finding, after the measured sentence. {size} such as "500 kB".',
    },
    'assets.limitDimensions': {
      text: 'The limit is {dimensions} px on its longest side.',
      note: 'Image finding, after the measured sentence.',
    },
    'assets.limitBoth': {
      text: 'The limits are {size} and {dimensions} px on its longest side.',
      note: 'Image finding, after the measured sentence.',
    },
    'assets.fixScaleFormat': {
      text: 'Scaling it to {dimensions} and saving it as {format} would likely bring it to about {size}.',
      note: 'Image finding: the recommendation. {dimensions} such as "1600×600", {format} such as "WebP".',
    },
    'assets.fixScale': {
      text: 'Scaling it to {dimensions} would likely bring it to about {size}.',
      note: 'Image finding: the recommendation.',
    },
    'assets.fixFormat': {
      text: 'Saving it as {format} would likely bring it to about {size}.',
      note: 'Image finding: the recommendation.',
    },
    'assets.saving': {
      text: 'Saving it as suggested would likely bring it to about {size}.',
      note: 'After an image finding sentence when a saving can be estimated.',
    },
    'assets.also': {
      text: '{path} ({detail}, flat colors) could be an SVG.',
      note: 'Extra line of an image finding for another small image. {path} is a code span.',
    },
    'assets.inSummary': {
      text: '{path}: {message}',
      note: 'Fallback line of the summary for an image that could not get its own comment.',
    },
    'assets.settingsHint': {
      text: 'Size limits, formats, or turn the check off for this repository.',
      note: 'Next to the Image check settings button.',
    },
  },
})

/** Keys of the review's fixed texts. */
export type ReviewMessageKey =
  typeof reviewMessageCatalog extends MessageCatalog<infer Key> ? Key : never

/** The review's fixed texts in one language. */
export type ReviewMessages = Messages<ReviewMessageKey>

/** The review's fixed texts in English. */
export const englishReviewMessages: ReviewMessages = sourceMessages(reviewMessageCatalog)
