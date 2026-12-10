# @holtkeeper/auth-none

`noAuth({ name? })` — no sign-in. Every request is the root user with every permission.

Only for local development (`examples/dev`) and tests. Never expose it: real instances use
[`usersAuth`](../../auth-users/docs/README.md) with GitLab sign-in.
