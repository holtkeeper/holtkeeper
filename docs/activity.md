# My activity

Every repository list in the panel has a filter: **All** (what the viewer may read) or **My activity** over the last 6, 3 or 1 months, ranked by how much and how recently the viewer worked in each repository. It replaces the teams Holtkeeper used to have: what a person works on comes from the forge, not from a list someone keeps by hand.

## Source

Activity comes from the forge's per-project event feed, read with the forge token (`GitForge.listRepositoryActivity`, GitLab `GET /projects/:id/events`). GitHub has no implementation: its repository events keep 90 days and 300 events.

| GitLab event                                               | Kind           | Counts as              |
| ---------------------------------------------------------- | -------------- | ---------------------- |
| Branch push (`pushed to`, `pushed new`)                    | `push`         | the commits it carried |
| Merge request opened                                       | `mergeRequest` | 1                      |
| Merge request approved or merged                           | `review`       | 1                      |
| Comment on anything (`Note`, `DiffNote`, `DiscussionNote`) | `comment`      | 1                      |

Tag pushes, deletions, closes, issues, wiki and membership events are skipped, and so are the forge's bot user and GitLab project and group bot users (`project_<n>_bot*`, `group_<n>_bot*`).

People are keyed by the forge's numeric user id; the username is the latest one seen. A Holtkeeper user is matched through the verified GitLab account linked at sign-in, so activity from before someone first signs in counts too.

## Storage and refresh

Rows are one person, one repository, one UTC day (`forge_activity`: commits, merge requests, reviews, comments, time of the latest event), kept 190 days. Each refresh re-reads the feed from the day before the previous refresh and replaces those whole days, so reading an event twice never counts it twice.

The leader refreshes up to 20 repositories every 5 minutes, two at a time per forge: repositories with a webhook or polling event since their last refresh first (once that refresh is 15 minutes old), then those not refreshed for 6 hours, oldest first. A repository whose feed fails waits as long as a refreshed one before it is tried again, so failing repositories never crowd out the rest. A repository never read starts 182 days back, so the first deploy backfills on its own within the first ticks. Events from webhooks and polling only mark a repository due; they never write counts. Refresh cursors live in kv (`activity:repo:<forge>:<path>`).

## Ranking

```
score = Σ over days of (min(commits, 10) + 3 · mergeRequests + 2 · reviews + min(comments, 10)) · 0.5^(ageDays / 30)
```

Repositories with at least one event in the window are ranked by score, then by the latest event, then by path. The caps keep one large push or a long thread from outweighing steady work.

## Filters

- `GET /api/me/activity?period=1m|3m|6m` answers the signed-in person's ranked repositories, limited to those they may read, with `linked: false` when they have no verified GitLab account.
- The choice is stored in `/api/me/preferences` as `repoFilter` (`all`, `activity-1m`, `activity-3m`, `activity-6m`). Until someone picks, the panel shows _My activity · 3 months_ when they are linked and have activity there, else _All_.
- Lists filter and order client-side from that one answer. Under an activity filter rows follow the activity rank until a column sort is picked; an empty result says so with a **Show all** button instead of falling back silently. Accounts without a GitLab identity (agents, `auth none`) see the activity options disabled.
- Server lists that aggregate across repositories take `activity=1m|3m|6m` instead: reviews, review analytics, AI usage, the releases overview and QA tasks. An empty activity set gives an empty answer.
