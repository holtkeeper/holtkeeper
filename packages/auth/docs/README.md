# @holtkeeper/auth

The contract every sign-in method implements, plus shared helpers for sessions.

## AuthProvider

```ts
interface AuthProvider {
  readonly name: string
  authenticate(request: Request): Promise<Principal | undefined>
  handle?(
    request: Request,
    path: string,
    principal: Principal | undefined,
  ): Promise<Response | undefined>
  info(): AuthInfo
  start?(): Promise<string[]>
  signIn?: {
    provider: string
    url: string
    manageRole?: ManageRole
    connect?: { path: string; writeAccess: boolean; revoke(token: string): Promise<void> }
  }
  accessChanged?(userId: string): void
  attach?(host: AuthHost): void
  principalFor?(id: string): Promise<Principal | undefined>
  accountOf?(id: string): Promise<SignInAccount | undefined>
}
```

- The server asks the configured provider who each request comes from. `undefined` means anonymous; the API answers `401` where a principal is needed.
- `handle` serves the provider's own endpoints under `/api/auth/*`; `path` is what follows `/api/auth` (`/gitlab/login`, `/me`, `/admin/users`). It uses plain `Request`/`Response`, so providers do not depend on the server framework.
- `info()` tells the UI which sign-in buttons to show (`{ kind: 'oauth', id, label, url }`) and where to log out.
- `start()` runs once at server start and returns lines to log.
- `signIn` names the forge people sign in with (`{ provider: 'gitlab', url }`), so the server can match it against the panel forges.
- `attach(host)` is called once by the server: `AuthHost.trackedRepos(signIn, paths)` maps forge paths to the tracked repositories they are, `forgeMatches(signIn)` says whether any panel forge serves the sign-in forge, and `forgetUser(userId)` drops what the server keeps for a deleted user outside the user store (tokens, preferences, snoozes).
- `signIn.connect` is there when people can connect their own forge account to add repositories: the path that starts it (`returnTo`, `access=write`), whether write access can be asked for, and how to revoke a token. The provider hands the token to `AuthHost.keepConnection(userId, { token, access })`; the server seals it for a short time. Without `keepConnection` nothing is offered.
- `accessChanged(userId)` is called after the server changed a person's stored repository access, so it applies at once.
- `principalFor(id)` is the current principal of a stored user (tokens and merge request commands act as it); `accountOf(id)` is their sign-in account and whether they are a super admin, for `/api/me`.

## OAuthSignIn

The sign-in half of an OAuth forge, implemented by [`@holtkeeper/auth-gitlab`](../../auth-gitlab/docs/README.md):
`authorizeUrl({ state, codeChallenge, redirectUri })` and `finish({ code, codeVerifier, redirectUri })`, which exchanges the code and returns an `OAuthSignInResult`: the person (`SignInIdentity`: numeric id, username, name, confirmed email, avatar, active and bot flags), `memberships({ levels?, signal?, onProgress? })` listing the repositories they are a member of with their access level (progress reports distinct repositories read so far and the total when known), and `release()`. The token lives in memory only, from `finish` until `release`, which revokes it; the caller releases on every path (success, failure, timeout). The forge token is never stored.

`authorizeUrl` takes `access: 'write'` when `writeAccess` is set. `handOver()` on a result gives the token to the caller, after which `release` does nothing and the caller must `revoke` it.

## Providers

| Package                                                     | Who signs in                                                               |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- |
| [`@holtkeeper/auth-none`](../../auth-none/docs/README.md)   | Nobody: every request is root. Local development and tests only            |
| [`@holtkeeper/auth-users`](../../auth-users/docs/README.md) | People with GitLab, access from their GitLab roles; agent accounts by link |

## Testing

`@holtkeeper/auth/testing` exports `testAuth({ roles, defaultGrants, grants, ... })` for tests: the user comes from `x-forwarded-user` (name, email and groups headers optional) and grants from `roles` by group. It trusts the headers blindly and is never exported from the main entry.

## Helpers

- `createSessionCodec(secret)` — stateless HMAC-SHA256 signed tokens with expiry for session cookies. Payloads are readable by clients; never put secrets in them.
- `readCookie`, `sessionCookie` (HttpOnly, SameSite=Lax, Secure by default), `clearCookie`.
- `safeEqual(a, b)` — constant-time comparison of secrets.
- `json(body, init)` — JSON responses for provider endpoints.
