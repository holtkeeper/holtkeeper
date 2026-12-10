# People

Part of the [@holtkeeper/server](README.md) docs.

Server side of Settings › People & access: people who signed in with GitLab, agent accounts, roles, repository access from GitLab roles, last seen (`User.lastSeenAt`, `UserStore.touchUser`) and Reach (`access.catalogReach`). Read-only repositories are described in [Read-only repositories](README.md#read-only-repositories).

The users endpoints belong to the `users` auth provider and live under `/api/auth` (see [@holtkeeper/auth-users](../../../packages/auth-users/docs/README.md)); the server mounts them and audits every write under `/api/auth/admin/` with its audit middleware.

| Endpoint                                    | What it returns                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /api/auth/admin/users`                 | `UserList`; each `UserView` with `role`, `gitlab`, `access` counts, `lastSeenAt`                 |
| `GET /api/auth/admin/users/:id/access`      | `UserAccessView`: the user's repositories with GitLab level, Manage or Read, source, sync time   |
| `GET /api/auth/admin/summary`               | `PeopleSummary`: counts by role, legacy accounts, disabled, members without access, last sync    |
| `POST /api/auth/admin/users`                | 201 `LinkResponse`: a new agent account and its first login link                                 |
| `PATCH /api/auth/admin/users/:id`           | `UserView`: name, disabled, `admin` (super admins only) or an agent preset                       |
| `POST /api/auth/admin/users/:id/login-link` | 201 `LinkResponse`: a login link for an agent account (15 minutes, 1 or 24 hours)                |
| `DELETE /api/auth/admin/users/:id`          | `DeleteUsersResult`: deletes one account for good (see Deleting accounts)                        |
| `DELETE /api/auth/admin/legacy-users`       | `DeleteUsersResult`: deletes every legacy account the caller may delete, lists the ones kept     |
| `GET /api/auth/me`, `PATCH /api/auth/me`    | the caller's `AccountView` with their repositories; `PATCH` renames the caller                   |
| `GET /api/access/status`                    | `AccessStatusResponse`: the last access sync, the sign-in forge, whether a panel forge serves it |
| `POST /api/access/sync`                     | `AccessSyncStatus`: runs the access sync now (global `users:write`)                              |

- **Roles** — super admins come from `superAdmins` in the config (GitLab usernames, pinned to the GitLab id on first sign-in); admins hold `*` on everything (only super admins promote or demote); members are everyone else who signed in with GitLab; agents have no GitLab identity and a preset (`viewer` or `admin`).
- **Repository access** — from GitLab roles: guest and up read a tracked repository, the manage role (`manageRole`, default `developer`) and up manage it. Each sign-in stores lower bounds; the [access sync](README.md#access-sync) every 6 hours stores exact levels. Changes never sign anyone out.
- **Last seen** — the provider's `authenticate` moves `lastSeenAt` at most once a minute per user, so every signed-in request through the server counts.
- **Activity** — a person's sheet reads `GET /api/history?actor=<id>`, with the Audit log's visibility rules; there is no separate activity endpoint.
- **Legacy accounts** — accounts from before GitLab sign-in that are not agent accounts (`User.legacy`, set once by a store migration from the audit log: no GitLab identity and a passkey registration or a non-link sign-in on record). They read as role `legacy` and cannot sign in; they get no login links and no role changes. One that signs in with GitLab under the same email becomes a person again.
- **Deleting accounts** — admins delete an account for good; nobody deletes themselves or a super admin from config, only super admins delete admins (legacy and agent admins included), and the last enabled admin stays. The store drops the user with its identities, link tokens and repository access; the server's `AuthHost.forgetUser` then drops its MCP tokens, preferences, snoozes and chat read markers and mutes (`forgetUser` in `src/forget-user.ts`, also used by `holtkeeper users delete`). Sessions and tokens stop working at once. The provider records `user.deleted` with the name and kind (`gitlab`, `agent`, `legacy`) next to the request event (`user.delete`, `legacy-user.delete`); audit events of the deleted user stay, and the Audit log marks such actors `(deleted)`.
- **Reach** — `access.catalogReach` is one global level (`off`, `metadata`, `snippets`) without per-person exceptions; `GET /api/me` returns it as `catalogReach`.
