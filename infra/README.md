# Supadrive infrastructure

AWS CDK for the API backend: an EC2 host behind a Caddy HTTPS proxy, a private Postgres
database, and the secrets and image assets they need. File bytes go straight to object
storage, not through the API.

A second stack defines a Windows host for testing packaged builds.

```sh
pnpm --filter @supadrive/infra typecheck
pnpm --filter @supadrive/infra test
pnpm --filter @supadrive/infra synth
```
