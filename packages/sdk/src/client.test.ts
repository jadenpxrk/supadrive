import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { SupadriveApiError, SupadriveClient } from "./index.js";

type Recorded = {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: IncomingMessage["headers"];
  body: Buffer;
};

type Handler = (request: Recorded, response: ServerResponse) => void | Promise<void>;

const item = (name: string, kind: "file" | "folder" | "symlink" = "file") => ({
  id: `item-${name}`,
  fileSpaceID: "fs-1",
  branchID: "main",
  parentItemID: null,
  kind,
  name,
  version: 1,
  modifiedAt: "2026-12-18T00:00:00.000Z",
});

let server: Server;
let baseURL: string;
let requests: Recorded[];
let routes: Map<string, Handler>;

function route(method: string, path: string, handler: Handler): void {
  routes.set(`${method} ${path}`, handler);
}

function sendJSON(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function client(overrides: Partial<ConstructorParameters<typeof SupadriveClient>[0]> = {}): SupadriveClient {
  return new SupadriveClient({ baseURL: `${baseURL}/`, token: "sd_k_test", ...overrides });
}

function last(): Recorded {
  return requests[requests.length - 1]!;
}

function jsonBody(request: Recorded): Record<string, unknown> {
  return JSON.parse(request.body.toString("utf8")) as Record<string, unknown>;
}

beforeAll(async () => {
  server = createServer(async (incoming, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const url = new URL(incoming.url ?? "/", "http://localhost");
    const recorded: Recorded = {
      method: incoming.method ?? "GET",
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: incoming.headers,
      body: Buffer.concat(chunks),
    };
    requests.push(recorded);
    const handler = routes.get(`${recorded.method} ${recorded.path}`);
    if (!handler) {
      sendJSON(response, 404, { error: "resource not found", code: "resource_not_found" });
      return;
    }
    await handler(recorded, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  requests = [];
  routes = new Map();
});

describe("SupadriveClient", () => {
  it("authenticates with a bearer token and scope headers", async () => {
    route("GET", "/v1/keys/me", (_request, response) =>
      sendJSON(response, 200, { id: "key-1", name: "agent", teamID: "t", workspaceID: "w", fileSpaceID: "fs-1", branchID: null, access: "write", expiresAt: null, caseSensitive: true, storage: { bucket: "b", region: "us-east-1", objectPrefix: "p" } }),
    );
    const info = await client({ teamID: "t", workspaceID: "w", fileSpaceID: "fs-1" }).keyInfo();
    expect(info.access).toBe("write");
    expect(last().headers.authorization).toBe("Bearer sd_k_test");
    expect(last().headers["x-supadrive-team-id"]).toBe("t");
    expect(last().headers["x-supadrive-workspace-id"]).toBe("w");
    expect(last().headers["x-supadrive-file-space-id"]).toBe("fs-1");
  });

  it("omits scope headers when not configured", async () => {
    route("GET", "/v1/keys/me", (_request, response) => sendJSON(response, 200, {}));
    await client().keyInfo();
    expect(last().headers["x-supadrive-team-id"]).toBeUndefined();
  });

  it("stats and lists paths with the default branch", async () => {
    route("GET", "/v1/files/stat", (request, response) =>
      sendJSON(response, 200, { revision: 3, branchID: request.query.branch, path: request.query.path, item: item("a.txt") }),
    );
    route("GET", "/v1/files/tree", (request, response) =>
      sendJSON(response, 200, { revision: 3, branchID: request.query.branch ?? "main", path: request.query.path, items: [item("a.txt")], nextCursor: null }),
    );
    const sdk = client({ branch: "feature" });
    const stat = await sdk.stat("/a.txt");
    expect(stat).toMatchObject({ branchID: "feature", path: "/a.txt", item: { name: "a.txt" } });
    const tree = await sdk.tree(undefined, { branch: "main", cursor: "c1", limit: 10 });
    expect(tree.items).toHaveLength(1);
    expect(last().query).toEqual({ path: "/", branch: "main", cursor: "c1", limit: "10" });
  });

  it("reads inline bytes and text", async () => {
    route("GET", "/v1/files/content", (_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("hello");
    });
    const sdk = client();
    expect(Array.from(await sdk.readBytes("/a.txt"))).toEqual(Array.from(Buffer.from("hello")));
    expect(await sdk.readText("/a.txt")).toBe("hello");
    expect(last().query).toEqual({ path: "/a.txt" });
  });

  it("follows content redirects without forwarding the bearer token", async () => {
    route("GET", "/v1/files/content", (_request, response) => {
      response.writeHead(302, { location: "/object/presigned?sig=1" });
      response.end();
    });
    route("GET", "/object/presigned", (_request, response) => {
      response.writeHead(200);
      response.end("from-object-store");
    });
    expect(await client().readText("/big.bin")).toBe("from-object-store");
    expect(last().path).toBe("/object/presigned");
    expect(last().headers.authorization).toBeUndefined();
  });

  it("writes bytes and text with query options", async () => {
    route("PUT", "/v1/files/content", (request, response) =>
      sendJSON(response, 201, { status: "committed", revision: 4, item: { ...item("n.txt"), sizeBytes: request.body.byteLength } }),
    );
    const sdk = client();
    const written = await sdk.writeText("/dir/n.txt", "héllo", { mkdirs: true, mode: 0o644 });
    expect(written.item.sizeBytes).toBe(Buffer.byteLength("héllo"));
    expect(last().query).toEqual({ path: "/dir/n.txt", mkdirs: "true", mode: String(0o644) });
    expect(last().headers["content-type"]).toBe("text/plain; charset=utf-8");
    await sdk.writeBytes("/b.bin", new Uint8Array([1, 2, 3]), { branch: "dev" });
    expect(last().headers["content-type"]).toBe("application/octet-stream");
    expect(Array.from(last().body)).toEqual([1, 2, 3]);
    expect(last().query.branch).toBe("dev");
  });

  it("uploads large files through a presigned URL", async () => {
    route("POST", "/v1/files/uploads/prepare", (request, response) =>
      sendJSON(response, 201, {
        uploadID: "up/1",
        method: "PUT",
        url: `${baseURL}/presigned/upload?x=1`,
        headers: { "content-type": jsonBody(request).contentType, "x-amz-test": "yes" },
        objectKey: "objects/up1",
        expiresAt: "2026-12-18T01:00:00.000Z",
        item: item("large.bin"),
      }),
    );
    route("PUT", "/presigned/upload", (_request, response) => {
      response.writeHead(200);
      response.end();
    });
    route("POST", "/v1/files/uploads/up%2F1/finalize", (_request, response) =>
      sendJSON(response, 200, { status: "committed", revision: 9, item: item("large.bin") }),
    );
    const data = new Uint8Array(256 * 1024).map((_value, index) => index % 251);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(data.subarray(0, 100_000));
        controller.enqueue(data.subarray(100_000));
        controller.close();
      },
    });
    const sdk = client({ branch: "main" });
    const result = await sdk.uploadLarge("/large.bin", stream, { sizeBytes: data.byteLength, contentType: "application/x-test", mkdirs: true });
    expect(result.revision).toBe(9);
    const [prepare, upload, finalize] = requests;
    expect(jsonBody(prepare!)).toEqual({ path: "/large.bin", sizeBytes: data.byteLength, contentType: "application/x-test", mkdirs: true, branch: "main" });
    expect(upload!.headers.authorization).toBeUndefined();
    expect(upload!.headers["x-amz-test"]).toBe("yes");
    expect(Buffer.compare(upload!.body, Buffer.from(data))).toBe(0);
    expect(jsonBody(finalize!)).toEqual({ branch: "main" });

    requests = [];
    await sdk.uploadLarge("/large.bin", data, { sizeBytes: data.byteLength });
    expect(requests[1]!.body.byteLength).toBe(data.byteLength);
  });

  it("fails an upload when the presigned PUT is rejected", async () => {
    route("POST", "/v1/files/uploads/prepare", (_request, response) =>
      sendJSON(response, 201, { uploadID: "u2", method: "PUT", url: `${baseURL}/presigned/denied`, headers: {} }),
    );
    route("PUT", "/presigned/denied", (_request, response) => {
      response.writeHead(403);
      response.end("AccessDenied");
    });
    await expect(client().uploadLarge("/x", new Uint8Array([1]), { sizeBytes: 1 })).rejects.toMatchObject({ status: 403, message: "AccessDenied" });
    expect(requests.map((request) => request.path)).not.toContain("/v1/files/uploads/u2/finalize");
  });

  it("performs namespace mutations", async () => {
    const committed: Handler = (request, response) =>
      sendJSON(response, 200, { status: "committed", revision: 5, item: item(String(jsonBody(request).path ?? jsonBody(request).toPath)) });
    route("POST", "/v1/files/mkdir", committed);
    route("POST", "/v1/files/symlink", committed);
    route("POST", "/v1/files/rename", committed);
    route("DELETE", "/v1/files", (_request, response) => sendJSON(response, 200, { status: "committed", revision: 6, deletedCount: 2, itemID: "item-d" }));
    route("POST", "/v1/files/batch", (request, response) => {
      const operations = jsonBody(request).operations as Array<{ op: string }>;
      sendJSON(response, 200, { revision: 7, results: operations.map((operation) => ({ op: operation.op, status: "committed", revision: 7 })) });
    });
    const sdk = client({ branch: "dev" });

    await sdk.mkdir("/d", { parents: true, mode: 0o755 });
    expect(jsonBody(last())).toEqual({ path: "/d", parents: true, mode: 0o755, branch: "dev" });
    await sdk.symlink("/l", "/d", { parents: false });
    expect(jsonBody(last())).toEqual({ path: "/l", target: "/d", parents: false, branch: "dev" });
    await sdk.rename("/d", "/e", { replace: true });
    expect(jsonBody(last())).toEqual({ fromPath: "/d", toPath: "/e", replace: true, branch: "dev" });
    const deleted = await sdk.delete("/e", { recursive: true });
    expect(deleted.deletedCount).toBe(2);
    expect(last().query).toEqual({ path: "/e", recursive: "true", branch: "dev" });
    const chmod = await sdk.chmod("/f", 0o600);
    expect(chmod).toMatchObject({ op: "chmod", revision: 7 });
    expect(jsonBody(last())).toEqual({ branch: "dev", operations: [{ op: "chmod", path: "/f", mode: 0o600 }] });
    const batch = await sdk.batch([{ op: "mkdir", path: "/m" }, { op: "put_inline", path: "/m/a", contentBase64: "aGk=" }], { branch: "main" });
    expect(batch.results.map((result) => result.op)).toEqual(["mkdir", "put_inline"]);
    expect(jsonBody(last()).branch).toBe("main");
  });

  it("manages branches", async () => {
    const summary = { id: "feature/x", parentBranchID: "main", baseRevision: 1, headRevision: 1, createdBy: null, createdAt: "2026-12-18T00:00:00.000Z" };
    route("GET", "/v1/branches", (_request, response) => sendJSON(response, 200, { branches: [summary] }));
    route("POST", "/v1/branches", (_request, response) => sendJSON(response, 201, summary));
    route("POST", "/v1/branches/feature%2Fx/land", (_request, response) =>
      sendJSON(response, 200, { landed: true, revision: 8, appliedCount: 2, targetBranchID: "main", sourceBranchID: "feature/x" }),
    );
    route("DELETE", "/v1/branches/feature%2Fx", (_request, response) => sendJSON(response, 200, { deleted: true, id: "feature/x" }));
    const sdk = client();
    expect(await sdk.listBranches()).toEqual([summary]);
    expect(await sdk.createBranch({ name: "feature/x", fromBranch: "main" })).toEqual(summary);
    expect(jsonBody(last())).toEqual({ name: "feature/x", fromBranch: "main" });
    const landed = await sdk.landBranch("feature/x", { strategy: "source_wins" });
    expect(landed.appliedCount).toBe(2);
    expect(jsonBody(last())).toEqual({ strategy: "source_wins" });
    expect(await sdk.deleteBranch("feature/x")).toEqual({ deleted: true, id: "feature/x" });
  });

  it("maps branch conflicts to SupadriveApiError", async () => {
    route("POST", "/v1/branches/b/land", (_request, response) =>
      sendJSON(response, 409, { error: "branch conflict", conflicts: [{ path: "/a", itemID: "i", reason: "modified" }] }),
    );
    const error = await client().landBranch("b").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SupadriveApiError);
    expect(error).toMatchObject({ status: 409, message: "branch conflict", code: undefined });
    expect((error as SupadriveApiError).body).toMatchObject({ conflicts: [{ path: "/a" }] });
  });

  it("lists and reverts versions", async () => {
    route("GET", "/v1/files/versions", (_request, response) =>
      sendJSON(response, 200, { itemID: "item-a", branchID: "main", versions: [{ id: "v2", version: 2 }, { id: "v1", version: 1 }] }),
    );
    route("POST", "/v1/files/revert", (_request, response) => sendJSON(response, 200, { status: "committed", revision: 10, item: item("a") }));
    const sdk = client();
    const versions = await sdk.listVersions("/a", { limit: 2 });
    expect(versions.versions.map((version) => version.version)).toEqual([2, 1]);
    expect(last().query).toEqual({ path: "/a", limit: "2" });
    const reverted = await sdk.revertVersion("/a", 1, { branch: "main" });
    expect(reverted.revision).toBe(10);
    expect(jsonBody(last())).toEqual({ path: "/a", version: 1, branch: "main" });
  });

  it("acquires, lists, and releases locks", async () => {
    const lock = { fileSpaceID: "fs-1", branchID: "main", itemID: "item-a", ownerID: "vm-1", lockType: "write", rangeStart: 0, rangeEnd: -1, expiresAt: "2026-12-18T00:00:30.000Z" };
    route("POST", "/v1/files/locks/acquire", (_request, response) => sendJSON(response, 200, { lock }));
    route("GET", "/v1/files/locks", (_request, response) => sendJSON(response, 200, { locks: [lock] }));
    route("POST", "/v1/files/locks/release", (_request, response) => sendJSON(response, 200, { released: true }));
    const sdk = client({ branch: "main" });
    expect(await sdk.acquireLock({ path: "/a", ownerID: "vm-1", lockType: "write", rangeStart: 10, rangeEnd: 20, ttlSeconds: 15 })).toEqual(lock);
    expect(jsonBody(last())).toEqual({ path: "/a", ownerID: "vm-1", lockType: "write", rangeStart: 10, rangeEnd: 20, ttlSeconds: 15, branch: "main" });
    expect(await sdk.listLocks("/a")).toEqual([lock]);
    expect(last().query).toEqual({ path: "/a", branch: "main" });
    expect(await sdk.releaseLock({ path: "/a", ownerID: "vm-1" })).toBe(true);
    expect(jsonBody(last())).toEqual({ path: "/a", ownerID: "vm-1", branch: "main" });
  });

  it("surfaces lock conflicts as 409 errors with the conflicting holder", async () => {
    const conflict = { ownerID: "vm-2", lockType: "write", rangeStart: 0, rangeEnd: -1, expiresAt: "2026-12-18T00:00:30.000Z" };
    route("POST", "/v1/files/locks/acquire", (_request, response) => sendJSON(response, 409, { error: "file is locked", conflict }));
    const error = await client().acquireLock({ path: "/a", ownerID: "vm-1", lockType: "read" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SupadriveApiError);
    expect((error as SupadriveApiError).status).toBe(409);
    expect((error as SupadriveApiError).message).toBe("file is locked");
    expect((error as SupadriveApiError).body).toEqual({ error: "file is locked", conflict });
  });

  it("fetches encryption keys by version", async () => {
    route("GET", "/v1/files/encryption/key", (request, response) => {
      if (request.query.version === "9") {
        sendJSON(response, 404, { error: "resource not found", code: "resource_not_found" });
        return;
      }
      sendJSON(response, 200, { encryptionMode: "managed_kms", dekVersion: Number(request.query.version ?? 2), dekBase64: "a2V5" });
    });
    const sdk = client();
    expect(await sdk.getEncryptionKey()).toEqual({ encryptionMode: "managed_kms", dekVersion: 2, dekBase64: "a2V5" });
    expect(last().query).toEqual({});
    expect((await sdk.getEncryptionKey({ version: 1 })).dekVersion).toBe(1);
    expect(last().query).toEqual({ version: "1" });
    await expect(sdk.getEncryptionKey({ version: 9 })).rejects.toMatchObject({ status: 404, code: "resource_not_found" });
  });

  it("maps plain-text error bodies", async () => {
    route("GET", "/v1/keys/me", (_request, response) => {
      response.writeHead(401, { "content-type": "text/plain" });
      response.end("missing access key");
    });
    await expect(client().keyInfo()).rejects.toMatchObject({ status: 401, message: "missing access key", body: "missing access key", code: undefined });
  });

  it("streams revision events across arbitrary chunk boundaries", async () => {
    const frames =
      ": comment\r\n\r\n" +
      "event: revision\r\nid: 4\r\ndata: {\"fileSpaceID\":\"fs-1\",\"revision\":4,\"branchID\":\"main\"}\r\nretry: 1000\r\n\r\n" +
      "event: heartbeat\ndata: {}\n\n" +
      "event: revision\ndata: {\"fileSpaceID\":\"fs-1\",\n" +
      "data: \"revision\":5,\"branchID\":\"main\"}\n\n" +
      "event: revision\ndata:{\"revision\":6}\n\n";
    route("GET", "/v1/files/events", async (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const bytes = Buffer.from(frames);
      for (let offset = 0; offset < bytes.byteLength; offset += 7) {
        response.write(bytes.subarray(offset, offset + 7));
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      response.end();
    });
    const events = [];
    for await (const event of client({ branch: "main" }).subscribeEvents({ after: 3 })) {
      events.push(event);
    }
    expect(events).toEqual([
      { fileSpaceID: "fs-1", revision: 4, branchID: "main" },
      { fileSpaceID: "fs-1", revision: 5, branchID: "main" },
      { revision: 6 },
    ]);
    expect(last().query).toEqual({ after: "3", branch: "main" });
    expect(last().headers.accept).toBe("text/event-stream");
  });

  it("stops an open event stream when the consumer breaks or aborts", async () => {
    let closed!: () => void;
    const streamClosed = new Promise<void>((resolve) => { closed = resolve; });
    route("GET", "/v1/files/events", (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("event: revision\ndata: {\"revision\":1}\n\n");
      response.on("close", () => closed());
    });
    for await (const event of client().subscribeEvents()) {
      expect(event.revision).toBe(1);
      break;
    }
    await streamClosed;

    const controller = new AbortController();
    route("GET", "/v1/files/events", (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(":\n\n");
      setTimeout(() => controller.abort(), 10);
    });
    const consume = async () => {
      for await (const _event of client().subscribeEvents({ signal: controller.signal })) {
        throw new Error("unexpected event");
      }
    };
    await expect(consume()).rejects.toThrow();
  });

  it("yields key revocation events alongside revisions", async () => {
    route("GET", "/v1/files/events", (_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        "event: revision\ndata: {\"revision\":2}\n\n" +
          "event: key_revoked\ndata: {\"type\":\"key_revoked\",\"fileSpaceID\":\"fs-1\",\"keyIDs\":[\"k-1\"],\"emittedAt\":\"2026-12-19T00:00:00.000Z\"}\n\n",
      );
    });
    const events = [];
    for await (const event of client().subscribeEvents()) events.push(event);
    expect(events).toEqual([
      { revision: 2 },
      { type: "key_revoked", fileSpaceID: "fs-1", keyIDs: ["k-1"], emittedAt: "2026-12-19T00:00:00.000Z" },
    ]);
  });

  it("rejects the event stream on HTTP errors", async () => {
    route("GET", "/v1/files/events", (_request, response) => sendJSON(response, 403, { error: "forbidden", code: "forbidden" }));
    const iterator = client().subscribeEvents();
    await expect(iterator.next()).rejects.toMatchObject({ status: 403, code: "forbidden" });
  });

  it("reads byte ranges and patches at an offset", async () => {
    route("GET", "/v1/files/content", (_request, response) => {
      response.writeHead(206, { "content-range": "bytes 2-4/10", "content-type": "application/octet-stream" });
      response.end(Buffer.from("cde"));
    });
    const range = await client().readRange("/a.txt", 2, 4);
    expect(new TextDecoder().decode(range.bytes)).toBe("cde");
    expect(range).toMatchObject({ start: 2, end: 4, totalSize: 10 });
    expect(last().headers.range).toBe("bytes=2-4");

    route("PUT", "/v1/files/content", (_request, response) => sendJSON(response, 200, { revision: 3, item: item("a.txt") }));
    await client().patchBytes("/a.txt", 5, new Uint8Array([1, 2]));
    expect(last().query).toEqual({ path: "/a.txt", offset: "5" });
    expect([...last().body]).toEqual([1, 2]);

    await client().writeText("/a.txt", "x", { overwrite: false });
    expect(last().query).toMatchObject({ path: "/a.txt", overwrite: "false" });
  });

  it("stats many paths, syncs, and links", async () => {
    route("POST", "/v1/files/stats", (_request, response) =>
      sendJSON(response, 200, { revision: 1, branchID: "main", results: [{ path: "/a", status: 200, item: item("a") }, { path: "/b", status: 404, error: "resource not found" }] }));
    const stats = await client({ branch: "main" }).statMany(["/a", "/b"]);
    expect(stats.results.map((entry) => entry.status)).toEqual([200, 404]);
    expect(jsonBody(last())).toEqual({ paths: ["/a", "/b"], branch: "main" });

    route("POST", "/v1/files/sync", (_request, response) =>
      sendJSON(response, 200, { synced: true, revision: 1, branchID: "main", syncedAt: "2026-12-19T00:00:00.000Z" }));
    expect((await client().sync()).synced).toBe(true);

    route("POST", "/v1/files/link", (_request, response) => sendJSON(response, 201, { revision: 2, item: { ...item("b"), nlink: 2 } }));
    const linked = await client().link("/a", "/b");
    expect(linked.item?.nlink).toBe(2);
    expect(jsonBody(last())).toEqual({ targetPath: "/a", linkPath: "/b" });
  });

  it("previews branch conflicts and lists regions", async () => {
    route("GET", "/v1/branches/feature/conflicts", (_request, response) =>
      sendJSON(response, 200, { sourceBranchID: "feature", targetBranchID: "main", canLand: false, conflicts: [{ path: "/a", itemID: "i", reason: "modified" }], createCount: 0, updateCount: 1, deleteCount: 0 }));
    const preview = await client().branchConflicts("feature", { targetBranch: "main" });
    expect(preview.canLand).toBe(false);
    expect(last().query).toEqual({ targetBranch: "main" });

    route("GET", "/v1/regions", (_request, response) =>
      sendJSON(response, 200, { regions: ["us-east-1"], multiZoneRegions: ["us-east-1"], highPerformanceRegions: [] }));
    expect((await client().listRegions()).regions).toEqual(["us-east-1"]);
  });

  it("creates, lists, and revokes access keys", async () => {
    const summary = { id: "k-2", teamID: "t", workspaceID: "w", fileSpaceID: "fs-1", branchID: null, name: "child", keyPrefix: "sd_k_ab", access: "read", ownerType: "user", parentKeyID: "k-1", createdBy: "u", createdAt: "2026-12-19T00:00:00.000Z", expiresAt: null, revokedAt: null, lastUsedAt: null };
    route("POST", "/v1/keys", (_request, response) => sendJSON(response, 201, { ...summary, secret: "sd_k_child" }));
    const created = await client().createKey({ name: "child", access: "read", fileSpaceID: "fs-1" });
    expect(created.parentKeyID).toBe("k-1");
    expect(jsonBody(last())).toEqual({ name: "child", access: "read", fileSpaceID: "fs-1" });

    route("GET", "/v1/keys", (_request, response) => sendJSON(response, 200, { keys: [summary] }));
    expect(await client().listKeys({ teamID: "t" })).toEqual([summary]);
    expect(last().query).toEqual({ teamID: "t" });

    route("DELETE", "/v1/keys/k-2", (_request, response) => sendJSON(response, 200, { revoked: true, id: "k-2", revokedIDs: ["k-2"] }));
    expect((await client().revokeKey("k-2")).revokedIDs).toEqual(["k-2"]);
  });
});
