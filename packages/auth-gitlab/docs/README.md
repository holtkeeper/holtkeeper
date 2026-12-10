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

| Export                  | What it guarantees                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gitlabSignIn(options)` | `OAuthSignIn` with id `gitlab`. Label `GitLab`, or `GitLab (<host>)` for instances other than gitlab.com.                                                                            |
| `GitLabSignInOptions`   | `url`, `clientId`, `clientSecret` (values or `env()` references, resolved when built; an unset variable throws); optional `fetch`, `maxPages` (default 50 per access level), `warn`. |
| `GitLabSignInError`     | Thrown for any non-2xx answer; `status` holds the HTTP status.                                                                                                                       |
| `gitlabLevels`          | GitLab's numeric access levels (`minimal` 5 to `owner` 50).                                                                                                                          |

## Flow

1. `authorizeUrl` sends the browser to `<url>/oauth/authorize` with `response_type=code`,
   `scope=read_user read_api`, the caller's `state`, and a PKCE `S256` challenge.
2. `finish` posts the code and verifier to `<url>/oauth/token`, then with `Authorization: Bearer`:
   - `GET /api/v4/user` → `SignInIdentity` (numeric id as a string, `active` from `state`, `bot`;
     the email only when GitLab reports it confirmed);
   - for active, non-bot users, `GET /api/v4/projects?membership=true&min_access_level=N&simple=true`
     once per requested level (always including guest, 10), the levels side by side, 100 per
     page. When GitLab sends `x-total-pages` the remaining pages load 8 at a time, otherwise
     they follow `x-next-page`; at most `maxPages` pages per level (a warning is logged when cut
     short).
     Each project's level is the highest requested level it appears under.
3. The token is revoked (`POST /oauth/revoke`, failures ignored) and never stored. No refresh
   tokens are requested.

## GitLab application

Create a confidential application with redirect URI `<publicUrl>/api/auth/gitlab/callback`,
scopes `read_user` and `read_api`, and "Expire access tokens" on.
