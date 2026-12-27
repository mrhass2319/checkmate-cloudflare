# Operations and troubleshooting

## Routine health checks

| Endpoint | Meaning |
|---|---|
| `/livez` | Worker responds; does not validate D1 or application secrets |
| `/readyz` | Secure configuration parses and D1 answers a basic query |
| `/metrics` | Authenticated admin/superadmin scheduler and monitor counts |
| `/config.js` | Public runtime client configuration; verify the admin origin, never place secrets here |
| Probe `/livez` | Node process/Tunnel reachability only; not proof of signed check execution |

Also verify one real monitor, one notification test, and a logged-out status-page request after deployment or configuration changes.

## Registration fails with an internal server error

1. Stop repeated attempts; continuing can trigger registration rate limits.
2. Verify every migration was applied to the intended D1 database.
3. Verify `JWT_SECRET` and `ENCRYPTION_KEY` are independent, correctly generated secrets. The encryption key must decode to exactly 32 bytes.
4. Verify `CLIENT_HOST` is the exact admin HTTPS origin.
5. Check Worker errors using the returned request ID where available. Do not publish logs containing sensitive details.
6. If rate limited, wait for the window to expire rather than bypassing controls or deleting production rows.

A previously registered superadmin changes registration behavior: subsequent registrations require an invitation. Check the initial-setup state through the application's unauthenticated superadmin-existence endpoint without assuming your account was created.

## Too many registration or login attempts

This is intentional abuse protection. Wait for the rate-limit window and retry only the legitimate operation. Expired rate-limit rows are cleaned periodically. Do not expose a second registration endpoint or disable validation to work around it.

## Monitors are not running

- Confirm the monitor is active and its interval is at least one minute.
- Confirm the Worker still has the `* * * * *` Cron Trigger.
- Use the administrative queue flush for a controlled immediate test.
- Review due-monitor batch size, concurrency, timeouts, and your plan's outbound-subrequest/CPU limits.
- For node-routed checks, verify Tunnel reachability, `PROBE_URL`, independent `PROBE_SECRET`, host clock synchronization, and an actual signed check—not only `/livez`.
- Check whether paused/non-due monitors or retention behavior explains missing results.

## SMTP, invitations, or recovery email fail

Workers cannot open arbitrary SMTP TCP connections. Configure the private node, `PROBE_URL`, and `PROBE_SECRET`, then configure SMTP in application settings. Verify network access and authentication from the node to the mail provider. Other supported HTTPS notification transports do not require SMTP.

## Status custom domain shows the admin panel or not found

- Set `CLIENT_HOST` to the admin application origin only; never derive it from a status request host.
- Attach the exact status hostname as a Custom Domain on the same Worker.
- Save the identical hostname, without protocol/path, in the status page's **Custom domain** field.
- Ensure the page is published and the hostname is unique among pages.
- Do not use the admin hostname as a status-page custom domain.
- Allow for public response caching after a configuration change.

An attached hostname without a matching published page should return status-page not found, not the admin panel. Standard slug URLs remain available on the admin origin.

## Repository build uses the wrong database or settings

Before the first production build, inspect the Worker's current bindings and variables. Configure private build variables for the D1 ID, R2 bucket, admin origin, and any non-default retention. The public template defaults to 30-day retention and has no account-specific D1 ID.

If a build logs that it applied private overrides, it reports categories only; values are deliberately not printed. Do not add debug logging of environment variables or generated Wrangler configuration.

Stop a suspect build before deployment where possible. Verify the active D1 binding before sending more traffic. Never “fix” a wrong binding by copying production data into an unintended database without a recovery plan.

## Secret rotation and loss

- `JWT_SECRET`: rotating invalidates existing tokens; users must log in again.
- `ENCRYPTION_KEY`: back it up offline. Losing it makes stored encrypted credentials unrecoverable. Rotating requires re-entering encrypted integration/monitor credentials.
- `PROBE_SECRET`: update Worker and node together with an independent value; expect checks to fail during mismatch.
- Invitation/recovery/heartbeat tokens: use the provided revocation, expiration, or rotation mechanisms rather than editing hashes in D1.

Secrets cannot be retrieved from Cloudflare after creation. Do not invent missing values during automation.

## Upgrades

1. Review release changes and D1 migrations.
2. Back up D1/R2 and securely confirm recovery material.
3. Run `npm run verify` on the exact commit.
4. Test in an isolated staging Worker where practical.
5. Deploy with the same private resource/origin/retention overrides.
6. Verify readiness, authentication, checks, notifications, and public pages.

The deploy command applies migrations before publishing. A code rollback does not reverse schema or data changes; keep migrations additive and use Cloudflare version/deployment controls for application rollback.

## Retention and resource usage

The public template defaults `RETENTION_DAYS` to 30; private deployments may intentionally differ. Hourly cleanup removes expired checks, retained Docker logs, sessions, and rate-limit rows. Retention is not backup.

One cron runs every minute: 43,200 scheduled invocations in a 30-day month before request traffic. Actual usage also depends on target checks, CPU, D1/R2 operations, public traffic, and integrations. Reduce batch/concurrency for target capacity and your Cloudflare plan; do not raise limits without measuring.

## Getting help

Open a public issue only after removing secrets, account IDs, personal hostnames, tokens, private target addresses, and production data. Include the commit, configuration keys (not values), expected/actual behavior, and sanitized reproduction. Use a private GitHub Security Advisory for suspected vulnerabilities.
