# Contributing

Thank you for improving Checkmate for Cloudflare Workers. Contributions must preserve the AGPL license, upstream attribution, security boundaries, and minimal-Worker-usage architecture.

## Before you start

- Search existing issues and pull requests.
- For a security vulnerability, use a [private security advisory](https://github.com/mrhass2319/checkmate-cloudflare/security/advisories/new), not an issue.
- For a feature that changes execution, storage, billing, or external access, open an issue describing the design first.
- Read [AGENTS.md](AGENTS.md) for architectural invariants and the [feature matrix](docs/wiki/Feature-Parity.md) before making support claims.

## Development flow

1. Fork the repository and create a focused branch from `main`.
2. Install with `npm run setup` using Node.js 24+ and npm 11+.
3. Copy `.dev.vars.example` to `worker/.dev.vars` and replace every example value.
4. Run `npm run d1:migrate:local` and `npm run dev`.
5. Add or update tests and documentation alongside code.
6. Run `npm run verify` and relevant browser checks.
7. Review `git diff --check`, the staged file list, and the release scan. Never commit local secrets or runtime state.
8. Open a pull request explaining behavior, verification, operational impact, and any remaining limitations.

## Review expectations

- Preserve tenant scoping, authorization, write-only credentials, origin validation, request limits, and probe replay protection.
- Preserve one-minute batch scheduling and bounded resource usage.
- Add a new D1 migration rather than editing an already deployed migration.
- Keep the admin origin and custom status-page routing behavior intact.
- Do not add automatic production deployment to pull-request workflows.
- Describe live third-party testing separately from local tests. Do not claim unverified provider compatibility.

By contributing, you agree that your contribution is provided under the repository's AGPL-3.0 license and that you have the right to submit it. Retain third-party copyright and license notices in copied code and assets.
