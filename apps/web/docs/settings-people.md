# Settings › People & access

Part of the web app's [Settings](README.md#settings) docs.

Route `/settings/people`, body `features/settings/sections/PeopleSection.tsx`, endpoints and hooks in `api/settings-people.ts`.

## Users

`features/users/People.tsx`, shown with a global `users:read` and the `users` auth provider only.

- **Strip** — `GET /api/auth/admin/summary` (`usePeopleSummary`): people, admins (super admins included), members, agents, legacy accounts, members without access, disabled, and when access was last synced (with how many repositories kept their old access after a failure). **Sync access now** (global `users:write`) runs `POST /api/access/sync`.
- **Forge warning** — when `GET /api/access/status` says no panel forge serves the sign-in GitLab: nobody gets repository access until one does.
- **Toolbar** — search (name, email, GitLab username), Role and Status filters (`PeopleFilter`, `matchesPeople` in `lib/people.ts`; Status starts at Active and No access), "x of y shown". **Add agent account** (global `users:write`) is the section header's primary action; while legacy accounts exist its ⋯ menu offers **Delete legacy accounts**, a confirmation naming how many the caller may delete (legacy admins only for super admins), then `DELETE /api/auth/admin/legacy-users` and a toast with how many went and why any were kept. The Role filter includes Legacy. Disabled people fold into a footer button that adds them to the Status filter.
- **Table** — person (avatar, name, and `accountLine`: `@username`, "Agent account" or "Legacy account", `you`), role (Legacy in the warning tone for legacy accounts), repositories (`accessLabel`: `12 manage · 30 read`, Everything for admins, Cannot sign in for legacy accounts), last seen (`UserView.lastSeenAt`), status (Active, No access: a member whose GitLab roles reach no tracked repository, Disabled). A row opens the person's sheet; the open person and its tab live in the URL as `?item=<userId>&tab=` (Access is the default tab), so ⌘K and links can open a person directly.
- **Add agent account** — `AgentDialog.tsx`: name and preset (Viewer, or Admin for super admins). The first login link (15 minutes) is shown once in `LinkDialog`.

### UserSheet

`features/users/UserSheet.tsx`, a `SideSheet` with J/K through the shown rows. The header shows the GitLab account (linked), status, role and "Added … by …". Quiet actions: **Issue login link** for agent accounts (`LoginLinkDialog.tsx`: 15 minutes, 1 hour or 24 hours, shown once) and **Disable**/**Enable**; the ⋯ menu renames and **Delete**s (a confirmation naming the account and saying it cannot be undone, then `DELETE /api/auth/admin/users/:id`; the sheet closes). None of them on yourself or a super admin, and on admins (agent and legacy admins included) only for super admins.

- **Access** — the person's repositories from `GET /api/auth/admin/users/:id/access`: GitLab role, Manage or Read, source and sync time, with "Access comes from GitLab roles; change it in GitLab".
- **Access** and **Role** of a legacy account say it cannot sign in and has no role to change.
- **Role** — super admins are locked "from config"; for people **Make admin** / **Remove admin** (super admins only); for agents the preset picker (`RolePicker.tsx`), which signs the agent out everywhere.
- **Activity** — what the person did from `GET /api/history?actor=<id>` (`useHistory`), so it follows the Audit log's visibility: a global `audit:read` sees everything, `repos:read` only the events of repositories the viewer reads.

## Roles

The Roles block explains Super admin, Admin, Member and Agent (`userRoleLabels`, `userRoleDescriptions` in `lib/roles.ts`) with how many people hold each, and how GitLab roles map to Read and Manage.

## Reach

`access.catalogReach`, one level for every person and agent, with no exceptions. The radio list (`reachLevels` in `lib/people.ts`) says what each level really opens: Own repositories only, Catalog of every repository (packages, public API, stack, usage counts, shared notes; no code) and Catalog and usage code of every repository. The current level comes from `/api/me`; changing it needs a global `settings:write` and writes the org entry through `PUT /api/settings`.

## Read-only repositories

The `repo.freeze` entries with their own editor (`SettingEntries`). The most specific entry wins: an entry with **frozen** off lifts a broader freeze for its scope, e.g. one repository of a frozen folder. A new entry starts frozen with an empty reason, so the reason field and the **frozen** switch show at once; turning the switch off makes it a lift, where the reason may stay empty. Anyone with `settings:write` on a folder or repository can lift a broader freeze there, one set for everything included.
