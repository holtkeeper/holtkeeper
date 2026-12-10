import {
  type MessageCatalog,
  type Messages,
  defineCatalog,
  sourceMessages,
} from '@holtkeeper/messages'

/**
 * The fixed texts the review posts on merge requests, in English. Severity labels and categories
 * are printed as they are and are not part of the catalog.
 */
export const reviewMessageCatalog = defineCatalog({
  id: 'review',
  title: 'Code review',
  terms: ['Start review', 'My review preferences'],
  messages: {
    'progress.running': {
      text: '⏳ **Holtkeeper is reviewing this merge request.** This usually takes a few minutes. Please wait until the review finishes: its comments and a summary will appear here.',
      note: 'Posted when a review starts; removed when it ends.',
    },
    'progress.title': {
      text: '⏳ **Holtkeeper is reviewing this merge request.**',
      note: 'First line of the progress note once the review knows its steps.',
    },
    'progress.left': {
      text: '{time} left.',
      note: 'After progress.title. {time} is a duration such as "~5 min".',
    },
    'progress.step.review': {
      text: 'Reviewing the changes',
      note: 'Step of the progress checklist.',
    },
    'progress.step.parts': {
      text: 'Reviewing the changes in {count} parts: {done} done',
      note: 'Step of the progress checklist for a large merge request reviewed in parts.',
    },
    'progress.step.cross': {
      text: 'Final pass over the whole merge request',
      note: 'Step of the progress checklist: looks for problems spanning the parts.',
    },
    'progress.step.verify': {
      text: 'Double-checking the findings',
      note: 'Step of the progress checklist: a second reviewer tries to disprove each finding.',
    },
    'progress.step.verifying': {
      text: 'Double-checking {count} finding(s)',
      note: 'The verify step while it runs.',
    },
    'progress.step.post': {
      text: 'Posting comments and the summary',
      note: 'Last step of the progress checklist.',
    },
    'progress.wait': {
      text: 'Please wait until the review finishes: its comments and a summary will appear here.',
      note: 'Last line of the progress note.',
    },
    'progress.done': {
      text: '✅ The automatic review has finished; see its summary.',
      note: 'Replaces the progress note when the forge cannot delete it.',
    },
    'progress.failed': {
      text: '⚠️ **The automatic review of this merge request could not finish.** Comment `/holtkeeper review` to try again.',
      note: 'Replaces the progress note when the review fails.',
    },
    'verdict.needsChanges': {
      text: 'Needs changes',
      note: 'Verdict after the summary heading "Holtkeeper review:".',
      translate: false,
    },
    'verdict.looksGood': {
      text: 'Looks good',
      note: 'Verdict after the summary heading.',
      translate: false,
    },
    'verdict.notReviewed': {
      text: 'Not reviewed',
      note: 'Verdict after the summary heading.',
      translate: false,
    },
    'scope.full': { text: 'Reviewed `{head}`', note: '{head} is a short commit hash.' },
    'scope.incremental': {
      text: 'Reviewed the changes from `{from}` to `{to}`',
      note: '{from} and {to} are short commit hashes.',
    },
    'scope.stats': {
      text: '{scope}: {files} file(s), {lines} changed line(s).',
      note: '{scope} is the "Reviewed ..." text.',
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
    'walkthrough.files': {
      text: 'Files',
      note: 'Column of the walkthrough table.',
      translate: false,
    },
    'walkthrough.change': {
      text: 'Change',
      note: 'Column of the walkthrough table.',
      translate: false,
    },
    'findings.count': {
      text: 'Findings',
      note: 'Column next to "Severity" in the table of findings per severity.',
      translate: false,
    },
    'threads.earlier': {
      text: 'Earlier threads: {resolved} resolved, {open} still open.',
      note: 'Review comments from earlier runs; {open} counts the ones that still apply.',
    },
    'notReviewed.title': {
      text: 'Not reviewed',
      note: 'Collapsed list of what was skipped.',
      translate: false,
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
    'notReviewed.belowSeverity': { text: '{count} finding(s) below the severity threshold' },
    'notReviewed.overLimit': { text: '{count} finding(s) over the comment limit' },
    'notReviewed.checkFailed': {
      text: 'check {name} failed: {error}',
      note: '{name} is a check such as "secrets"; {error} stays in English.',
    },
    'notReviewed.rejected': { text: '{count} comment(s) the forge rejected' },
    'summary.tooLarge': {
      text: 'The diff has {lines} changed lines, more than the limit of {limit}; it was not reviewed. Split the merge request or review it with `/holtkeeper review maxDiffLines=<n>`.',
    },
    'summary.nothingNew': { text: 'Nothing new to review.' },
    'summary.cost': {
      text: 'The review took {time} and cost ${cost}.',
      note: '{time} is a duration such as "~8 min"; {cost} is a USD amount such as 1.84, keep the $ sign before it.',
    },
    'summary.feedback': {
      text: '_A comment is wrong or misses the point? Dismiss it or reply in its thread with the reason: Holtkeeper turns such answers into suggested REVIEW.md changes for the maintainers. 👍 or 👎 on a comment help too._',
      note: 'Last line of every review summary.',
    },
    'rules.used': {
      text: 'Rules: {sources}',
      note: 'Top of the first review summary; {sources} lists file names such as "REVIEW.md · AGENTS.md".',
      translate: false,
    },
    'rules.targetBranch': {
      text: '{label} (changed in this merge request, target branch version used)',
      note: 'One entry of rules.used.',
    },
    'rules.skipped': {
      text: '{label} (skipped: {reason})',
      note: 'One entry of rules.used for an included file that could not be read; {reason} stays in English.',
    },
    'rules.none': {
      text: "⚠️ No review rules: include the repository's REVIEW.md or write rules on its [rules page in Holtkeeper]({url}).",
      note: 'Shown when the repository has no review rules; {url} is a link to the panel.',
    },
    'rules.noneNoLink': {
      text: '⚠️ No review rules: add a REVIEW.md to the repository or write rules on its rules page in Holtkeeper.',
      note: 'As rules.none, when the panel address is unknown.',
    },
    'finding.rule': {
      text: 'Rule',
      note: 'Label before the REVIEW.md rule a comment applies.',
      translate: false,
    },
    'finding.dismiss': {
      text: 'Not relevant, dismiss',
      note: 'Link text of the Dismiss button under a finding.',
      translate: false,
    },
    'finding.dismissNote': {
      text: "Want to explain why? Reply in this thread: Holtkeeper won't answer here, so the thread stays yours, but your words are used when it suggests REVIEW.md changes. Need the bot? Mention {bot}.",
      note: 'Under the Dismiss button; {bot} is the bot mention such as @holtkeeper-bot.',
    },
    'finding.dismissed': {
      text: 'Dismissed via link. A suggestion to adjust REVIEW.md is waiting for maintainers.',
      note: 'Replaces the buttons of a finding comment after Dismiss.',
    },
    'finding.viewSuggestions': {
      text: 'View suggestions',
      note: 'Link to the REVIEW.md suggestions of the repository.',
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
      note: 'First line of the note posted on a merge request that is not reviewed on its own.',
    },
    'off.personal': {
      text: "Automatic review is off for this author's merge requests (their preference).",
      note: 'As off.repository, when the merge request author turned automatic review off.',
    },
    'off.mergeRequest': {
      text: 'Automatic review is off for this merge request.',
      note: 'As off.repository, when someone turned it off for this merge request alone.',
    },
    'off.reason': { text: 'Reason: {reason}', note: '{reason} is written by a person.' },
    'off.howTo': {
      text: 'Anyone can start one: press Start review, mention {bot} in a comment or write `/holtkeeper review`.',
      note: '{bot} is the bot mention such as @holtkeeper-bot.',
    },
    'off.howToNoButton': {
      text: 'Anyone can start one: mention {bot} in a comment or write `/holtkeeper review`.',
      note: 'As off.howTo, when the panel address is unknown and there is no button.',
    },
    'started.button': {
      text: 'Review started at {time} from the button in this comment. Findings appear as threads on the diff.',
      note: '{time} is a time of day such as "14:02 UTC".',
    },
    'started.by': {
      text: 'Review requested by {user} at {time}. Findings appear as threads on the diff.',
      note: '{user} is a username such as @jane; {time} a time of day such as "14:02 UTC".',
    },
    'started.done': {
      text: 'Review finished at {time}: its findings are threads on the diff and the summary is posted.',
      note: 'Replaces the started line once the requested review ended; {time} is a time of day such as "14:02 UTC".',
    },
    'started.failed': {
      text: 'The review could not finish ({time}). Start review tries again.',
      note: 'Replaces the started line when the requested review failed; {time} is a time of day.',
    },
    'started.canceled': {
      text: 'The review was stopped at {time}. Start review runs it again.',
      note: 'Replaces the started line when the requested review was canceled; {time} is a time of day.',
    },
    'canceled.link': {
      text: "Review canceled at {time} via link. New commits won't start a review here; Start review brings it back.",
      note: '{time} is a time of day such as "14:02 UTC".',
    },
    'requested.footer': {
      text: 'Automatic review is off here: mention {bot} again to review new commits.',
      note: 'Last line of the summary of a review someone asked for; {bot} is the bot mention.',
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
    'button.repoSettings': { text: 'Repository settings', note: 'Button label.', translate: false },
    'button.myPreferences': {
      text: 'My review preferences',
      note: 'Button label.',
      translate: false,
    },
    'button.liveStatus': {
      text: 'Live status',
      note: 'Alt text of the live review status image.',
      translate: false,
    },
    'button.connectMcp': { text: 'Connect MCP', note: 'Button label.', translate: false },
    'intro.settings': {
      text: 'Automatic review settings:',
      note: 'Before the links to the repository settings and the personal preference.',
      translate: false,
    },
    'mcp.promo': {
      text: "Your coding agent can ask Holtkeeper too. Connect the MCP server and Claude Code, Cursor or Copilot get your organization's packages, their docs and usage, and vulnerability data while you write code.",
      note: 'Suggestion at the end of the first review message.',
    },
    'mcp.statsTitle': {
      text: 'This review asked Holtkeeper {count} times. Your coding agent can too.',
      note: 'Heading of the MCP suggestion when the review agents called public MCP tools at least 3 times.',
    },
    'mcp.statsBody': {
      text: 'While reviewing, the agents used the same MCP tools you can connect to Claude Code, Cursor or Copilot:',
      note: 'After mcp.statsTitle, before the list of tools with call counts.',
    },
    'mcp.example': {
      text: 'For example: {example}',
      note: '{example} is written by the model in the review language.',
    },
    'mcp.whyShown': {
      text: 'Shown because you have no Holtkeeper MCP token in use. Turn reviews off for your MRs in [My review preferences]({url}).',
      note: 'Small print under the MCP suggestion; {url} links to the personal review preference.',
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
      text: '{lines} lines to read in {files} file(s)',
      note: 'Under the review time.',
    },
    'human.linesLeftOut': {
      text: '{lines} lines left out: {what}',
      note: '{what} lists kinds of files such as "lockfile, snapshots".',
    },
    'human.whatItDoes': {
      text: 'What this MR does',
      note: 'Heading of the human review summary.',
      translate: false,
    },
    'human.whereTimeGoes': {
      text: 'Where the time goes',
      note: 'Heading: review time split by kind of file.',
      translate: false,
    },
    'human.areaTime': {
      text: '{minutes} min · {files} file(s)',
      note: 'Time spent on one kind of file.',
      translate: false,
    },
    'human.readOrder': {
      text: 'Read in this order',
      note: 'Heading of the reading order table.',
      translate: false,
    },
    'human.file': { text: 'File', note: 'Column of the reading order table.', translate: false },
    'human.why': { text: 'Why', note: 'Column of the reading order table.', translate: false },
    'human.worthLook': {
      text: 'Worth a human look',
      note: 'Heading of a short list.',
      translate: false,
    },
    'human.outsideCode': {
      text: 'Changes outside code',
      note: 'Heading: dependencies, environment variables, migrations, public API.',
      translate: false,
    },
    'human.howEstimate': {
      text: 'How the estimate is made',
      note: 'Collapsed section title.',
      translate: false,
    },
    'human.howEstimateBody': {
      text: 'Lines a person has to read (generated files, lockfiles and snapshots left out), how many places they are spread over, and new files versus edits. Calibrated on how long reviews in this repository took, once there are enough of them. Bands: Quick under 10 min, Medium 10–30, Long 30–60, Split it over 60.',
      note: 'Body of the collapsed section.',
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
      translate: false,
    },
    'hint.newCode': {
      text: 'new code',
      note: 'How to read a file of the reading order.',
      translate: false,
    },
    'hint.skim': {
      text: 'skim',
      note: 'How to read a file of the reading order.',
      translate: false,
    },
    'area.code': { text: 'Code', note: 'Kind of changed file.', translate: false },
    'area.tests': { text: 'Tests', note: 'Kind of changed file.', translate: false },
    'area.config': { text: 'Config, deps', note: 'Kind of changed file.', translate: false },
    'area.styles': { text: 'Styles', note: 'Kind of changed file.', translate: false },
    'area.docs': { text: 'Docs', note: 'Kind of changed file.', translate: false },
    'leftOut.lockfile': { text: 'lockfile', note: 'Kind of file a person does not read.' },
    'leftOut.snapshots': { text: 'snapshots', note: 'Kind of file a person does not read.' },
    'leftOut.generated': { text: 'generated code', note: 'Kind of file a person does not read.' },
    'leftOut.vendored': { text: 'vendored code', note: 'Kind of file a person does not read.' },
    'leftOut.binary': { text: 'binary files', note: 'Kind of file a person does not read.' },
    'action.reviewStarted': {
      text: '✓ Review started',
      note: 'Shown on the page a Start review link opens, once the review is queued.',
    },
    'action.dismissed': { text: '✓ Dismissed', note: 'As action.reviewStarted, for Dismiss.' },
    'action.autoReviewOff': {
      text: '✓ Automatic review off for this MR',
      note: 'As action.reviewStarted, for No auto-review.',
    },
    'action.failed': {
      text: 'Something went wrong. Nothing was changed.',
      note: 'Shown on the action page when the action failed.',
    },
    'action.back': { text: 'Back to the merge request', note: 'Link on the action page.' },
    'assets.title': {
      text: 'Images',
      note: 'Heading of the image checks block of the summary.',
      translate: false,
    },
    'assets.configure': {
      text: 'Configure image checks',
      note: 'Link to the image check settings of the repository.',
      translate: false,
    },
    'release.badge.label': {
      text: 'Suggested',
      note: 'Release overview badge: word before the suggested version, e.g. "Suggested 2.14.0".',
      translate: false,
    },
    'release.badge.counts': {
      text: '{mergeRequests} MR(s) · {tasks} task(s)',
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
      text: 'Major bump: {breaking} breaking change(s), {features} feature(s), {fixes} fix(es). The version is yours to pick.',
      note: 'Why the suggested version: a breaking change.',
    },
    'release.bump.minor': {
      text: 'Minor bump: {features} feature(s), {fixes} fix(es), no breaking changes. The version is yours to pick.',
      note: 'Why the suggested version: a feature and no breaking change.',
    },
    'release.bump.patch': {
      text: 'Patch bump: {fixes} fix(es), {internal} other change(s), no features. The version is yours to pick.',
      note: 'Why the suggested version: no feature and no breaking change.',
    },
    'release.createTag': {
      text: 'Create tag {tag}',
      note: "Button that opens the forge's new-tag form; {tag} is a tag name such as v2.14.0.",
      translate: false,
    },
    'release.createTagHint': {
      text: "Opens GitLab's new-tag form with the name and the branch filled in.",
      note: 'Small line under the Create tag button.',
    },
    'release.forUsers': {
      text: 'What changes for users',
      note: 'Release overview heading.',
      translate: false,
    },
    'release.tasks': {
      text: 'Tasks and merge requests',
      note: 'Release overview heading.',
      translate: false,
    },
    'release.group.features': {
      text: 'Features',
      note: 'Group of merge requests.',
      translate: false,
    },
    'release.group.fixes': { text: 'Fixes', note: 'Group of merge requests.', translate: false },
    'release.group.internal': {
      text: 'Internal',
      note: 'Group of merge requests.',
      translate: false,
    },
    'release.column.task': { text: 'Task', note: 'Column of the release table.', translate: false },
    'release.column.change': {
      text: 'Change',
      note: 'Column of the release table.',
      translate: false,
    },
    'release.column.mr': { text: 'MR', note: 'Column of the release table.', translate: false },
    'release.noTask': {
      text: 'no task',
      note: 'Release table: the merge request names no tracker task.',
      translate: false,
    },
    'release.breaking': {
      text: 'breaking',
      note: 'Marks a breaking change in the release table.',
      translate: false,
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
      translate: false,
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
      text: 'Nothing found outside code: no dependency, env variable or migration changes.',
      note: 'Changes outside code when there are none.',
    },
    'release.beforeMerge': {
      text: 'Before you merge',
      note: 'Release overview heading.',
      translate: false,
    },
    'release.reviewedAll': {
      text: 'All {count} MR(s) were reviewed by Holtkeeper; {findings} open finding(s)',
      note: 'Before you merge.',
    },
    'release.reviewedSome': {
      text: '{reviewed} of {count} MR(s) were reviewed by Holtkeeper ({missing} not); {findings} open finding(s)',
      note: 'Before you merge; {missing} lists merge request references.',
    },
    'release.vulnerabilitiesNone': {
      text: 'No critical vulnerabilities in the repository',
      note: 'Before you merge.',
    },
    'release.vulnerabilitiesSome': {
      text: '{count} critical vulnerability(ies) open in the repository',
      note: 'Before you merge.',
    },
    'release.vulnerabilitiesUnknown': {
      text: 'Critical vulnerabilities unknown: the repository has no recent audit',
      note: 'Before you merge.',
    },
    'release.blockedPaths': {
      text: 'Touches paths that block auto-approve: {paths}',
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
      translate: false,
    },
    'release.draftNotesHint': {
      text: 'Copy-ready notes for the changelog and chat.',
      note: 'First line inside the collapsed release notes.',
    },
    'approve.title': {
      text: 'Approved automatically by the rule “{rule}” in {file}',
      note: 'Heading of the approval comment; {file} is APPROVALS.md, maybe with "(virtual)".',
    },
    'approve.virtual': {
      text: 'virtual',
      note: 'After APPROVALS.md when the file lives only in Holtkeeper.',
      translate: false,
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
      text: 'All {count} MR(s) inside were reviewed, {findings} open finding(s)',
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
      text: 'No changes in blocked paths',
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
    'button.autoApproveRules': {
      text: 'Auto-approve rules',
      note: 'Button of the first review message next to "No auto-review for this MR".',
      translate: false,
    },
    'button.setUpAutoApprove': {
      text: 'Set up auto-approve',
      note: 'Button of the auto-approve banner on release merge requests.',
      translate: false,
    },
    'button.hideBanner': {
      text: 'Hide',
      note: 'Hides the auto-approve banner for the repository.',
      translate: false,
    },
    'banner.autoApprove': {
      text: 'Release MRs here could be approved automatically once every MR inside was reviewed, the pipeline passed and nothing touches blocked paths. A maintainer can turn on auto-approve for release MRs, and for other MRs that match simple rules, such as dependency-only updates.',
      note: 'Banner on release merge requests of repositories without auto-approve.',
    },
    'banner.autoApproveNote': {
      text: 'Shown once per repository until a maintainer sets it up or hides it.',
      note: 'Small line under the banner buttons.',
    },
    'action.approvalRevoked': {
      text: '✓ Approval revoked',
      note: 'As action.reviewStarted, for Revoke approval.',
    },
    'action.bannerHidden': {
      text: '✓ Hidden for this repository',
      note: 'As action.reviewStarted, for hiding the auto-approve banner.',
    },
    'thread.resolved': {
      text: 'Resolved at `{head}`: {note}',
      note: 'Reply that closes a fixed review comment; {note} is written by the model.',
    },
    'thread.stillApplies': {
      text: 'Still applies at `{head}`: {note}',
      note: 'Reply to a review comment that is still relevant; {note} is written by the model.',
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
