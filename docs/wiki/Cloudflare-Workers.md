# Cloudflare Workers deployment

This edition uses one Worker with Static Assets, one D1 database, one R2 bucket, and a once-per-minute Cron Trigger. A separate Cloudflare Pages project, MongoDB, Redis, Durable Objects, and Queues are not required.

## Prerequisites

- A Cloudflare account with permission to create Workers, D1, and R2 resources
- A public HTTPS admin origin: either the assigned `workers.dev` URL or an admin Custom Domain
- Node.js 24+ and npm 11+ for local/manual builds
- Independent secrets generated locally; never reuse examples or the probe secret

## Option A: Deploy to Cloudflare button

Use the button in the [repository README](../../README.md). Cloudflare's deployment flow clones this public repository into your Git provider, reads `worker/wrangler.jsonc`, provisions supported resources, and configures Workers Builds.

### Values to supply

| Setting | Required value |
|---|---|
| Worker/resource names | Your preferred unique names; keep binding names `DB`, `FILES`, and `ASSETS` unchanged |
| `CLIENT_HOST` | Final admin HTTPS origin, without a path, such as `https://checkmate.example.com` |
| `JWT_SECRET` | Independent output from `openssl rand -base64 48`, or another cryptographically random value of at least 32 bytes |
| `ENCRYPTION_KEY` | Independent output from `openssl rand -base64 32`; this is exactly 32 random bytes encoded as Base64 |

`CLIENT_HOST` is the admin panel, **not** a public status-page hostname. The public template deliberately contains a loopback development origin, and the deployment script rejects loopback and documentation-only origins. Replace it during setup or in the cloned repository before deploying.

Cloudflare may write newly provisioned resource IDs into the cloned repository's Wrangler configuration. Review that repository's visibility and do not copy another deployment's database ID into the public template.

### What the deploy command does

The root `deploy` script:

1. Installs missing locked dependencies and builds the client, Worker, and probe.
2. Applies any private build-time configuration overrides without printing their values.
3. Rejects a missing, loopback, or example production admin origin.
4. Applies D1 migrations using the `DB` binding.
5. Deploys the Worker with `worker/wrangler.jsonc`.

Migrations are applied before every deployment and should remain additive. After deployment, continue with [first setup](First-Setup.md).

## Option B: Manual deployment

Clone and install:

```bash
git clone https://github.com/mrhass2319/checkmate-cloudflare.git
cd checkmate-cloudflare
npm run setup
npx wrangler login
```

### 1. Create storage

```bash
npx wrangler d1 create checkmate
npx wrangler r2 bucket create checkmate-files
```

Copy the returned `database_id` into the `DB` entry in `worker/wrangler.jsonc`. This is your deployment's private configuration; do not commit it to the public template. The R2 bucket name defaults to `checkmate-files` and can be changed in the same file.

Newer Wrangler versions can automatically provision D1/R2 during `wrangler deploy`, but this project's deploy command runs migrations **before** deployment. Creating the resources and supplying the D1 ID explicitly is therefore the reliable manual path.

### 2. Set the admin origin

In `worker/wrangler.jsonc`, replace:

```jsonc
"CLIENT_HOST": "http://127.0.0.1:8787"
```

with your final origin:

```jsonc
"CLIENT_HOST": "https://checkmate.example.com"
```

Use HTTPS without a path, credentials, query, or fragment. Keep `TELEMETRY_ENABLED` as `false` unless you explicitly want application telemetry. The supplied configuration disables Worker observability to avoid request URLs appearing in logs.

### 3. Configure secrets

Create a protected, ignored secrets file for the first deployment:

```bash
cp .dev.vars.example worker/.dev.vars
chmod 600 worker/.dev.vars
openssl rand -base64 48
openssl rand -base64 32
```

Put the first generated value in `JWT_SECRET` and the second in `ENCRYPTION_KEY`. Do not place these values in `vars`, `.dev.vars.example`, client environment variables, GitHub Actions logs, or source control. Back up `ENCRYPTION_KEY` securely offline. Losing it makes stored notification, proxy, SMTP, monitor, PageSpeed, and Docker private-key credentials undecryptable. Changing it requires re-entering those credentials.

Private nodes are added in Settings → Private nodes, each with its own independent signing secret stored encrypted in D1, as described in the [private-node guide](Private-Monitoring-Node.md). The legacy `PROBE_URL`/`PROBE_SECRET` Worker settings still work as a read-only fallback node. An optional Google PageSpeed key can be stored as `PAGESPEED_API_KEY`.

### 4. Verify, migrate, and deploy

For the **first** deployment of a new Worker:

