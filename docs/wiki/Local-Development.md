# Local development

## Requirements

- Node.js 24 or newer
- npm 11 or newer
- Optional: Docker with Compose for the private-node container stack
- Optional: a Cloudflare account for remote deployment

## Clean install

```bash
git clone https://github.com/mrhass2319/checkmate-cloudflare.git
cd checkmate-cloudflare
npm run setup
```

The project has separate lockfiles for the root, client, Worker, and probe. `npm run setup` installs all four with `npm ci`. The root build script also installs missing packages automatically, which supports clean Cloudflare build containers.

## Local secrets

Copy the example into the directory containing the Wrangler configuration:

```bash
cp .dev.vars.example worker/.dev.vars
```

Generate two independent values:

```bash
openssl rand -base64 48
openssl rand -base64 32
```

Set the first as `JWT_SECRET` and the second as `ENCRYPTION_KEY`. `ENCRYPTION_KEY` must decode to exactly 32 bytes. Never commit `worker/.dev.vars` or copy real production secrets into it.

The public `worker/wrangler.jsonc` uses `CLIENT_HOST=http://127.0.0.1:8787` for local development. If you change the development port, update that origin or pass a Wrangler variable override.

## Initialize and run

```bash
npm run d1:migrate:local
npm run dev
```

Open `http://127.0.0.1:8787/register`. The first successful registration creates the initial local superadmin; later registrations require invitations.

Wrangler provides local D1/R2 emulation and stores state under `.wrangler/` or an explicitly supplied persistence directory. These paths are ignored and must not be committed.

## Optional local probe

Build and run the real Node probe on loopback:

```bash
npm --prefix probe run build
cd probe
PROBE_SECRET='an-independent-local-secret-at-least-32-characters' HOST=127.0.0.1 PORT=8080 npm start
```

In another terminal, add to `worker/.dev.vars`:

```dotenv
PROBE_URL=http://127.0.0.1:8080
PROBE_SECRET=an-independent-local-secret-at-least-32-characters
```

Restart the Worker after changing secrets. Alternatively, leave these unset and add `http://127.0.0.1:8080` with the same secret in **Settings → Private nodes**. Plain HTTP probe URLs are accepted only on loopback, or through a Workers VPC binding. Production Tunnel hostnames require HTTPS.

## Verification

```bash
npm run build
npm run typecheck
npm test
npm run test:integration
npm run check:release
```

Or run the complete sequence:

```bash
npm run verify
```

The integration test starts the actual Worker with local D1/R2 and the actual Node probe. It uses isolated temporary state and test-only secrets, and shuts down its child processes. Do not point tests at production resources.

For client, routing, or responsive-layout changes, also perform browser verification at desktop and mobile widths and check console/page errors. Docker changes require an actual image build and Compose health check on a Docker host; Node CI does not prove Docker runtime behavior.

## Private build overrides

To test the configuration script without editing the public template, use environment variables:

```bash
CHECKMATE_CLIENT_HOST=https://checkmate.example.com \
CHECKMATE_RETENTION_DAYS=30 \
npm run configure:worker
```

This modifies the local `worker/wrangler.jsonc`. Do not commit the result when it contains private values. Restore the sanitized template afterward. Production deployment rejects loopback and `example.com` origins.

## Useful boundaries

- The browser reads runtime configuration from `/config.js`; do not bake private values into Vite variables.
- Keep monitor checks and API responses bounded.
- Do not start a production deployment from a test or pull-request workflow.
- Read [AGENTS.md](../../AGENTS.md) before changing scheduler, tenant, authentication, probe, or status-page behavior.
