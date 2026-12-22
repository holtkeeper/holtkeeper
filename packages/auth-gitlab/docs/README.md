# @holtkeeper/auth-gitlab

Sign-in through one GitLab instance: an `OAuthSignIn` (see [`@holtkeeper/auth`](../../auth/docs/README.md))
that [`usersAuth`](../../auth-users/docs/README.md) uses for "Continue with GitLab".

```ts
import { gitlabSignIn } from '@holtkeeper/auth-gitlab'

gitlabSignIn({
  url: 'https://gitlab.com',
  clientId: env('HOLTKEEPER_GITLAB_OAUTH_CLIENT_ID'),
  clientSecret: env('HOLTKEEPER_GITLAB_OAUTH_CLIENT_SECRET'),
})
```

## Public API

| Export                  | What it guarantees                                                                                                                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gitlabSignIn(options)` | `OAuthSignIn` with id `gitlab`. Label `GitLab`, or `GitLab (<host>)` for instances other than gitlab.com.                                                                                                                                                       |
| `GitLabSignInOptions`   | `url`, `clientId`, `clientSecret` (values or `env()` references, resolved when built; an unset variable throws); optional `writeAccess` (default `false`: the application also has the `api` scope), `fetch`, `maxPages` (default 50 per access level), `warn`. |
| `GitLabSignInError`     | Thrown for any non-2xx answer; `status` holds the HTTP status.                                                                                                                                                                                                  |
| `gitlabLevels`          | GitLab's numeric access levels (`minimal` 5 to `owner` 50).                                                                                                                                                                                                     |

## Flow

1. `authorizeUrl` sends the browser to `<url>/oauth/authorize` with `response_type=code`,
   `scope=read_user read_api` (`read_user api` for `access: 'write'`), the caller's `state`, and a
   PKCE `S256` challenge.
2. `finish` posts the code and verifier to `<url>/oauth/token`, then reads `GET /api/v4/user`
   with `Authorization: Bearer` → `SignInIdentity` (numeric id as a string, `active` from
   `state`, `bot`; the email only when GitLab reports it confirmed). It resolves at once with the
   identity and the token held in memory; it does not list memberships. When the user cannot be
   read, the token is revoked before the error is thrown.
3. `memberships({ levels, signal, onProgress })`, called by the caller when it likes (in the
   background, after the browser has been redirected): for active, non-bot users,
   `GET /api/v4/projects?membership=true&min_access_level=N&simple=true` once per requested
   level (always including guest, 10), the levels side by side, 100 per page. When GitLab sends
   `x-total-pages` the remaining pages load 8 at a time, otherwise they follow `x-next-page`; at
   most `maxPages` pages per level (a warning is logged when cut short). Each project's level is
   the highest requested level it appears under. `onProgress` is called per page with the
   distinct projects read so far and, when GitLab sends `x-total` for the guest listing, the
   total. `signal` is passed to every request, so aborting rejects the listing. Inactive and bot
   users get `[]` without a request.
4. `release()` revokes the token (`POST /oauth/revoke`, failures ignored) and forgets it; calling
   it again does nothing, and `memberships` afterwards throws. The token is never stored. No
   refresh tokens are requested.

`handOver()` gives the token to the caller instead: `release` then does nothing, and the caller ends
it with `revoke(token)` (best effort). `handOverTokens()` returns `{ token, refreshToken?, expiresIn? }`
and `refresh(refreshToken)` exchanges a refresh token for a fresh access token bundle. Connecting
an account for onboarding or personal MCP actions uses these.

## GitLab application

Create a confidential application with redirect URI `<publicUrl>/api/auth/gitlab/callback`,
scopes `read_user` and `read_api`, and "Expire access tokens" on.
Add the `api` scope and set `writeAccess` only to let people invite the bot through Holtkeeper:
GitLab shows an error page when an application asks for a scope it does not have.
