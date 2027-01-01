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
- For node-routed checks, use **Test** in Settings → Private nodes and verify Tunnel or Workers VPC reachability, the node origin, the node's independent `PROBE_SECRET`, host clock synchronization, and an actual signed check—not only `/livez`.
- Check whether paused/non-due monitors or retention behavior explains missing results.

## SMTP, invitations, or recovery email fail

Under **Settings → Email**, select a delivery method and use **Send Test Email** before relying on alerts, invitations, or password recovery. A successful test means the mail service accepted the message, not that it reached the inbox. Credentials are write-only and encrypted using `ENCRYPTION_KEY`.

**Direct SMTP (Cloudflare Worker)** works without a private node or an extra Worker binding. It uses Cloudflare outbound TCP sockets, either with implicit TLS or mandatory STARTTLS. Enter a public DNS hostname with a valid publicly trusted certificate. There is no plaintext fallback or certificate-validation override. Port **25 is unsupported** on Workers. Some SMTP providers may reject Worker egress or require an address they have authorized for sending; consult your provider's rules.

| Provider | SMTP hostname | Port and TLS mode | Authentication |
|---|---|---|---|
| [Google / Gmail](https://support.google.com/a/answer/176600) | `smtp.gmail.com` | 465 implicit TLS or 587 STARTTLS | Full Google address and app password, if allowed by account policy |
| [iCloud Mail](https://support.apple.com/en-us/102525) | `smtp.mail.me.com` | 587 STARTTLS | Full iCloud Mail address and app-specific password |
| [Outlook.com](https://support.microsoft.com/en-us/outlook/pop-imap-and-smtp-settings-for-outlook-com) | `smtp-mail.outlook.com` | 587 STARTTLS | Full Microsoft mailbox address and XOAUTH2 |
| [Microsoft 365 / Exchange Online](https://learn.microsoft.com/en-us/exchange/mail-flow-best-practices/how-to-set-up-a-multifunction-device-or-application-to-send-email-using-microsoft-365-or-office-365) | `smtp.office365.com` | 587 STARTTLS | XOAUTH2; authenticated SMTP submission must be permitted for the mailbox |
| [Yahoo Mail](https://help.yahoo.com/kb/SLN4075.html) | `smtp.mail.yahoo.com` | 465 implicit TLS | Full Yahoo address and app password |
| [Fastmail](https://www.fastmail.com/help/articles/360060591153/) | `smtp.fastmail.com` | 465 implicit TLS | Full Fastmail username and an app password on a plan with SMTP access |

For unattended Microsoft SMTP, choose **Microsoft OAuth2 with Worker bindings**. In Microsoft Entra, use an app registration that supports the mailbox's account type. Complete Microsoft's authorization flow outside Checkmate to obtain a refresh token with [delegated SMTP access and `offline_access`](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth). In Cloudflare, set Worker bindings `MICROSOFT_SMTP_CLIENT_ID` (application ID), `MICROSOFT_SMTP_REFRESH_TOKEN` (secret), and `MICROSOFT_SMTP_CLIENT_SECRET` (secret, only for a confidential client). Do not put secret values in source or application settings. The Worker exchanges the configured refresh token at Microsoft's fixed `consumers` (Outlook.com) or `common` (Microsoft 365) token endpoint. Checkmate does not implement Microsoft sign-in or persist rotated refresh tokens; replace the configured refresh token if Microsoft revokes or expires it.

Alternatively, **Manual OAuth2 access token** accepts a token for the delegated SMTP scope (`https://outlook.office.com/SMTP.Send`), not an account password or a Microsoft Graph token. Manually entered access tokens are not refreshed. Presets reflect provider documentation; delivery to these third-party services was not live-tested.

**Resend (HTTPS API)** also works without a private node or extra Worker binding. Create a sending API key, [verify your sending domain](https://resend.com/docs/dashboard/domains/introduction), set a sender on that domain, and enter the key in Email settings. Worker and [Resend plan limits](https://resend.com/pricing) apply separately. Resend's test-domain sender cannot deliver to arbitrary recipients.

**SMTP via private monitoring node (legacy)** remains the default for existing configurations that already specify an SMTP host. Keep it for node-only relays, and verify the default private node, its secret, and the probe's network access. To migrate, select a new delivery method and enter its credential again; Checkmate does not reuse stored credentials across transports or different SMTP endpoints. Other supported HTTPS notification channels do not require email.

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
- `PROBE_SECRET`: update the node's secret in Settings → Private nodes (or the legacy Worker secret) and the probe together with an independent value; expect checks to fail during mismatch.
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
