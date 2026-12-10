# Security policy

## Reporting a vulnerability

Report security problems privately through the repository's Security tab, using "Report a vulnerability". Do not open a public issue. The maintainers answer within a few days.

## What is checked automatically

- Dependabot opens pull requests for outdated and vulnerable npm packages, GitHub Actions and the Docker base image every week.
- `npm audit` runs in CI and fails the build on a high or critical advisory.
- A dependency review runs on every pull request and fails it when a new package carries a high severity advisory.
- CodeQL scans the TypeScript and JavaScript code on every push and every week. The `tests/` folder is excluded.
- GitHub secret scanning and push protection block commits that contain API keys or signing secrets.
- Biome lints for common bugs and unsafe patterns. The prose check rejects dashes, stock phrases and placeholder names.

## Secrets

The app reads every secret from environment variables: `SENT_DM_API_KEY`, `SENT_DM_WEBHOOK_SECRET`, `OPERATOR_PASSWORD`, `SESSION_SECRET` and the database URL. Never commit `.env`. If a key is exposed, rotate it in the Sent dashboard first and then update the environment. Changing `SESSION_SECRET` signs out every operator and tenant user at once.

The Sent organization key stays on the server. It is never sent to the browser, never logged and never stored in the database. The one time key that Sent returns when it creates a sender profile is discarded.

## Tenant isolation

A tenant request takes its tenant from the signed session cookie and never from the URL or the body. Every tenant query is scoped by tenant, and an id that belongs to another tenant answers 404 exactly like an id that does not exist. Tenant code only receives a Sent client that always sends the `x-profile-id` header of its own profile. Reports about a gap in this isolation are in scope for this policy.
