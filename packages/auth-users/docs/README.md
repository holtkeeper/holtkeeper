# @holtkeeper/auth-users

An `AuthProvider` (name `users`): people sign in with one GitLab, their repository access follows
their GitLab roles, super admins come from the config file, and agent accounts (users without
GitLab) sign in with single-use login links.

```ts
import { gitlabSignIn } from '@holtkeeper/auth-gitlab'
import { usersAuth } from '@holtkeeper/auth-users'

const auth = usersAuth({
  store: store.users,
  audit: store.audit,
  kv: store.kv,
  sessionSecret: { env: 'HOLTKEEPER_SESSION_SECRET' },
  origin: 'https://keeper.example.com',
  signIn: gitlabSignIn({ url: 'https://gitlab.example.com', clientId, clientSecret }),
  superAdmins: ['ann.admin'],
  manageRole: 'developer',
})
```

## Public API

- `usersAuth(options): AuthProvider` — see `UsersAuthOptions` in `src/options.ts`. Throws at
  config load when `origin` is missing, a super admin username is invalid or `manageRole` is not
  `reporter`, `developer`, `maintainer` or `owner`. Defaults: `manageRole` `developer`, sessions
  12 h, secure cookies when `origin` is https, principals cached 30 s per user, stored access
  fresh for 24 h (`membershipsFreshHours`), membership listings stopped after 180 s
  (`signInTimeoutSeconds`).
- `start()` logs `sign-in: GitLab <url>, N super admins` and a warning when no panel forge serves
  that GitLab (nobody would get repository access).
- `principalFor(id)`, `accountOf(id)`, `attach(host)` and `signIn` implement the optional parts of
  the [`AuthProvider` contract](../../auth/docs/README.md).
