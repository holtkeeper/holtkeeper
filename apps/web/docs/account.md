# Account

Part of the web app's [Account](README.md#account) docs.

Route `/account/$section`, page `features/account/AccountPage.tsx`, sections in `lib/account-sections.ts`. A bare `/account` (the avatar target) redirects to `/account/profile`.

## Sections

Profile, My access, Connect agents, Reviews and Preferences, for every provider. The header shows the role (`callerRoleOf` in `lib/roles.ts` with the `users` provider: Super admin, Admin, Member or Agent; otherwise `roleLabel` of the grants) and the GitLab account (`signIn` from `/api/me`) or the provider's name.

## Profile

`features/account/Profile.tsx`: with the `users` provider the name (**Change name**, `PATCH /api/auth/me`), the email from GitLab (read-only, updated at each sign-in), **GitLab @username** linking to the GitLab profile, member since and **New avatar**. Other providers show what the provider reports.

## My access

`features/account/MyAccess.tsx`: a note for super admins ("from config") and admins, then for people signed in with GitLab **Repositories** from `GET /api/auth/me` (`AccountView.repos`): repository, GitLab role (`forgeLevelLabel`; sign-in levels read "or higher" until the sync stores the exact one), Holtkeeper level (Manage or Read, `repoRoleLabel`), source and sync time. **Refresh from GitLab** signs in again through `/api/auth/gitlab/login?returnTo=/account/access&sync=1`, which recomputes access on the sign-in progress page. Agents, admins and other providers also see every grant with where it applies and what it allows.

## Reviews

`features/account/ReviewPreferences.tsx`: the switch **Review my merge requests automatically** (`reviews.automatic` of `GET`/`PUT /api/me/preferences` through `usePreferences` and `useSetPreferences`). Off: Holtkeeper posts one note with a Start review button on the person's new merge requests instead of reviewing every push; repository settings and a merge request's own No auto-review come first, and anyone can still ask by mentioning the bot. It names the GitLab account the preference applies to (`reviews.gitlab.username`), or warns that no GitLab account is linked yet. Review notes link here (`webPaths.account('reviews')`).

## Connect agents

`features/mcp/McpServer.tsx`, one flow: steps in a flush row, **Your tokens** (a status `Strip`, a name filter and the table with **Calls, 7 days** per token; the New token dialog asks only a name, a lifetime and, where the deployment offers it, **Report exposed secrets**; every token gets every tool its owner may use), **Client setup** (endpoint plus Claude Code, Cursor, `.mcp.json` and curl tabs with Copy) beside **My usage** (`features/mcp/MyUsage.tsx`: the viewer's own calls over 7, 30 or 90 days, then their most used tools, packages and clients in three ranked columns) and **Tool reference** (live `tools/list`). **New token** is the header's primary action on this section; `AccountPage` keeps the dialog state and hands it to the body. Everyone's usage is on Ops › AI spend (`features/mcp/McpPeople.tsx`).
