# Supadrive API

The TypeScript API behind `api.supadrive.app`: accounts, sign-in, teams, workspaces,
spaces, file metadata, and short-lived storage URLs. Built with Hono, Zod, and Postgres.

## Run locally

```sh
cp .env.example .env
pnpm db:migrate
pnpm build && pnpm start
```

Check it at `http://127.0.0.1:8080/healthz`.

With Docker:

```sh
docker build -t supadrive-api .
docker run --rm -p 8080:8080 --env-file .env supadrive-api
```

## Configuration

`.env.example` lists every variable. A few need care:

- Storage is any S3-compatible bucket (Cloudflare R2 in production). Set
  `SUPADRIVE_STORAGE_ENDPOINT_URL` and the access keys; the API uses them to sign short-lived URLs.
- Sign-in email goes through Resend or Postmark (`SUPADRIVE_EMAIL_PROVIDER`,
  `SUPADRIVE_EMAIL_FROM`, `EMAIL_PROVIDER_API_KEY`). Set `SUPADRIVE_GOOGLE_CLIENT_ID` to
  enable Google sign-in.
- `SUPADRIVE_API_RETURN_LOGIN_CODES=1` returns login codes in responses for tests.
  Production refuses to start with it.

## Checks

```sh
pnpm typecheck
pnpm test
```
