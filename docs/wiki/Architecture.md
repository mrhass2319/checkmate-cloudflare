# Architecture and resource usage

## Components

| Component | Responsibility |
|---|---|
| React client | Upstream-derived Checkmate interface built by Vite and served as Workers Static Assets |
| Hono Worker | Authentication, tenant-scoped API, monitor scheduling/execution, incidents, notifications, uploads, status pages, and diagnostics |
| D1 | Users, revocable sessions, encrypted application data, checks, incidents, rate limits, scheduler claims, and normalized status-page data |
| R2 | Status-page logos and retained Docker log payloads |
| Cron Trigger | One `* * * * *` scheduled event; selects and claims active due monitors |
| Private Node.js probe | Optional signed HTTPS service for protocols and private infrastructure that Workers cannot reach directly |
| Cloudflare Tunnel | Outbound-only connector from the private node to a public HTTPS origin Cloudflare can reach |

The client and API are deployed together. A separate Pages project is not required.

## Request and check flow

1. Static client requests are served as assets rather than rendered by application compute.
2. `/api/*`, `/config.js`, health/metrics endpoints, and upload routes run through the Worker.
3. Authentication uses signed tokens plus revocable server-side sessions and token versions.
4. Once per minute, D1 selects a bounded set of active due monitors and atomically claims them.
5. Compatible checks run directly from the Worker or through the configured private node.
6. Both paths normalize results into the same check, incident, and uptime records.
7. Notifications use HTTPS or direct TLS-protected SMTP. Private or legacy SMTP relays can still use the probe.
8. Public status pages read stored D1/R2 data. They never invoke the target or private node.

## Why Cloudflare Tunnel instead of WireGuard

A Worker cannot become a WireGuard peer. Cloudflare Tunnel runs on the private host, creates outbound connectivity, and exposes only the probe's HTTPS service. The Worker authenticates each probe operation independently of the Tunnel.

Tunnel connectivity alone is not application authorization. Every check/integration request carries an HMAC-SHA256 signature over a timestamp, nonce, and raw request body. The probe enforces a five-minute timestamp window and process-local nonce replay rejection. Use one active probe per `PROBE_SECRET` unless replay state is redesigned for a distributed deployment.

## Minimal Worker usage

- Exactly one scheduled event per minute, not one Worker per monitor or group
- Only active due monitors are selected; paused and non-due monitors do not cause target requests
- Atomic claims reduce duplicate concurrent execution
- Default batch limit 100 and concurrency limit 6, both bounded in code
- Probe execution moves arbitrary protocol/network work off Worker CPU
- Reduced snapshots for hardware lists and dashboard responses; larger history loaded on demand
- HTTP inspection capped at 2 MiB and probe responses capped at 8 MiB
- Bounded request bodies, uploads, concurrency, and log counts
- Hourly cleanup of expired check history, Docker logs, sessions, and rate-limit rows
- Thirty-second public status-page cache with 60-second stale-while-revalidate
- Immutable caching for hashed static assets
- No Durable Objects, Queues, MongoDB, Redis, or always-on control-plane server

A one-minute cron creates 43,200 scheduled invocations in a 30-day month before ordinary HTTP traffic. That is an invocation count, **not a price quote**. Actual usage and charges depend on plan, CPU time, target requests, D1/R2 operations, retention, and external providers. Review current Cloudflare limits and pricing for your account.

If more monitors are due than one batch can process, remaining checks run in later invocations. Sub-minute intervals are not supported; the minimum effective monitor interval is one minute.

## Data and secrets

Credentials are encrypted with AES-256-GCM before storage and secret values are write-only in API responses. Passwords use PBKDF2-SHA256 with per-password salts. The encryption key is a Worker secret, not a D1 value.

The D1 schema and ordered migrations are under `worker/migrations/`. Add new migrations rather than rewriting deployed ones. A Worker code rollback does not roll back schema/data changes.

Existing MongoDB data is not migrated automatically. Use Checkmate's JSON monitor export/import where applicable and recreate users, secrets, status pages, and settings deliberately.

## Diagnostics differences

Cloudflare diagnostics replace MongoDB and host-specific Node metrics with D1 counts and scheduler state. Host/V8 values unavailable in the Worker are reported as zero rather than fabricated. Queue views represent the Cloudflare scheduler, not upstream's MongoDB-backed job queue.

## Failure behavior

- A failed target or private node creates failed checks according to existing thresholds; it does not take down the public control plane.
- Existing public history remains available from D1/R2 when a node or target is unavailable.
- An unconfigured custom hostname returns status-page not found rather than silently exposing the admin application.
- A readiness failure indicates configuration or D1 problems; liveness alone does not prove monitoring readiness.
