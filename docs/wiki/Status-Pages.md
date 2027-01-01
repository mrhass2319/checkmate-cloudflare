# Status pages and custom domains

Monitoring and public rendering are separate. Worker- and node-executed checks write normalized checks, incidents, uptime statistics, and current status into D1. Public page requests read those results and logos from D1/R2; they never call the private node or monitored target.

## Standard public URLs

Every page has a slug-based public route:

```text
https://your-admin-origin/status/public/<slug>
```

The client retrieves published data from `GET /api/v1/status-page/:url`. Unpublished pages require a valid team session for preview. Keep a page unpublished until its monitor selection, content, incidents, and privacy settings have been reviewed.

## Exact custom hostnames

A page may instead use its own hostname, such as `status.example.com` or `service-status.example.org`. Both of these mappings are required:

1. **Cloudflare mapping:** in **Workers & Pages → your Worker → Settings → Domains & Routes**, attach the exact hostname to the same Worker as a Custom Domain.
2. **Application mapping:** in the Checkmate status-page editor, set **Custom domain** to the identical hostname without a protocol or path.

Cloudflare sends that hostname to the Worker; the application resolves the matching published page through `GET /api/v1/status-page/resolve?domain=...`. Cloudflare provisions TLS for attached Custom Domains. The DNS zone must be managed appropriately in the same Cloudflare account.

The configured `CLIENT_HOST` remains the admin origin. A hostname attached to the Worker but not assigned to a published page returns status-page not found; it must not fall back to the admin panel. The admin application hostname cannot also be assigned as a status-page custom domain.

### Multiple pages and subdomains

Create separate pages and repeat the two mappings for each unique hostname:

| Page | Application custom domain | Cloudflare Custom Domain |
|---|---|---|
| Service A | `a-status.example.com` | `a-status.example.com` on the same Worker |
| Service B | `b-status.example.org` | `b-status.example.org` on the same Worker |
| Service C | `status.example.net` | `status.example.net` on the same Worker |

There is no per-hostname code change and no extra Worker invocation per saved domain. The design does not impose a small fixed page-count constant, but “infinite” is not a literal platform guarantee: Cloudflare account/domain limits, D1 capacity, and existing application page/monitor validation still apply.

This is exact-host routing, not a wildcard wildcard-to-page rule. Merely creating DNS records or a wildcard route does not choose a page; each hostname must resolve to a published page in D1. Do not attach arbitrary third-party hostnames you do not control.

## Availability and caching

Published responses use:

```text
Cache-Control: public, max-age=30, stale-while-revalidate=60
```

Configuration and authenticated responses remain `no-store`. Public content changes can take up to the existing cache lifetime to appear. Static hashed assets use immutable caching.

If the node, Tunnel, or monitored target fails, the Worker/D1 public application remains available and existing history remains readable. Subsequent failed checks update current status and incidents according to each monitor's thresholds.

Latest, 30-, 60-, and 90-day history uses the page's configured timezone and is bounded by check retention. Increasing a displayed range does not recover data already removed by retention.

## Tag-grouped monitor sections

Open **Status pages → Configure → Tag groups** and enable **Group monitors by tag**. Existing pages remain ungrouped by default.

Create and edit tags under **Configuration → Tags**, then assign them in each monitor's editor. The status-page editor links to both interfaces and displays only tags used by that page's selected monitors.

- **Hierarchy:** each visible tag is a subheading above its own one-column monitor list.
- **Style:** existing monitor-card markup and themes are retained; grouping does not force a multi-column card grid.
- **Order:** use up/down controls. New or unordered tags follow alphabetically.
- **Empty groups:** omitted.
- **Multiple tags:** by default a monitor appears under its first visible tag. Enable **Show monitors in every matching tag group** to repeat its card in every matching section.
- **Counts/status:** overall status and monitor counts use unique monitors even when cards repeat.
- **Hidden tags:** hiding a tag does not delete its monitors. They fall through to another visible tag or **Untagged**.
- **Untagged:** show before or after tag sections, or hide those monitors. Choosing hidden removes them from the public response, overall status, and counts as well as the rendered lists.
- **Capacity:** there is no additional fixed group/row cap beyond existing status-page validation and platform limits.

Grouping is computed during the existing status-page API request. It creates no extra scheduled invocation, monitored-target request, or private-node request.

## Email subscriptions

Enable **Email updates** in the status-page editor to show a sign-up card on the published page. It requires system email (SMTP, Resend or the private node) under **Settings → Email**; the card stays hidden until email works.

- **Double opt-in.** Visitors receive a confirmation email. The link opens a page that requires an explicit click, so mail-scanner prefetches cannot confirm or unsubscribe. Unconfirmed sign-ups expire after 48 hours.
- **Notifications.** Confirmed subscribers receive emails when a monitor on the page goes down or recovers, and when a maintenance window that covers one of its monitors is created or rescheduled. Subscriber emails do not include internal check messages, targets or error details.
- **Branding.** Emails use the page's company name, accent colour and logo. The logo is served from `/api/v1/status-page/<slug>/logo` while the page is published.
- **Unsubscribe.** Every email has an unsubscribe link and `List-Unsubscribe`/`List-Unsubscribe-Post` headers for one-click unsubscribe in supporting mail clients (private nodes built before this change ignore the headers and plain-text part).
- **Abuse limits.** A hidden honeypot field, identical responses whether or not an address is already subscribed, no confirmation resend within 10 minutes, at most 30 confirmation emails per page per hour, and at most 5,000 subscribers per page.
- **Wording and branding.** Subscriber emails use the status page's name, logo and accent colour. Their copy, and optionally a dedicated logo that replaces the status-page logo, can be edited under Settings → Email → Email templates. Unsubscribe links are always included.
- **Administration.** Admins can see confirmed and pending counts and remove subscribers from the editor. Deleting a status page removes its subscribers.

Delivery is queued and rate-limited for Workers Free; see [Running on Workers Free](Feature-Parity.md#running-on-workers-free). Database migration `0002_status_page_subscribers.sql` adds the tables and is applied by `npm run deploy:worker`.

## Privacy and content safety

- Leave global `showURL` disabled for private infrastructure; otherwise monitor URLs/ports may appear publicly.
- Select only monitors intended for public disclosure.
- Logo uploads are validated as PNG/JPEG by content, not just extension, and stored in R2.
- Custom CSS restricts external resources; review custom themes before publishing.
- `showAdminLoginLink` controls whether the public page links back to administration; it does not change admin-origin routing.
- Verify every page in a logged-out browser on both its slug and custom hostname.
