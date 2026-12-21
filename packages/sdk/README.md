# @supadrive/sdk

TypeScript client for the Supadrive HTTPS Files API (`/v1/files/*`, `/v1/branches`, `/v1/keys`, `/v1/regions`, and SSE events).

## Usage

```ts
import { SupadriveClient } from "@supadrive/sdk";

const client = new SupadriveClient({
  baseURL: "https://api.supadrive.app",
  token: process.env.SUPADRIVE_KEY!,
});

await client.writeText("/notes/hello.txt", "hello world\n", { mkdirs: true });
const content = await client.readText("/notes/hello.txt");
const entries = await client.tree("/notes");
```

Supports `tree`, `stat`, `statMany`, `readBytes`, `readRange`, `readText`, `writeBytes`, `patchBytes`, `writeText`, `uploadLarge`, `mkdir`, `symlink`, `link`, `rename`, `delete`, `batch`, `sync`, advisory locks, SSE event subscriptions, branches (`createBranch`, `listBranches`, `branchConflicts`, `landBranch`, `deleteBranch`), versions (`listVersions`, `revertVersion`), and scoped key management (`keyInfo`, `createKey`, `listKeys`, `revokeKey`).

## Checks

```sh
pnpm --filter @supadrive/sdk typecheck
pnpm --filter @supadrive/sdk test
pnpm --filter @supadrive/sdk build
```
