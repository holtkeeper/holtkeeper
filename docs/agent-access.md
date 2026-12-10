# Agent access

An AI agent with a browser can drive the web UI like any user: open pages, run analyses, edit settings. People sign in with GitLab; an agent instead gets its own agent account (a user without a GitLab identity) and a single-use login link, and every action it takes is attributed to it in Settings › Audit log.

This needs `users` sign-in (see [@holtkeeper/auth-users](../packages/auth-users/docs/README.md)) and `server.publicUrl`. The commands run wherever the config and its secrets are, which makes whoever runs them an operator: they skip the checks of the web UI. Full reference: [`holtkeeper users`](../apps/cli/docs/README.md#users-action). Admins can do the same in Settings › People & access (**Add agent account**, **Issue login link**).

## 1. Create the account

Once per instance:

```sh
holtkeeper users add Claude --admin
```

`--admin` gives the `admin` preset: every action on everything. Without it the account gets the `viewer` preset, which reads everything and changes nothing. `holtkeeper users list` shows who exists.

## 2. Issue a login link

Each time the agent needs a session:

```sh
holtkeeper users login-link Claude --ttl 15m
```

It prints `https://<publicUrl>/api/auth/link/<token>/login`. The link works once and only until it expires (`15m` by default). Treat it like a password: hand it straight to the agent's browser and keep it out of chats, logs and tickets. Login links are only for agent accounts: people with a GitLab identity are refused.

In Kubernetes, run the command in a web pod, which has the config and the store's secrets:

```sh
kubectl -n holtkeeper exec deploy/holtkeeper-web -- \
  holtkeeper users login-link Claude -c /app/config/holtkeeper.config.ts
```

## 3. Open it in the agent's browser

Opening the link sets the session cookie and redirects to `/`. From then on the agent is signed in for 12 hours on that browser, and `GET /api/me` returns its principal. That is the quickest check that the session works. The same cookie authenticates the JSON API, so `fetch('/api/...')` from the page works too.

A used or expired link redirects to `/?signin=link-used` or `/?signin=link-expired`, and the sign-in page says so: issue a new one.

## Audit and revocation

- Settings › Audit log records `user.created` and `user.link_issued` with actor `cli`, then `user.login` (method `link`) and everything the agent does under its own user id.
- To end the agent's sessions, disable the account or change its preset in the web UI. Both bump its `sessionVersion`, so existing cookies and tokens stop working at once.
- `POST /api/auth/logout` ends the session on that browser only.
- To remove the agent for good, delete its account: **Delete** in its sheet, or `holtkeeper users delete Claude`. Its sessions and tokens stop working at once; the audit log keeps what it did and records `user.deleted`.

## In Settings › People & access

The agent's account is a row with the role Agent and "Agent account" instead of a GitLab username (accounts from before GitLab sign-in read Legacy and "Legacy account" instead, and **Delete legacy accounts** in the section's ⋯ menu removes them without touching agents); its repositories read "Reads everything" for the viewer preset. Last seen moves with its signed-in requests (at most once a minute), and its sheet's Activity tab lists what it did.
