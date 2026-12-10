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
  12 h, secure cookies when `origin` is https, principals cached 30 s per user.
- `start()` logs `sign-in: GitLab <url>, N super admins` and a warning when no panel forge serves
  that GitLab (nobody would get repository access).
- `principalFor(id)`, `accountOf(id)`, `attach(host)` and `signIn` implement the optional parts of
  the [`AuthProvider` contract](../../auth/docs/README.md).
- `createUser({ store, audit?, actor, now? }, { name, grants })`, `findUser(store, idEmailOrName)`,
  `issueUserLink(manage, { user, origin, ttlMs })`, `adminGrants`, `viewerGrants`,
  `presetGrants(preset)` — agent account management for operators with direct store access (the
  CLI's `users` command). `issueUserLink` throws for users with a GitLab identity.
- Types `UserView`, `UserList`, `UserRole`, `RepoAccessView`, `UserAccessView`, `AccountView`,
  `LinkResponse`, `PeopleSummary`, `AccessSyncStatus` — structurally identical to those in
  `@holtkeeper/api`.

## Sign-in

`GET /gitlab/login?returnTo=<path>` stores `{ state, verifier, returnTo }` in `hk_oauth` (signed,
10 minutes, `SameSite=Lax`) and redirects to GitLab with a PKCE `S256` challenge. GitLab returns
to `${origin}/api/auth/gitlab/callback`, which checks the cookie and `state` (constant time),
clears the cookie and calls `OAuthSignIn.finish`. Then:

1. Blocked, deactivated and bot GitLab accounts are refused (`blocked`).
2. The memberships are matched against the tracked repositories (`AuthHost.trackedRepos`);
   only those count.
3. The user is the one with this GitLab id; else, once, an existing user without a GitLab identity
   whose email equals the confirmed GitLab email (audited `user.linked`); else none.
4. Super admin: the username is in `superAdmins`. Trust on first use: the first sign-in pins the
   numeric GitLab id in `kv` (`auth:super-admin:<username>`); a later account with that username and
   another id is not a super admin (audited `user.super_admin_mismatch`).
5. Eligible: super admin, admin, or at least one tracked repository. Otherwise the sign-in is
   refused with `no-access`, nothing is created, and an existing user's repository access is
   cleared.
6. A missing user is created (`createdBy: 'gitlab'`); a disabled one is refused (`disabled`).
7. The identity (username, email, avatar) and the repository access (`source: 'sign-in'`) are
   stored, and the session starts.

Failures redirect to `/?signin=<reason>`: `denied` (cancelled at GitLab), `expired` (flow cookie
missing, expired or state mismatch), `no-access`, `disabled`, `blocked`, `failed` (GitLab error,
logged). Success redirects to `returnTo` (same-origin paths only, else `/`).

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

## Routes

Relative to `/api/auth`. Errors are `{ error }` JSON: 400 invalid input, 401 not signed in, 403
forbidden, 404 unknown, 405 wrong method, 409 conflict.

| Method | Path                          | Who                    | Result                                                       |
| ------ | ----------------------------- | ---------------------- | ------------------------------------------------------------ |
| GET    | `/gitlab/login`               | anyone                 | 302 to GitLab + `hk_oauth`                                   |
| GET    | `/gitlab/callback`            | anyone                 | 302 to `returnTo` + session, or `/?signin=<reason>`          |
| GET    | `/link/:token/login`          | holder                 | 302 to `/` + session, or `/?signin=link-used\|link-expired`  |
| POST   | `/logout`                     | anyone                 | 204, cookie cleared                                          |
| GET    | `/me`                         | signed in              | `AccountView` (with the caller's repositories)               |
| PATCH  | `/me`                         | signed in              | `{ name }` → `AccountView`                                   |
| GET    | `/admin/summary`              | `users:read` globally  | `PeopleSummary`                                              |
| GET    | `/admin/users`                | `users:read` globally  | `UserList`                                                   |
| GET    | `/admin/users/:id/access`     | `users:read` globally  | `UserAccessView`                                             |
| POST   | `/admin/users`                | `users:write` globally | `{ name, preset }` → 201 `LinkResponse` (agent, 15 min link) |
| PATCH  | `/admin/users/:id`            | `users:write` globally | `{ name?, disabled?, admin?, preset? }` → `UserView`         |
| POST   | `/admin/users/:id/login-link` | `users:write` globally | `{ ttl?: '15m' \| '1h' \| '24h' }` → 201 `LinkResponse`      |

## Rules

- Nobody changes themselves through `/admin`, and super admins from config cannot be changed.
- `admin` (people only) and the `admin` preset (agents only) need a super admin, as do disabling
  an admin, changing an admin agent and issuing its login link.
- Disable, admin and preset changes bump `sessionVersion`, which ends every session and token of
  the user.
- Login links only for agent accounts (409 for people with GitLab).

`UserView.role` is `super-admin`, `admin`, `member` (GitLab, no admin grant) or `agent`;
`access` counts managed and read repositories with the last sync time; `gitlab` names the GitLab
account. `lastSeenAt` is written at most once a minute per user. `teams` are the home teams the
user picked (`prefs:<id>` in `kv`), else their configured team memberships and teams their grants
name. `PeopleSummary` counts enabled users by role, disabled users, members left without access
(`noAccess`) and carries the last access sweep (`access:sync:status` in `kv`).

## Audit

With `audit`, sign-ins append `user.login` (`method: 'gitlab' | 'link'`), `user.created` (`via:
'gitlab'`), `user.linked` (`via: 'email'`), `user.signin_refused` (`reason`, GitLab username; outcome
`denied`) and `user.super_admin_mismatch` with the `system` actor; `PATCH /me` appends
`user.renamed`. `createUser` and `issueUserLink` append `user.created` and `user.link_issued`. Admin
changes under `/admin` are recorded by the server's audit middleware.

## Security notes

- The GitLab token is used once and revoked; it is never stored.
- Session and flow cookies are signed with keys derived per purpose, `HttpOnly; SameSite=Lax`,
  `Secure` on https. On plain http set `secureCookies: false` (`HOLTKEEPER_INSECURE_COOKIES=1`) or
  every sign-in ends with `expired`.
- Write requests with an `Origin` header other than `origin` are rejected with 403.
- Logout only clears the local cookie; to end every session, disable the user.
- No rate limiting here; put the server behind something that limits requests.
