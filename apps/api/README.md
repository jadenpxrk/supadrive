# Supadrive API

The TypeScript API behind `api.supadrive.app`: accounts, sign-in, teams, workspaces,
drives, HTTPS Files API, Streamable HTTP MCP (`/mcp`), branches, versions, hierarchical
access keys, envelope encryption, E2EE device key exchange, and short-lived storage URLs.
Built with Hono, Zod, and PostgreSQL.

## Run locally

```sh
cp .env.example .env
pnpm db:migrate
pnpm build && pnpm start
```

Check it at `http://127.0.0.1:8080/healthz` and `http://127.0.0.1:8080/readyz`.

With Docker:

```sh
docker build -t supadrive-api .
docker run --rm -p 8080:8080 --env-file .env supadrive-api
```

## Configuration

`.env.example` lists every variable. A few need care:

- Storage is any S3-compatible bucket (Cloudflare R2 or Amazon S3). Set
  `SUPADRIVE_STORAGE_ENDPOINT_URL` and the access keys; the API uses them to sign short-lived URLs.
- Sign-in email goes through Resend or Postmark (`SUPADRIVE_EMAIL_PROVIDER`,
  `SUPADRIVE_EMAIL_FROM`, `EMAIL_PROVIDER_API_KEY`). Set `SUPADRIVE_GOOGLE_CLIENT_ID` to
  enable Google sign-in.
- `SUPADRIVE_API_RETURN_LOGIN_CODES=1` returns login codes in responses for tests.
  Production refuses to start with it.
- PostgreSQL scaling: point `DATABASE_URL` at PgBouncer (transaction pooling mode) or AWS RDS Proxy,
  set `DATABASE_DIRECT_URL` to the primary PostgreSQL host for migrations and `LISTEN` SSE subscriptions,
  and set comma-separated `DATABASE_READ_URL` endpoints to distribute read queries round-robin across
  read replicas with revision-fenced fallback to primary. Pool sizes and timeouts can be tuned with
  `DATABASE_POOL_MAX`, `DATABASE_READ_POOL_MAX`, `DATABASE_IDLE_TIMEOUT_MS`,
  `DATABASE_CONNECT_TIMEOUT_MS`, and `DATABASE_QUERY_TIMEOUT_MS`.

## Checks

```sh
pnpm typecheck
pnpm test
```
