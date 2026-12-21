# Supadrive infrastructure

AWS CDK for the API backend. Default staging deploys a single EC2 host behind a Caddy HTTPS proxy,
a private encrypted PostgreSQL 16 database, a KMS envelope key, secrets, CloudWatch alarms, and
image assets. File bytes go straight to object storage, not through the API.

`SupadriveStagingStack` also supports optional scaling props while keeping default staging unchanged:

- `databaseScaling`: Multi-AZ PostgreSQL, AWS RDS Proxy (wiring `DATABASE_URL` to the proxy and
  `DATABASE_DIRECT_URL` to the primary for migrations and `LISTEN`), up to 5 read replicas wired
  into `DATABASE_READ_URL`, and custom instance types and pool limits.
- `apiScaling`: an internet-facing Application Load Balancer with ACM TLS and an Auto Scaling Group
  running `supadrive-api` directly on port 8080 with `/readyz` health checks and CPU scaling.

A second stack defines a Windows host for testing packaged builds.

```sh
pnpm --filter @supadrive/infra typecheck
pnpm --filter @supadrive/infra test
pnpm --filter @supadrive/infra synth
```
