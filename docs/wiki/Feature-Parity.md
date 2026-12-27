# Feature parity with standard Checkmate

This is a substantial adaptation, not a drop-in replacement or an official upstream edition. It preserves much of the Checkmate 3.13.1 React application while replacing MongoDB, the Node API, and the original job queue. “Implemented” below means present in this source and covered at the stated local level; it does not mean every external provider has passed live verification.

## Coverage matrix

| Area | Status | Cloudflare-specific behavior or limitation |
|---|---|---|
| First superadmin and authentication | Native | Transactional bootstrap, signed tokens, revocable sessions, token-version invalidation |
| Invitations, roles, profiles, passwords | Native | Single-use invitations and recovery tokens; role-scoped administration |
| Email invitations and password recovery | Probe-backed | End-to-end email requires SMTP through the private node |
| HTTP/HTTPS uptime | Native or probe | Custom success codes, secrets, JSON/JMESPath and equality/substring matching, history, incidents, maintenance windows |
| WebSocket handshake | Native or probe | Execution location selectable where compatible |
| Heartbeats | Native | Worker endpoint, key hashing/rotation, heartbeat expiry and auto-creation limits |
| PageSpeed | Native or probe | Uses Google API; key/configuration and live API behavior must be tested |
| Globalping geo-checks | Native | Depends on the external Globalping service |
| Ping, arbitrary TCP/UDP, game servers | Probe-backed | Workers cannot open arbitrary outbound sockets |
| gRPC health and custom DNS | Probe-backed | Runs through the signed Node service |
| RE2 matching and TLS-ignore behavior | Probe-backed | Forces node execution for compatible monitor types |
| Capture CPU/memory/disk/network/temperature | Native for reachable agents; probe for private agents | Requires a Checkmate Capture HTTPS endpoint; host availability is deployment-specific |
| Docker status, health, details, logs | Probe-backed | Socket or Capture-backed; retained logs use R2; Docker socket access requires strict isolation |
| TLS certificates and WHOIS/domain expiry | Probe-backed | External registry/network behavior needs live testing |
| Notifications over HTTPS | Native | Slack, Discord, webhooks, Rocket.Chat, PagerDuty, Matrix, Teams, Telegram, Pushover, Signalgrid, Twilio, and ntfy implementations are present |
| SMTP notifications | Probe-backed | Requires arbitrary TCP connectivity unavailable in the Worker |
| Incidents and maintenance | Native | D1-backed history and current status |
| Tags and monitor organization | Native | Team-scoped tags and monitor assignment |
| Public/private status pages | Native | Slugs, exact custom domains, logos, themes, incidents, history, timezone-aware dates |
| Status-page tag grouping | Native extension | Ordered one-column sections, multi-tag display option, hidden-tag fallback, Untagged placement |
| Status-page custom CSS | Native with restrictions | External-resource restrictions are part of the security boundary |
| Import/export | Native, limited migration path | JSON monitor export/import where compatible; no automatic MongoDB migration |
| Administration and queue views | Different implementation | Cloudflare scheduler claims replace Redis queue semantics |
| Host/system diagnostics | Different implementation | D1/scheduler metrics replace MongoDB/host/V8 values; unavailable values are zero |
| Multi-location arbitrary Workers | Different implementation | Globalping is available; this edition has one optional `PROBE_URL`, not a general probe pool |
| Check intervals below one minute | Not supported | Minimum effective interval is one minute |
| Existing MongoDB data migration | Not automatic | Recreate users/settings/secrets/status pages deliberately and import compatible monitor JSON |
| Original Node/MongoDB deployment manifests | Not included | This release contains only the Worker/client/probe distribution |

## Verified locally versus externally

The repository verification workflow builds the client, Worker, and probe; type-checks server-side TypeScript; runs unit tests; and runs HTTP integration tests against real local D1/R2 emulation and the real Node probe.

Integration coverage includes:

- Secure first-admin registration and login
- Direct and private-loopback HTTP checks
- Switching execution runners and forced node execution
- Secret preservation in monitor and notification updates
- Published status pages, exact custom-host resolution, and tag-group ordering
- Heartbeats, invitations, roles, deletion cleanup, and security headers

Historical browser verification during development covered first-admin registration, logout/login, monitor creation, desktop/mobile rendering, and status-page tag-group configuration. Material future UI changes require fresh browser verification.

The following require separate staging/live acceptance tests because this repository's tests do not prove external delivery:

- Docker image build/runtime and externally hosted Tunnel/probe behavior
- SMTP and every third-party notification provider
- PageSpeed and Globalping APIs
- Capture agents and Docker daemon/socket/mTLS combinations
- WHOIS, certificate, game-server, gRPC, custom DNS, proxy, and RE2 behavior against real targets
- Cloudflare plan-specific resource limits, production cron volume, and custom domains in another account

## Migration advice

Run both editions in parallel during acceptance testing. Start with non-sensitive HTTP monitors, then notifications, status pages, and finally private/protocol checks. Do not point a repository-linked build at the new public template without pinning the intended existing D1/R2 resources and runtime origin.

Review [Architecture](Architecture.md), [Private monitoring node](Private-Monitoring-Node.md), and [Operations](Operations-and-Troubleshooting.md) before migrating production workloads.
