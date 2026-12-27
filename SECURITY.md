# Security policy

## Supported code

Security fixes are applied to the `main` branch of this independent adaptation. Deployments should use a current verified commit and supported Node.js/Wrangler dependencies. The upstream Checkmate project has its own codebase and security process.

## Report privately

Report vulnerabilities in this Cloudflare adaptation through a [private GitHub Security Advisory](https://github.com/mrhass2319/checkmate-cloudflare/security/advisories/new). Do not open a public issue with reproduction details, credentials, private hostnames, or production data.

Include the affected commit, component, preconditions, impact, and a minimal reproduction. Remove secrets and personal infrastructure details from logs. There is no paid support or guaranteed response-time SLA; reports are assessed on a best-effort basis.

For vulnerabilities that affect only unmodified [upstream Checkmate](https://github.com/bluewave-labs/Checkmate), use the upstream project's security reporting process. If the affected component is shared, report to both projects responsibly and allow coordinated remediation.

## Deployment security checklist

- Generate independent random `JWT_SECRET`, `ENCRYPTION_KEY`, and `PROBE_SECRET` values. Never use documentation examples in production.
- Back up `ENCRYPTION_KEY` offline. Losing it makes encrypted stored credentials unrecoverable; changing it requires re-entering those credentials.
- Use HTTPS origins, enable phishing-resistant MFA on GitHub and Cloudflare, and restrict admin/superadmin roles.
- Keep telemetry and request logging disabled unless their data exposure has been reviewed.
- Isolate the private node, keep its OS and dependencies patched, and block cloud metadata/control-plane destinations at the network firewall.
- Avoid public Capture endpoints and unauthenticated Docker TCP port 2375. A read-only Docker socket mount does not make Docker access read-only.
- Complete first-superadmin registration immediately after deployment and verify `/readyz` before inviting users.
- Keep the Worker admin origin separate from status-page hostnames. Disable public monitor URL display for private infrastructure.
- Review third-party integration behavior in staging; implementation coverage is not proof of a secure external-provider configuration.

## Scope notes

Cloudflare account security, DNS/Tunnel configuration, external providers, and administrator-selected monitoring targets are part of the deployment's security boundary. The application cannot guarantee the security of those systems or absolute protection against all threats.
