# Agent and maintainer guide

This file describes the actual repository architecture and the invariants that changes must preserve. It applies to the entire tree.

## Project identity

This is an independent Cloudflare Workers adaptation of BlueWave Labs Checkmate 3.13.1, not the upstream Node/MongoDB distribution. Preserve upstream copyright, license, NOTICE, attribution, and third-party asset notices. Do not remove or replace the AGPL license. Do not claim that unverified integrations or all upstream features are supported.

## Layout

- `client/`: upstream-derived React 18, TypeScript, Vite, Redux, and MUI application. Built files are served as Workers Static Assets.
- `worker/`: Hono API, authentication, D1 persistence, scheduler, checks, notifications, incidents, status pages, uploads, and migrations.
- `worker/migrations/`: ordered, idempotently applied D1 SQL migrations. Never edit a migration that may already be deployed; add a new one.
- `probe/`: Node.js 24/Docker service for arbitrary protocols, private targets, SMTP, Docker, WHOIS, and certificates. `probe/src/vendor/` contains upstream-derived providers.
- `scripts/`: dependency bootstrap, private build-time configuration, and release-file checks.
- `docs/wiki/`: source copies of the setup and operations wiki.
- `.github/workflows/verify.yml`: clean build and test pipeline; it does not deploy production.

## Setup and verification

Use Node.js 24+ and npm 11+.

```bash
npm run setup
cp .dev.vars.example worker/.dev.vars
# Replace every example secret with an independent generated value.
npm run d1:migrate:local
npm run dev
```

Before completing a code change, run:

```bash
npm run build
npm run typecheck
npm test
npm run test:integration
npm run check:release
```

`npm run verify` runs the same complete sequence. Integration tests start the real Worker against local D1/R2 emulation and the real Node probe; do not replace them with mocks when modifying API behavior. Browser checks are also required for material UI, routing, or responsive-layout changes.

## Non-negotiable invariants

### Security and privacy

- Never commit `.dev.vars`, `.env`, `private-node.env`, account tokens, real database IDs supplied privately, personal deployment origins, private keys, logs, or runtime state.
- Keep `JWT_SECRET`, `ENCRYPTION_KEY`, `PROBE_SECRET`, SMTP credentials, and third-party tokens independent. Never expose stored credentials in API responses or client logs.
- Preserve tenant scoping and role checks on every resource mutation and privileged read. Bootstrap, invitation, recovery-token, and heartbeat-key operations must remain race-safe.
- `CLIENT_HOST` is the explicit admin origin. Do not derive it from arbitrary request hosts or put status-page hostnames in it.
- Production origins and private-node connections use HTTPS. Plain HTTP is loopback-only for local development.
- Probe requests require an HMAC signature over timestamp, nonce, and raw body; retain timestamp bounds, nonce replay rejection, and response/body limits.
- Treat monitoring targets as administrator-selected network reach. Do not weaken network isolation or expose Docker/Capture endpoints to the public internet.
- Keep telemetry and request logging disabled by default. Error logs must not contain secrets, request bodies, tokens, or credentials.

### Scheduling and Cloudflare usage

- Use one cron invocation per minute, not one scheduled Worker per monitor or status-page group.
- Select only active due monitors and retain atomic scheduler claims. Keep batch size, concurrency, timeouts, inspection sizes, and uploads bounded.
- Do not introduce Durable Objects, Queues, an always-on Worker, MongoDB, or Redis without an explicit architectural request.
- Static assets should remain static. Public status pages use short-lived caching; authenticated/configuration responses remain `no-store`.
- Checks below one-minute intervals are unsupported. Document any change to this model and its cost implications.

### Routing and status pages

- The configured admin origin always renders the admin application.
- An attached custom hostname resolves only its exact matching published status page. An unconfigured hostname must not silently render the admin panel.
- Public status-page requests read normalized D1/R2 data and never invoke the private node or monitored target.
- Tag grouping is optional and backward-compatible. Preserve explicit section order, alphabetical fallback, hidden-tag fallthrough, unique-monitor status/count semantics, and configurable Untagged placement.
- Repeated monitors in multiple tag sections must not inflate overall monitor counts. Preserve the existing monitor-card styling and one-column group layout.

### Deployment and source control

- `worker/wrangler.jsonc` is the sanitized public template. Keep account-specific values out of Git.
- Private repository-linked builds may provide `CHECKMATE_D1_DATABASE_ID`, `CHECKMATE_R2_BUCKET_NAME`, `CHECKMATE_CLIENT_HOST`, `CHECKMATE_PROBE_URL`, `CHECKMATE_PROBE_VPC_SERVICES`, and `CHECKMATE_RETENTION_DAYS`. The configuration script applies these without printing values.
- `npm run deploy` builds, rejects local/example production origins, applies migrations, and deploys. Do not add an unguarded production deployment to pull-request CI.
- Do not overwrite a live database binding or dashboard-specific runtime setting with template defaults. Verify build settings before every production connection or deployment.
- Preserve unrelated Cloudflare settings when changing build configuration. Secret values are not retrievable and must never be invented.

## Change discipline

- Make the smallest coherent change and retain upstream conventions in the client.
- Update API validation, tenant authorization, tests, and documentation together.
- Treat feature support claims as evidence-gated: distinguish unit/integration verification from live third-party verification.
- Do not change a live Worker, DNS route, resource binding, or production database as a side effect of local development or documentation work.
- Review `git diff --check`, the complete staged file list, and the release scan before publishing.

## Attribution

When copying additional upstream code, retain its copyright and license notices and record the source in `NOTICE` where appropriate. For third-party assets, retain the asset-specific license in addition to the project license.