```bash
npm run verify
npm run deploy:initial
```

`deploy:initial` validates the production origin, applies migrations, deploys the Worker, and uploads the values from `worker/.dev.vars` as encrypted Worker secrets using Wrangler's `--secrets-file` option. This avoids requiring a pre-existing Worker for `wrangler secret put`. Existing secrets not included in the file are preserved.

For later deployments, use:

```bash
npm run deploy
```

This preserves the existing Worker secrets. Both deploy commands build, validate the production origin, and apply migrations before publishing. Check `https://your-admin-origin/readyz`, then complete `/register` immediately.

## Connect an existing Worker to GitHub builds

The Worker name in Cloudflare must match `name` in `worker/wrangler.jsonc`, unless a supported Wrangler environment or Workers Builds name override applies. The production branch is `main`, root directory is `/`, build command is `npm run build`, and deploy command is `npm run deploy:worker`.

The GitHub App and a Workers Builds build token must be authorized in Cloudflare. Connecting a repository does not copy existing code out of the deployed Worker and does not automatically retrieve secret values.

### Private build variables

For an existing deployment, set these under **Worker → Settings → Build → Build variables and secrets**. They are consumed only by `scripts/configure-worker.mjs` during build/deploy; they are not application runtime secrets.

| Build variable | Suggested protection | Purpose |
|---|---|---|
| `CHECKMATE_D1_DATABASE_ID` | Secret | Retain the existing D1 database instead of adopting the public template |
| `CHECKMATE_R2_BUCKET_NAME` | Plain or secret | Retain the intended bucket |
| `CHECKMATE_CLIENT_HOST` | Plain | Preserve the exact admin HTTPS origin |
| `CHECKMATE_RETENTION_DAYS` | Plain | Preserve deployment-specific retention; otherwise the template default is 30 |
| `CHECKMATE_PROBE_URL` | Plain | Optional legacy Tunnel/probe HTTPS origin; prefer Settings → Private nodes |
| `CHECKMATE_PROBE_VPC_SERVICES` | Plain | Optional `PROBE_VPC_<NAME>=<VPC service ID>` pairs, comma-separated, added as Workers VPC bindings for private nodes |

The script writes these values into the CI checkout only and logs override categories, never values. Runtime `JWT_SECRET`, `ENCRYPTION_KEY`, and `PROBE_SECRET` remain Worker secrets; Cloudflare deployments preserve existing secret values.

> **Existing deployments:** compare the current dashboard variables before the first repository deployment. In particular, a custom `RETENTION_DAYS` must have a matching build override or it will return to the public default. Never allow a build to attach a new empty database unintentionally.

### Preview builds

Disable previews unless each preview receives isolated D1/R2 resources and independent secrets. A preview must never share production data or use the production admin origin accidentally. GitHub Actions verifies pull requests without deploying them.

## Runtime settings

| Variable | Default | Notes |
|---|---:|---|
| `TOKEN_TTL_SECONDS` | `43200` | 12-hour application token lifetime |
| `CHECK_BATCH_SIZE` | `4` | Maximum due monitors selected per scheduled batch |
| `CHECK_CONCURRENCY` | `2` | Bounded simultaneous check execution |
| `CHECK_TIMEOUT_MS` | `30000` | Check timeout |
| `SUBSCRIBER_EMAIL_BATCH` | `5` | Status-page subscriber emails sent per cron invocation (maximum 25) |
| `RETENTION_DAYS` | `30` | Public template default; private builds can override |
| `TELEMETRY_ENABLED` | `false` | Keep disabled unless explicitly required |
| `STATUS_PAGE_THEMES_ENABLED` | `true` | Enables status-page themes |

The defaults are intended as a starting point for Workers Free. Measure CPU, D1 row writes, and scheduler lag before increasing batch or concurrency. Due monitors that exceed the batch size are handled in later invocations. See the [Free-plan notes](Feature-Parity.md#running-on-workers-free).

## Custom domains and routes

The admin origin and each status-page hostname are separate mappings. Attach exact status hostnames as Custom Domains on the same Worker, then save the identical hostname in the corresponding status-page editor. See [Status pages](Status-Pages.md).

## Upgrades and rollback

- Review changes, run `npm run verify`, and keep D1 migrations additive.
- Prefer a staging Worker with separate storage and secrets for upgrades.
- A Git push to `main` deploys through Workers Builds after a successful connection; do not connect production until private build variables are set.
- Roll back application code through the Cloudflare deployment/version interface. A code rollback does not reverse a database migration, so avoid destructive migrations.
- Keep restorable D1/R2 backups appropriate to your plan and test recovery before an incident.
