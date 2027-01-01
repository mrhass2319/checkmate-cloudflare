# First setup and recovery

Complete this checklist immediately after a new deployment. The first successful registration creates the initial superadmin; leaving bootstrap open lets someone else claim that role.

## 1. Verify the deployment boundary

1. Confirm you are on the intended admin origin, not a status-page hostname.
2. Open `/readyz`. A ready response confirms secure configuration parsing and D1 connectivity.
3. If readiness fails, verify `CLIENT_HOST`, both required application secrets, the `DB` binding, and applied migrations before registering.
4. Confirm `/config.js` reports the same admin origin. Do not expose secrets while troubleshooting.

`/livez` proves only that the Worker process responds. It does not prove that D1, migrations, email, probes, or third-party notifications work.

## 2. Create the initial superadmin

Open:

```text
https://your-admin-origin/register
```

Register with a unique administrator email and a strong, unique password. The bootstrap operation is transactional so concurrent first-registration attempts cannot create multiple initial superadmins. After the first successful registration, additional registrations require invitations.

Immediately verify logout and login. Protect the account with a password manager and protect the underlying email, GitHub, and Cloudflare accounts with phishing-resistant MFA.

If registration returns a generic internal error:

- Confirm all D1 migrations completed against the intended database.
- Confirm `JWT_SECRET` has at least 32 characters and `ENCRYPTION_KEY` is the Base64 encoding of exactly 32 random bytes.
- Confirm `CLIENT_HOST` is the actual HTTPS admin origin.
- Check Worker error logs without enabling request/body logging or sharing sensitive output.
- If rate limited, stop repeated attempts and wait for the rate-limit window; do not bypass limits or delete production data.

## 3. Save recovery material

Store an offline backup of `ENCRYPTION_KEY` in an appropriate secret manager. It is not recoverable from Cloudflare after deployment.

- Losing `JWT_SECRET` invalidates application tokens; replacing it requires users to log in again.
- Losing `ENCRYPTION_KEY` makes encrypted stored credentials unrecoverable.
- Rotating `ENCRYPTION_KEY` is not transparent: re-enter notification, SMTP, proxy, PageSpeed, monitor, and Docker private-key credentials after establishing a new key.
- Keep `PROBE_SECRET` independent from both application secrets.

Arrange D1/R2 backups or point-in-time recovery appropriate to your Cloudflare plan. Application check retention is not a backup mechanism.

## 4. Configure essential settings

In the admin panel:

1. Set organization/profile preferences, timezone, and desired data retention.
2. Keep public monitor URLs hidden when monitoring private infrastructure.
3. Create tags under **Configuration → Tags** and assign them in monitor editors.
4. Add a small, non-sensitive HTTP monitor first and verify check history and incidents.
5. Configure a notification destination and use its test action before assigning it to critical monitors.
6. Configure maintenance windows and status pages only after monitor results are visible.

The once-per-minute cron processes active due monitors. A new monitor may not produce a result instantaneously; use the supported queue flush action for an immediate administrative test rather than increasing global concurrency.

## 5. Invite users

Single-use invitations can be created by authorized administrators. Copy the invitation link through a secure channel or use email delivery.

**Email invitations and password-recovery email require configured SMTP** in **Settings → Email**. The Worker connects directly to public SMTP servers over implicit TLS (465) or STARTTLS (587); use the private probe only for internal relays or port 25. Other supported HTTPS notification providers do not require SMTP. Verify recovery and invitation delivery before depending on them.

Admins can customise each email under **Settings → Email → Email templates**: the logo, subject, heading, body text and footer per template, with a live light, dark and plain-text preview and a test send. Blank fields use the built-in copy; `{{placeholders}}` and `**bold**` are supported. Customisations are stored in D1 and logos in R2. No migration is needed.

Assign the least-privileged role required. Treat monitoring administrators as trusted infrastructure operators: they can intentionally configure requests to destinations reachable by the Worker or probe.

## 6. Add private monitoring only after isolation

If you need ping, arbitrary TCP/UDP, custom DNS, gRPC, RE2 matching, Docker, certificate/WHOIS, SMTP, or access to private targets, follow the [private monitoring node guide](Private-Monitoring-Node.md). Start with one isolated node and one non-production target.

Cloudflare Tunnel is preferred over WireGuard because the Worker cannot join a WireGuard network. The node makes an outbound connection and exposes a signed HTTPS API through the Tunnel.

## 7. Publish a status page

1. Select only monitors intended for public disclosure.
2. Keep the page unpublished while previewing content, themes, incidents, and groups.
3. Optionally configure ordered tag sections under **Status pages → Configure → Tag groups**.
4. Attach and save an exact custom hostname if desired, following [Status pages](Status-Pages.md).
5. Publish and verify from a logged-out browser on both the standard URL and custom hostname.

Public responses may remain cached briefly. Existing stored history remains available if a private node or target goes offline; subsequent checks update current status according to monitor thresholds.

## Initial acceptance checklist

- `/readyz` returns ready on the admin origin
- First superadmin registered and logout/login verified
- Example secrets are nowhere in production
- Encryption key and database/bucket recovery arrangements are stored safely
- One test monitor produces history and incidents correctly
- One notification test reaches its destination
- Invitation and recovery flows are tested if SMTP is configured
- Private node authorization and isolation are tested if enabled
- Public status page is verified logged out and exposes no private target URLs unintentionally
- Repository-linked build settings preserve the intended database, bucket, admin origin, and retention