- `createUser({ store, audit?, actor, now? }, { name, grants })`, `findUser(store, idEmailOrName)`,
  `issueUserLink(manage, { user, origin, ttlMs })`, `adminGrants`, `viewerGrants`,
  `presetGrants(preset)` — agent account management for operators with direct store access (the
  CLI's `users` command). `issueUserLink` throws for users with a GitLab identity and legacy
  accounts.
- `accountKind(store, user)` — `AccountKind`: `gitlab` (a sign-in identity), `legacy` (see
  Legacy accounts) or `agent`.
- `deleteUser({ ...manage, forget? }, user)` — deletes an account without permission checks (the
  CLI's `users delete`): `UserStore.removeUser`, then `forget(userId)` for what the caller keeps
  elsewhere, then `user.deleted` in the audit log; returns the `AccountKind`.
- Types `UserView`, `UserList`, `UserRole`, `RepoAccessView`, `UserAccessView`, `AccountView`,
  `LinkResponse`, `PeopleSummary`, `AccessSyncStatus`, `DeleteResult` (`DeleteUsersResult`) —
  structurally identical to those in `@holtkeeper/api`.

## Connecting a GitLab account

`GET /gitlab/connect?returnTo=<path>[&access=write]` lets a signed-in person give the server a token
of their own account, to add repositories with it. It runs the same OAuth round trip with the flow
cookie bound to the user, and the callback calls `AuthHost.keepConnection` instead of signing in. The
session stays as it is. 409 without `OAuthSignIn.revoke`, without a GitLab identity, or for
`access=write` when the application lacks it. A failure returns to `returnTo` with
`?connect=denied|expired|other-account|failed`: refused on GitLab, a stale flow or another session,
a different GitLab account than the person's identity, anything else. A token that was not kept is
revoked. Audited as `user.connect` with the access asked for.

## Sign-in

`GET /gitlab/login?returnTo=<path>[&sync=1]` stores `{ state, verifier, returnTo, sync }` in
`hk_oauth` (signed, 10 minutes, `SameSite=Lax`) and redirects to GitLab with a PKCE `S256`
challenge. GitLab returns to `${origin}/api/auth/gitlab/callback`, which checks the cookie and
`state` (constant time), clears the cookie and calls `OAuthSignIn.finish`: the code exchange and
the GitLab user, nothing more. The callback never waits for the person's memberships. Then:

1. Blocked, deactivated and bot GitLab accounts are refused (`blocked`).
2. The user is the one with this GitLab id; else, once, an existing user without a GitLab identity
   whose email equals the confirmed GitLab email (audited `user.linked`); else none. A disabled
   user is refused (`disabled`).
3. Super admin: the username is in `superAdmins`. Trust on first use: the first sign-in pins the
   numeric GitLab id in `kv` (`auth:super-admin:<username>`); a later account with that username and
   another id is not a super admin (audited `user.super_admin_mismatch`).
4. **Enter at once** when the person is a super admin, an admin, or a known user whose stored
   repository access was synced within `membershipsFreshHours` (default 24; the sweep refreshes
   it every 6 hours), unless the login asked for `sync=1`: the identity is refreshed, the session
   starts and the browser goes to `returnTo`. The memberships are listed in the background and
   replace the repository access when done (a failed or timed-out listing keeps it).
5. **Otherwise wait on the progress page**: the callback writes a run record, sets `hk_signin`
   (signed, 15 minutes, binding the browser to the run and `returnTo`) and redirects to
   `/signing-in?next=<returnTo>`. The run lists the memberships in the process that received the
   callback, matches them against the tracked repositories (`AuthHost.trackedRepos`; only those
   count) and admits the person: eligible when a super admin, an admin or a member of at least one
   tracked repository. Otherwise it fails with `no-access`, nothing is created, and an existing
   user's repository access is cleared. An eligible person's user is created if missing
   (`createdBy: 'gitlab'`), the identity (username, email, avatar) and the repository access
   (`source: 'sign-in'`) are stored. The session starts when the browser next polls the status.

Until a run finishes the person has no repository access beyond what was stored.

The GitLab token lives in memory from `finish` until the listing ends and is released (revoked) on
every path: refusal at the callback, success, a failed listing and a timeout
(`signInTimeoutSeconds`, default 180, aborts the listing). It is never stored.

### Progress status

`GET /signin/status` answers the browser holding `hk_signin`, and only it (401 without a valid
cookie, 404 once the run is forgotten or its session was handed out), with `SignInProgress`: `state` (`running`, `done`,
`failed`), the provider label and GitLab username, `step` (`reading` the projects, `matching`
them, `access`), `read` projects so far, `total` when GitLab sends it, `tracked` from the `access`
step, and `failure` (`no-access`, `disabled`, `failed`, `timeout`, `interrupted`). `done` sets the
session cookie, adds `next` and drops `hk_signin`, once: the run is marked consumed atomically
(`compareAndSet` when `kv` has it), so a replayed `hk_signin` gets 404 and no session; `failed`
drops `hk_signin`. Answers carry
`Cache-Control: no-store`.

Runs live in `kv` (`auth:signin:<id>`, 15 minutes) so any web process answers; without `kv`, in the
process that ran them. A run writes its record as pages arrive (bursts collapse into one write)
and a heartbeat every 5 seconds. A running record whose heartbeat is older than 30 seconds reads as
`interrupted` (its process died), and one older than the timeout as `timeout`.

Callback failures redirect to `/?signin=<reason>`: `denied` (cancelled at GitLab), `expired` (flow
cookie missing, expired or state mismatch), `disabled`, `blocked`, `failed` (GitLab error,
logged). Returns go to `returnTo` (same-origin paths only, else `/`).

Sign-in stores lower-bound levels: guest, or the manage level for repositories the person manages.
The server's periodic sweep replaces them with exact levels.

## Access

`principalFor(user)`: disabled users have none. Grants are the user's manual grants (the admin
flag or an agent preset) ∪ `*` on everything for super admins ∪ `accessGrants(repoAccess,
manageLevel)` from [@holtkeeper/access](../../access/docs/README.md): exact `forge:path` grants,
read actions from guest up, manage actions from the manage role up. A session stays valid while
the user is a super admin, an admin, has manual grants (agents) or has at least one repository;
access changes never bump `sessionVersion`, so a sync never signs anyone out, and the new principal
applies when the 30 s cache expires.

## Agent accounts and login links

Agent accounts have no GitLab identity and a preset: `viewer` (read actions everywhere) or
`admin`. `GET /link/:token/login` consumes a single-use link, logs `user.login` with method `link`,
sets the session cookie and redirects to `/`; a used or expired link redirects to
`/?signin=link-used` or `/?signin=link-expired`. A link whose account has gained a GitLab
identity since it was issued (by the email link at sign-in) no longer signs in. Link tokens are 32
random bytes; only their SHA-256 hash is stored.

## Legacy accounts

Accounts from before GitLab sign-in that are not agent accounts carry `User.legacy`: a store
migration set it once for users without any identity whose audit history shows a passkey
registration, a recovery, an OIDC sign-up or link, or a sign-in other than by login link. Their
role is `legacy`; they cannot sign in, get no login links (409) and no admin or preset changes
(400), but can be renamed, disabled and deleted. A legacy account that signs in with GitLab
(matched by email) loses the marker and reads as a person again.

## Deleting accounts

`DELETE /admin/users/:id` deletes one account; `DELETE /admin/legacy-users` deletes every legacy
account the caller may delete and lists the ones it kept with the reason. Refused: yourself (403),
a super admin from config (403), an admin (`*` on everything, legacy and agent admins included)
unless the caller is a super admin (403), and the last enabled admin (409). The store removes the
user with its identities, link tokens and repository access, `AuthHost.forgetUser` drops what the
server keeps elsewhere, and the user's sessions and tokens stop working at once. Each deleted
account appends `user.deleted` with `{ name, kind }`; earlier audit events of the user stay.

## Routes

Relative to `/api/auth`. Errors are `{ error }` JSON: 400 invalid input, 401 not signed in, 403
forbidden, 404 unknown, 405 wrong method, 409 conflict.

| Method | Path                          | Who                    | Result                                                                           |
| ------ | ----------------------------- | ---------------------- | -------------------------------------------------------------------------------- |
| GET    | `/gitlab/login`               | anyone                 | 302 to GitLab + `hk_oauth` (`?returnTo=`, `?sync=1`)                             |
| GET    | `/gitlab/callback`            | anyone                 | 302 to `returnTo` + session, `/signing-in` + `hk_signin`, or `/?signin=<reason>` |
| GET    | `/signin/status`              | `hk_signin` holder     | `SignInProgress`; when done also the session                                     |
| GET    | `/link/:token/login`          | holder                 | 302 to `/` + session, or `/?signin=link-used\|link-expired`                      |
| POST   | `/logout`                     | anyone                 | 204, cookie cleared                                                              |
| GET    | `/me`                         | signed in              | `AccountView` (with the caller's repositories)                                   |
| PATCH  | `/me`                         | signed in              | `{ name }` → `AccountView`                                                       |
| GET    | `/admin/summary`              | `users:read` globally  | `PeopleSummary`                                                                  |
| GET    | `/admin/users`                | `users:read` globally  | `UserList`                                                                       |
| GET    | `/admin/users/:id/access`     | `users:read` globally  | `UserAccessView`                                                                 |
| POST   | `/admin/users`                | `users:write` globally | `{ name, preset }` → 201 `LinkResponse` (agent, 15 min link)                     |
| PATCH  | `/admin/users/:id`            | `users:write` globally | `{ name?, disabled?, admin?, preset? }` → `UserView`                             |
| POST   | `/admin/users/:id/login-link` | `users:write` globally | `{ ttl?: '15m' \| '1h' \| '24h' }` → 201 `LinkResponse`                          |
| DELETE | `/admin/users/:id`            | `users:write` globally | `DeleteResult` with the one account                                              |
| DELETE | `/admin/legacy-users`         | `users:write` globally | `DeleteResult`: deleted and skipped legacy accounts                              |

## Rules

- Nobody changes themselves through `/admin`, and super admins from config cannot be changed.
- `admin` (people only) and the `admin` preset (agents only) need a super admin, as do disabling
  an admin, changing an admin agent and issuing its login link.
- Disable, admin and preset changes bump `sessionVersion`, which ends every session and token of
  the user.
- Login links only for agent accounts (409 for people with GitLab and legacy accounts).
- Deleting follows Deleting accounts above.

`UserView.role` is `super-admin`, `admin`, `member` (GitLab, no admin grant), `agent` or `legacy`;
`access` counts managed and read repositories with the last sync time; `gitlab` names the GitLab
account. `lastSeenAt` is written at most once a minute per user. `PeopleSummary` counts enabled users by role, legacy accounts, disabled users, members left without access
(`noAccess`) and carries the last access sweep (`access:sync:status` in `kv`).

## Audit

With `audit`, sign-ins append `user.login` (`method: 'gitlab' | 'link'`), `user.created` (`via:
'gitlab'`), `user.linked` (`via: 'email'`), `user.signin_refused` (`reason`, GitLab username; outcome
`denied`) and `user.super_admin_mismatch` with the `system` actor (on the progress page path,
`user.created`, `user.login` and a `no-access` refusal are appended when the run ends); `PATCH /me` appends
`user.renamed`. `createUser` and `issueUserLink` append `user.created` and `user.link_issued`. Admin
changes under `/admin` are recorded by the server's audit middleware; deletions also append
`user.deleted` (`name`, `kind`), from `deleteUser` with the operator as actor.

## Security notes

- The GitLab token is held in memory only while the person's memberships load, then revoked; it
  is never stored.
- A sign-in's progress (and the session it ends with) goes only to the browser holding its signed
  `hk_signin` cookie.
- Session and flow cookies are signed with keys derived per purpose, `HttpOnly; SameSite=Lax`,
  `Secure` on https. On plain http set `secureCookies: false` (`HOLTKEEPER_INSECURE_COOKIES=1`) or
  every sign-in ends with `expired`.
- Write requests with an `Origin` header other than `origin` are rejected with 403.
- Logout only clears the local cookie; to end every session, disable the user.
- No rate limiting here; put the server behind something that limits requests.
