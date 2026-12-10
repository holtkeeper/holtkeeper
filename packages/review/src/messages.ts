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
    },
    'verdict.looksGood': { text: 'Looks good', note: 'Verdict after the summary heading.' },
    'verdict.notReviewed': { text: 'Not reviewed', note: 'Verdict after the summary heading.' },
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
    'walkthrough.files': { text: 'Files', note: 'Column of the walkthrough table.' },
    'walkthrough.change': { text: 'Change', note: 'Column of the walkthrough table.' },
    'findings.count': {
      text: 'Findings',
      note: 'Column next to "Severity" in the table of findings per severity.',
    },
    'threads.earlier': {
      text: 'Earlier threads: {resolved} resolved, {open} still open.',
      note: 'Review comments from earlier runs; {open} counts the ones that still apply.',
    },
    'notReviewed.title': { text: 'Not reviewed', note: 'Collapsed list of what was skipped.' },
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
    },
    'rules.targetBranch': {
      text: '{label} (changed in this merge request, target branch version used)',
      note: 'One entry of rules.used.',
    },
    'rules.skipped': {
      text: '{label} (skipped: {reason})',
      note: 'One entry of rules.used for a linked file that could not be read; {reason} stays in English.',
    },
    'rules.none': {
      text: '⚠️ No REVIEW.md: add one to the repository or edit the virtual REVIEW.md [in Holtkeeper]({url}).',
      note: 'Shown when the repository has no review rules; {url} is a link to the panel.',
    },
    'rules.noneNoLink': {
      text: '⚠️ No REVIEW.md: add one to the repository or write a virtual REVIEW.md in Holtkeeper.',
      note: 'As rules.none, when the panel address is unknown.',
    },
    'finding.rule': { text: 'Rule', note: 'Label before the REVIEW.md rule a comment applies.' },
    'finding.dismiss': {
      text: 'Not relevant, dismiss',
      note: 'Link text of the Dismiss button under a finding.',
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
    'button.startReview': { text: 'Start review', note: 'Button label.' },
    'button.cancelReview': {
      text: 'Cancel review, no auto-review for this MR',
      note: 'Button label: stops a running review and turns automatic review off for this merge request.',
    },
    'button.noAutoReview': {
      text: 'No auto-review for this MR',
      note: 'Button label: turns automatic review off for this merge request.',
    },
    'button.repoSettings': { text: 'Repository settings', note: 'Button label.' },
    'button.myPreferences': { text: 'My review preferences', note: 'Button label.' },
    'button.liveStatus': { text: 'Live status', note: 'Alt text of the live review status image.' },
    'button.connectMcp': { text: 'Connect MCP', note: 'Button label.' },
    'intro.settings': {
      text: 'Automatic review settings:',
      note: 'Before the links to the repository settings and the personal preference.',
    },
    'mcp.promo': {
      text: "Your coding agent can ask Holtkeeper too. Connect the MCP server and Claude Code, Cursor or Copilot get your organization's packages, their docs and usage, and vulnerability data while you write code.",
      note: 'Suggestion at the end of the first review message.',
    },
    'mcp.calls': {
      text: 'This review called Holtkeeper MCP tools: {tools}.',
      note: 'Before the MCP suggestion; {tools} lists tool names with call counts, e.g. `package_api` ×5.',
    },
    'mcp.compact': {
      text: 'Holtkeeper can answer your coding agent too: packages, docs, usage, vulnerabilities.',
      note: 'One-line suggestion under the review started note.',
    },
    'assets.title': { text: 'Images', note: 'Heading of the image checks block of the summary.' },
    'assets.configure': {
      text: 'Configure image checks',
      note: 'Link to the image check settings of the repository.',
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
