<div align="center">
  <img src="client/public/checkmate_favicon.svg" width="76" alt="Checkmate logo" />

  # Checkmate for Cloudflare Workers

  **Edge-native monitoring. Private-network reach. One familiar control plane.**

  A Cloudflare-native adaptation of [BlueWave Labs Checkmate](https://github.com/bluewave-labs/Checkmate) 3.13.1, built with Workers, D1, R2, Static Assets, and Cron Triggers.

  [![Verify](https://github.com/mrhass2319/checkmate-cloudflare/actions/workflows/verify.yml/badge.svg)](https://github.com/mrhass2319/checkmate-cloudflare/actions/workflows/verify.yml)
  [![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-13715B.svg)](LICENSE)
  [![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
  [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F6821F?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)

  [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mrhass2319/checkmate-cloudflare)

</div>

> **Independent adaptation:** this is not an official Cloudflare or BlueWave Labs distribution. It preserves the Checkmate interface and AGPL license while replacing the MongoDB/Node.js control plane. Review the [feature comparison](docs/wiki/Feature-Parity.md) before migrating.

## Why this edition

- **Operate without a control-plane server.** The React application, API, authentication, monitoring scheduler, incidents, and public status pages run on Cloudflare.
- **Keep private targets private.** An optional authenticated Node.js probe reaches internal services through Cloudflare Tunnel without inbound firewall rules.
- **Control edge usage.** One cron event claims due monitors each minute; checks are bounded, static assets bypass application compute, and public pages use short-lived caching.
- **Publish on your domains.** Keep the admin panel on its configured origin while mapping any number of attached, unique status-page hostnames within Cloudflare and application limits.
- **Retain the Checkmate experience.** Uptime, infrastructure, incidents, notifications, maintenance windows, themes, tags, and configurable status-page groups use the familiar UI.

## Deployment in three steps

1. Select **Deploy to Cloudflare** above. Cloudflare clones the repository and guides you through provisioning the Worker, D1 database, R2 bucket, and application secrets.
2. Set `CLIENT_HOST` to the final HTTPS admin origin, generate independent `JWT_SECRET` and `ENCRYPTION_KEY` values, and deploy. The deploy command applies idempotent D1 migrations before publishing.
3. Open `/readyz`, then `/register`. **The first successful registration becomes the initial superadmin.** Complete it immediately on your own admin origin.

The default configuration is for local development and intentionally refuses deployment with a loopback or documentation-only admin origin. The Deploy button is a guided setup, not permission to reuse the example secrets. See [Cloudflare Workers deployment](docs/wiki/Cloudflare-Workers.md) and [first setup](docs/wiki/First-Setup.md) for exact commands, private build overrides, and recovery guidance.

## Architecture

```text
Browser ───────► Cloudflare Static Assets (React client)
                    │
                    ▼
              Checkmate Worker ◄──────── Cron Trigger (once per minute)
                 │       │
             D1  │       │  R2
          users, checks, │  logos and retained logs
          incidents, etc.│
                         ▼
             Authenticated HTTPS private-node API
                         │
                  Cloudflare Tunnel
                         │
               Node.js / Docker protocol probe
                         │
          Private HTTP, TCP, UDP, DNS, Docker, SMTP…
```

The Worker stores normalized results from both execution paths in the same D1 tables. Public status-page requests read stored results and R2 assets; they never call the private node or monitored targets. Read the [architecture guide](docs/wiki/Architecture.md).

## What works where

| Capability | Cloudflare Worker | Optional private node |
|---|:---:|:---:|
| Accounts, invitations, roles, incidents, tags, settings | ✅ | — |
| HTTP(S), WebSocket handshake, heartbeat, Globalping, PageSpeed API | ✅ | Selected checks can be node-routed |
| Uptime history, notifications over HTTPS, public status pages | ✅ | Results flow back to D1 |
| Capture hardware and container telemetry | ✅ for reachable HTTPS agents | ✅ for private agents |
| Public ping, TCP, gRPC-Web, DNS, and RE2 matching | ✅ with protocol-specific limits | ✅ for private targets and native protocols |
| Docker socket/mTLS, raw UDP, and private TLS inspection | — | ✅ |
| Public certificate and domain expiry | ✅ optional Browser Run and RDAP | ✅ TLS inspection and WHOIS |
| Email alerts, invitations, and password recovery | ✅ secure SMTP or Resend HTTPS | ✅ for legacy or private SMTP relays |
| Multiple exact-match status-page hostnames | Within platform/account limits | No node involvement |

✅ means implemented in this source tree, **not a guarantee that every external provider has passed a live production test**. Ping, protocols, SMTP, Capture, Docker, WHOIS, certificate, Globalping, and third-party notification delivery should be tested against your own infrastructure. See the complete [feature parity and limitations matrix](docs/wiki/Feature-Parity.md).

## Local quickstart

Requirements: Node.js 24+, npm 11+, and optionally Docker for the private node.

```bash
git clone https://github.com/mrhass2319/checkmate-cloudflare.git
cd checkmate-cloudflare
npm run setup
cp .dev.vars.example worker/.dev.vars
```

Replace both example secrets in `worker/.dev.vars` using independent values:

```bash
openssl rand -base64 48  # JWT_SECRET
openssl rand -base64 32  # ENCRYPTION_KEY: exactly 32 bytes, Base64-encoded
```

Then initialize local storage and start the application:

```bash
npm run d1:migrate:local
npm run dev
```

Open `http://127.0.0.1:8787/register`. The default `CLIENT_HOST` is loopback-only for development; configure your real HTTPS origin before deployment. Full instructions are in [Local development](docs/wiki/Local-Development.md).

## Status pages, without admin-route surprises

Each published page has a standard `/status/public/<slug>` URL and may also have an exact custom hostname. Attach that hostname to the same Worker as a Cloudflare Custom Domain, then save the identical hostname in the status-page editor. The request host selects the published page; an unconfigured hostname does not fall back to the admin panel.

Tags can organize selected monitors into ordered, one-column sections while preserving the existing card design. Configure grouping under **Status pages → Configure → Tag groups**. See [Status pages and custom domains](docs/wiki/Status-Pages.md).

## Private infrastructure monitoring

Cloudflare Tunnel is the supported connector because Workers cannot join a WireGuard network. The private node makes an outbound Tunnel connection; the Worker sends bounded, signed HTTPS requests to it. HMAC-SHA256 signatures cover a timestamp, nonce, and raw request body, with replay protection and independent secrets.

Follow the [private monitoring node guide](docs/wiki/Private-Monitoring-Node.md) for private targets or Docker socket access, and the [email setup guide](docs/wiki/Operations-and-Troubleshooting.md) for SMTP.

## Security by default

- PBKDF2-SHA256 password hashing, revocable sessions, and token-version invalidation
- AES-256-GCM encryption for stored credentials and write-only secret fields
- Tenant-scoped resources, role checks, strict input limits, and origin enforcement
- Restrictive security headers, disabled telemetry and request logging by default
- Signed private-node requests, timestamp validation, and nonce replay rejection
- Atomic scheduler claims, bounded checks and uploads, and short-lived public caching

No software can guarantee absolute security. Protect Cloudflare with phishing-resistant MFA, isolate the probe, back up `ENCRYPTION_KEY` offline, and review the [security guide](SECURITY.md). Report vulnerabilities privately through [GitHub Security Advisories](https://github.com/mrhass2319/checkmate-cloudflare/security/advisories/new).

## Verify and contribute

```bash
npm run verify
```

This builds all three packages, type-checks the Worker and probe, runs unit and real local D1/R2 integration tests, and checks release files for local state and common credential formats. GitHub Actions repeats verification on pushes and pull requests. Contributions are welcome; read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md).

## Documentation

Start with the [project wiki](https://github.com/mrhass2319/checkmate-cloudflare/wiki); editable source copies live in `docs/wiki/`:

- [First setup and recovery](docs/wiki/First-Setup.md)
- [Cloudflare Workers deployment and Git builds](docs/wiki/Cloudflare-Workers.md)
- [Architecture and resource usage](docs/wiki/Architecture.md)
- [Private monitoring node](docs/wiki/Private-Monitoring-Node.md)
- [Status pages and custom domains](docs/wiki/Status-Pages.md)
- [Feature parity](docs/wiki/Feature-Parity.md)
- [Operations and troubleshooting](docs/wiki/Operations-and-Troubleshooting.md)

## License and attribution

This adaptation is based on **[Checkmate](https://github.com/bluewave-labs/Checkmate) by BlueWave Labs**, version 3.13.1 source. The upstream project and this adaptation are distributed under the **GNU Affero General Public License v3**; the complete license is preserved in [LICENSE](LICENSE). Upstream and third-party notices are retained in [NOTICE](NOTICE) and `client/NOTICE`.

If you modify and make this application available over a network, review and comply with the AGPL's corresponding-source obligations. This repository is a standalone adaptation with upstream attribution, not a GitHub fork relationship. Citation metadata is available in [CITATION.cff](CITATION.cff).
