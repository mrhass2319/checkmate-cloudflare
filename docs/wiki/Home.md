# Checkmate for Cloudflare Workers wiki

Operational documentation for the independent Cloudflare Workers adaptation of [BlueWave Labs Checkmate](https://github.com/bluewave-labs/Checkmate) 3.13.1.

## Start here

1. [Cloudflare Workers deployment](Cloudflare-Workers.md) — Deploy button, manual setup, D1/R2, secrets, migrations, and repository-linked builds.
2. [First setup](First-Setup.md) — Secure bootstrap, first superadmin, invitations, initial checks, and recovery essentials.
3. [Feature parity](Feature-Parity.md) — What is native, what requires the probe, and what remains different or unverified.

## Operate

- [Architecture](Architecture.md) — Components, data flow, scheduling, and resource usage.
- [Status pages](Status-Pages.md) — Exact custom domains, public caching, privacy, and tag-grouped monitor sections.
- [Private monitoring node](Private-Monitoring-Node.md) — Cloudflare Tunnel, signed requests, supported protocols, Docker, and isolation.
- [Local development](Local-Development.md) — Clean setup, secrets, local D1/R2, probe, and verification.
- [Operations and troubleshooting](Operations-and-Troubleshooting.md) — Health checks, upgrades, backups, common errors, and usage tuning.

## Security and governance

- [Repository security policy](../../SECURITY.md)
- [Maintainer and agent guide](../../AGENTS.md)
- [Contribution guide](../../CONTRIBUTING.md)
- [Upstream attribution and notices](../../NOTICE)
- [AGPL v3 license](../../LICENSE)

> **Before exposing a new deployment:** replace every example secret, set the real admin HTTPS origin, verify `/readyz`, complete first-superadmin registration immediately, and read the private-node isolation guidance before monitoring internal infrastructure.

## Verification vocabulary

- **Implemented:** code and local tests cover the behavior.
- **Probe-backed:** the Worker delegates execution to the optional authenticated Node.js service.
- **Externally unverified:** an integration is implemented but requires a live account/provider/target to prove end-to-end delivery.
- **Different:** the capability exists with Cloudflare-specific behavior or limitations.

Do not interpret a UI control or an implemented provider as proof of a successful live third-party integration. Test your own deployment before relying on it for incident response.
