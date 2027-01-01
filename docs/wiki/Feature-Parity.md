# Feature parity with standard Checkmate

This is a substantial adaptation, not a drop-in replacement or an official upstream edition. It preserves much of the Checkmate 3.13.1 React application while replacing MongoDB, the Node API, and the original job queue. “Implemented” below means present in this source and covered at the stated local level; it does not mean every external provider has passed live verification.

## Coverage matrix

| Area | Status | Cloudflare-specific behavior or limitation |
|---|---|---|
| First superadmin and authentication | Native | Transactional bootstrap, signed tokens, revocable sessions, token-version invalidation |
| Invitations, roles, profiles, passwords | Native | Single-use invitations and recovery tokens; role-scoped administration |
| Email invitations and password recovery | Native or probe | Direct public SMTP, Resend HTTPS, or the legacy private-node transport |
| Branded HTML email templates | Native extension | Responsive, table-based HTML with dark-mode hints and a plain-text alternative for resets, invitations, alerts and subscriber emails; admins can edit each template's logo, subject, heading, text and footer with live preview and test send (Settings → Email → Email templates) |
| HTTP/HTTPS uptime | Native or probe | Custom success codes, secrets, JSON/JMESPath and equality/substring matching, history, incidents, maintenance windows |
| WebSocket handshake | Native or probe | Execution location selectable where compatible |
| Heartbeats | Native | Worker endpoint, key hashing/rotation, heartbeat expiry and auto-creation limits |
| PageSpeed | Native or probe | Uses Google API; key/configuration and live API behavior must be tested |
| Globalping geo-checks | Native | Depends on the external Globalping service |
| Public TCP ports | Native or probe | Direct Worker TCP; Cloudflare blocks destinations including private IPs, Cloudflare IPs, and port 25 |
| Ping, UDP game servers | Managed or probe | Set `GLOBALPING_TOKEN` and select Worker for public ping; raw ICMP/UDP and private targets require the node |
| gRPC health and custom DNS | Native subset or probe | Public HTTPS binary gRPC-Web and DNS over HTTPS; native gRPC and raw DNS against a resolver IP remain node-backed |
| RE2 matching and TLS-ignore behavior | Native subset or probe | Worker RE2 matching is bounded; TLS-ignore and custom proxies still require the node |
| Capture CPU/memory/disk/network/temperature | Native for reachable agents; probe for private agents | Requires a Checkmate Capture HTTPS endpoint; host availability is deployment-specific |
| Docker status, health, details, logs | Native subset or probe | Worker can read an authenticated HTTPS Capture `/metrics/docker` endpoint. Direct socket access and Docker logs still require the isolated node. |
| TLS certificates and domain expiry | Native subset or probe | HTTPS RDAP and optional Browser Run for the public edge certificate; unknown RDAP results can fall back to the configured probe |
| Notifications over HTTPS | Native | Slack, Discord, webhooks, Rocket.Chat, PagerDuty, Matrix, Teams, Telegram, Pushover, Signalgrid, Twilio, and ntfy implementations are present |
| SMTP notifications | Native or probe | Implicit TLS or authenticated STARTTLS to a public SMTP submission endpoint; no Worker port 25 or clear-text SMTP |
| Incidents and maintenance | Native | D1-backed history and current status |
| Tags and monitor organization | Native | Team-scoped tags and monitor assignment |
| Public/private status pages | Native | Slugs, exact custom domains, logos, themes, incidents, history, timezone-aware dates |
| Status-page email subscriptions | Native extension | Double opt-in sign-up for visitors; outage, recovery and maintenance emails; one-click unsubscribe. Requires system email |
| Status-page tag grouping | Native extension | Ordered one-column sections, multi-tag display option, hidden-tag fallback, Untagged placement |
| Status-page custom CSS | Native with restrictions | External-resource restrictions are part of the security boundary |
| Import/export | Native, limited migration path | JSON monitor export/import where compatible; no automatic MongoDB migration |
| Administration and queue views | Different implementation | Cloudflare scheduler claims replace the upstream MongoDB-backed job queue |
| Host/system diagnostics | Different implementation | D1/scheduler metrics replace MongoDB/host/V8 values; unavailable values are zero |
| Multi-location arbitrary Workers | Different implementation | Globalping is available; admins can register multiple private nodes (Tunnel HTTPS or Workers VPC) and assign monitors to them; this is not an automatic multi-location pool |
| Check intervals below one minute | Not supported | Minimum effective interval is one minute |
| Existing MongoDB data migration | Not automatic | Recreate users/settings/secrets/status pages deliberately and import compatible monitor JSON |
| Original Node/MongoDB deployment manifests | Not included | This release contains only the Worker/client/probe distribution |

## Running on Workers Free

- The cron defaults to four due monitors and two concurrent checks per invocation. Start with five-minute intervals for noncritical checks, monitor scheduler lag, and confirm the real write volume and CPU usage before increasing the batch. A check typically writes a claim, check history, monitor statistics, and monitor state; indexes and retention add writes.
- [Workers Free limits](https://developers.cloudflare.com/workers/platform/limits/) include 10 ms CPU per cron invocation, 50 external subrequests per invocation, and six simultaneous outgoing connections. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) includes 100,000 rows written/day on Free. [R2 Standard](https://developers.cloudflare.com/r2/pricing/) can incur charges above its included allowance.
- Status-page subscriber emails are queued in D1 and sent by the cron in small batches (`SUBSCRIBER_EMAIL_BATCH`, default 5 per minute, maximum 25), so an announcement to many subscribers is spread over several minutes. Every email is one external subrequest. Your email provider's own sending limits also apply.
- Globalping is optional and receives public targets only. Its quota is per probe test; missed or rate-limited measurements leave the last confirmed state unchanged. DoH defaults to Cloudflare; a custom endpoint must accept binary DNS over HTTPS. Both protocols have separate provider limits.
- For a gRPC-Web gateway, select **Cloudflare Worker**, use the HTTPS gateway base URL and its public port (normally 443), and route `grpc.health.v1.Health/Check` through the gateway in binary mode. For Capture Docker, use the HTTPS `/metrics/docker` endpoint, provide the Capture secret, and select **Cloudflare Worker**. Keep the raw Docker API inaccessible from the public Internet.
- For infrequent public certificate lookups, opt in with `CHECKMATE_CERTIFICATE_BROWSER=true` as a build variable (or configure the `CERTIFICATE_BROWSER` Browser Run binding in your own Wrangler config). [Browser Run Free](https://developers.cloudflare.com/browser-run/limits/) includes 10 browser-minutes/day. The displayed certificate is the one the browser sees, not necessarily a CDN-backed site's origin certificate.
- Keep high-frequency PageSpeed, unrestricted private networking, raw UDP, and periodic browser inspection out of the default free configuration. For a service you control, an authenticated HTTPS readiness endpoint or a heartbeat is preferable to exposing a native daemon. Neither provides the same protocol-level evidence as a direct check.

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
