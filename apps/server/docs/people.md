# People

Part of the [@holtkeeper/server](README.md) docs.

Server side of Settings › People & access: people who signed in with GitLab, agent accounts, roles, repository access from GitLab roles, teams, last seen (`User.lastSeenAt`, `UserStore.touchUser`) and Reach (`access.crossTeam`). Read-only repositories are described in [Read-only repositories](README.md#read-only-repositories).

The users endpoints belong to the `users` auth provider and live under `/api/auth` (see [@holtkeeper/auth-users](../../../packages/auth-users/docs/README.md)); the server mounts them and audits every write under `/api/auth/admin/` with its audit middleware.

| Endpoint                                    | What it returns                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /api/auth/admin/users`                 | `UserList`; each `UserView` with `role`, `gitlab`, `access` counts, `lastSeenAt`, `teams`        |
| `GET /api/auth/admin/users/:id/access`      | `UserAccessView`: the user's repositories with GitLab level, Manage or Read, source, sync time   |
| `GET /api/auth/admin/summary`               | `PeopleSummary`: counts by role, disabled, members without access, the last access sync          |
| `POST /api/auth/admin/users`                | 201 `LinkResponse`: a new agent account and its first login link                                 |
| `PATCH /api/auth/admin/users/:id`           | `UserView`: name, disabled, `admin` (super admins only) or an agent preset                       |
| `POST /api/auth/admin/users/:id/login-link` | 201 `LinkResponse`: a login link for an agent account (15 minutes, 1 or 24 hours)                |
| `GET /api/auth/me`, `PATCH /api/auth/me`    | the caller's `AccountView` with their repositories; `PATCH` renames the caller                   |
| `GET /api/access/status`                    | `AccessStatusResponse`: the last access sync, the sign-in forge, whether a panel forge serves it |
| `POST /api/access/sync`                     | `AccessSyncStatus`: runs the access sync now (global `users:write`)                              |

- **Roles** — super admins come from `superAdmins` in the config (GitLab usernames, pinned to the GitLab id on first sign-in); admins hold `*` on everything (only super admins promote or demote); members are everyone else who signed in with GitLab; agents have no GitLab identity and a preset (`viewer` or `admin`).
- **Repository access** — from GitLab roles: guest and up read a tracked repository, the manage role (`manageRole`, default `developer`) and up manage it. Each sign-in stores lower bounds; the [access sync](README.md#access-sync) every 6 hours stores exact levels. Changes never sign anyone out.
- **Last seen** — the provider's `authenticate` moves `lastSeenAt` at most once a minute per user, so every signed-in request through the server counts.
- **Teams** — need the provider's `kv` option (`kv: store.kv` in the config): teams read the home teams `PUT /api/me/preferences` stores under `prefs:<id>`. Without it teams fall back to the teams the person is a member of (with the provider's `teams` option) and the teams its grants name.
- **Activity** — a person's sheet reads `GET /api/history?actor=<id>`, with the Audit log's visibility rules; there is no separate activity endpoint.
- **Reach** — `access.crossTeam` is one global level (`off`, `metadata`, `snippets`) without per-team exceptions; `GET /api/me` returns it as `crossTeam`.
