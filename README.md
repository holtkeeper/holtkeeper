# Holtkeeper

A knowledge service for a fleet of Git repositories on GitLab and GitHub: it reads repositories and the packages they use, and serves what it learns to people and coding agents: package APIs and usages, AI code review, vulnerability audits, release assistance. It never builds repositories or runs their code. Web interface and MCP endpoint; Slack gets review status reactions, release announcements and security alerts.

Status: design. See the plan in [docs/PLAN.md](docs/PLAN.md).

Running it: one image for every role (`holtkeeper serve --role web|worker|scheduler|all`), as a single container, with Docker Compose or with the Helm chart — see [docs/deployment.md](docs/deployment.md).

Licensed under [MIT](LICENSE).
