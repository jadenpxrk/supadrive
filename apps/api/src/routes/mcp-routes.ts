import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { fileSpaceDeletionPhrase } from "../contracts/account.js";
import { isAccessKeyToken } from "../services/access-key.js";
import { accessTokenFromAuthorization, type ResolvedAccessKey } from "../store/account-store.js";
import type { SupadriveRouteContext } from "./app-context.js";

const PROTOCOL_VERSION = "2025-03-26";
const READ_LIMIT_BYTES = 256 * 1024;
const WRITE_LIMIT_BYTES = 1024 * 1024;

type JsonRpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type Caller = { token: string; key: ResolvedAccessKey | null };
type ToolArgs = Record<string, unknown>;
type ToolOutcome = { result: unknown; isError?: boolean; status?: 401 | 403 };

const branchProperty = { type: "string", description: "Branch name. Defaults to main or the key branch." };
const driveProperty = { type: "string", description: "Drive ID when the key or session is not bound to one drive." };
const pathProperty = { type: "string", description: "Absolute path inside the drive." };

const tools = [
  tool("list_entries", "List directory entries.", { path: pathProperty, cursor: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 1000 } }),
  tool("stat", "Stat one path.", { path: pathProperty }, ["path"]),
  tool("stat_many", "Stat up to 64 paths against one snapshot.", { paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 64 } }, ["paths"]),
  tool("read_file", "Read up to 256 KiB of a file.", {
    path: pathProperty,
    range: { type: "object", properties: { start: { type: "integer", minimum: 0 }, end: { type: "integer", minimum: 0 } }, required: ["start"] },
    encoding: { type: "string", enum: ["utf8", "base64"] },
  }, ["path"]),
  tool("write_file", "Write up to 1 MiB to a file.", {
    path: pathProperty,
    content: { type: "string" },
    encoding: { type: "string", enum: ["utf8", "base64"] },
    overwrite: { type: "boolean" },
    offset: { type: "integer", minimum: 0 },
    mkdirs: { type: "boolean" },
    contentType: { type: "string" },
  }, ["path", "content"]),
  tool("mkdir", "Create a directory.", { path: pathProperty, parents: { type: "boolean" }, mode: { type: "integer" } }, ["path"]),
  tool("rename", "Rename or move a path.", { fromPath: pathProperty, toPath: pathProperty, overwrite: { type: "boolean" }, replace: { type: "boolean" } }, ["fromPath", "toPath"]),
  tool("remove", "Remove a path.", { path: pathProperty, recursive: { type: "boolean" } }, ["path"]),
  tool("batch", "Apply Files API batch operations in order.", { operations: { type: "array", items: { type: "object" }, minItems: 1 } }, ["operations"]),
  tool("sync", "Return a storage receipt for the current revision.", {}),
  tool("fork_branch", "Create a branch.", { name: { type: "string" }, fromBranch: { type: "string" } }, ["name"]),
  tool("branch_conflicts", "Preview conflicts for landing a branch.", { branchID: { type: "string" }, branchName: { type: "string" }, targetBranch: { type: "string" } }),
  tool("land_branch", "Land a branch into its parent or target.", {
    branchID: { type: "string" },
    branchName: { type: "string" },
    targetBranch: { type: "string" },
    strategy: { type: "string", enum: ["fail", "source_wins"] },
  }),
  tool("list_drives", "List drives in the workspace.", { workspaceId: { type: "string" }, teamId: { type: "string" } }, [], false),
  tool("create_drive", "Create a drive in the workspace.", {
    name: { type: "string" },
    workspaceId: { type: "string" },
    teamId: { type: "string" },
    caseSensitive: { type: "boolean" },
    encryptionMode: { type: "string", enum: ["none", "managed_kms", "client_e2ee"] },
    storageClass: { type: "string", enum: ["multi-zone", "high-performance"] },
    region: { type: "string" },
  }, ["name"], false),
  tool("delete_drive", "Delete a drive.", {
    driveId: driveProperty,
    workspaceId: { type: "string" },
    teamId: { type: "string" },
    confirmationPhrase: { type: "string", enum: [fileSpaceDeletionPhrase] },
    code: { type: "string", description: "Emailed confirmation code for session callers." },
  }, ["driveId", "confirmationPhrase"], false),
];

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[] = [], driveScoped = true) {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: driveScoped ? { ...properties, branch: branchProperty, driveId: driveProperty } : properties,
      required,
      additionalProperties: false,
    },
  };
}

function stringArg(args: ToolArgs, name: string): string | undefined {
  const value = args[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

async function responseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function outcome(response: Response): Promise<ToolOutcome> {
  const result = await responseBody(response);
  if (response.status === 401 || response.status === 403) return { result, isError: true, status: response.status };
  return response.ok ? { result } : { result: { status: response.status, ...(typeof result === "object" && result ? result : { error: result }) }, isError: true };
}

function toolError(message: string): ToolOutcome {
  return { result: { error: message }, isError: true };
}

export function registerMcpRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { store, config, now } = ctx;

  const authenticate = async (context: Context): Promise<Caller | null> => {
    const token = accessTokenFromAuthorization(context.req.header("authorization"));
    if (!token) return null;
    try {
      if (isAccessKeyToken(token)) {
        return { token, key: await store.resolveAccessKey({ token, now: now(), storage: config.storage }) };
      }
      await store.sessionUserID({ token, now: now() });
      return { token, key: null };
    } catch {
      return null;
    }
  };

  const scopeHeaders = (context: Context, args: ToolArgs): Record<string, string> => {
    const teamID = stringArg(args, "teamId") ?? context.req.header("x-supadrive-team-id");
    const workspaceID = stringArg(args, "workspaceId") ?? context.req.header("x-space-workspace-id") ?? context.req.header("x-supadrive-workspace-id");
    const fileSpaceID = stringArg(args, "driveId") ?? context.req.header("x-space-drive-id") ?? context.req.header("x-supadrive-file-space-id");
    return {
      ...(teamID ? { "x-supadrive-team-id": teamID } : {}),
      ...(workspaceID ? { "x-supadrive-workspace-id": workspaceID } : {}),
      ...(fileSpaceID ? { "x-supadrive-file-space-id": fileSpaceID } : {}),
    };
  };

  const workspaceScope = async (context: Context, caller: Caller, args: ToolArgs): Promise<{ teamID: string; workspaceID: string } | null> => {
    if (caller.key) return { teamID: caller.key.teamID, workspaceID: caller.key.workspaceID };
    const headers = scopeHeaders(context, args);
    const workspaceID = headers["x-supadrive-workspace-id"];
    if (!workspaceID) return null;
    const teamID = headers["x-supadrive-team-id"] ?? (await store.workspaceByIDRecord(workspaceID))?.teamID;
    return teamID ? { teamID, workspaceID } : null;
  };

  const callTool = async (context: Context, caller: Caller, name: string, args: ToolArgs): Promise<ToolOutcome> => {
    const headers = { authorization: `Bearer ${caller.token}`, ...scopeHeaders(context, args) };
    const branch = stringArg(args, "branch");
    const request = async (method: string, path: string, query: Record<string, string | undefined>, init: { body?: string | Uint8Array; headers?: Record<string, string> } = {}) => {
      const search = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined));
      return await app.request(`${path}${search.size > 0 ? `?${search}` : ""}`, {
        method,
        headers: { ...headers, ...init.headers },
        ...(init.body === undefined ? {} : { body: init.body }),
      });
    };
    const json = (method: string, path: string, body: unknown) =>
      request(method, path, {}, { body: JSON.stringify(body), headers: { "content-type": "application/json" } });

    switch (name) {
    case "list_entries": {
      const limit = typeof args.limit === "number" ? String(args.limit) : undefined;
      return await outcome(await request("GET", "/v1/files/tree", { path: stringArg(args, "path") ?? "/", cursor: stringArg(args, "cursor"), limit, branch }));
    }
    case "stat":
      return await outcome(await request("GET", "/v1/files/stat", { path: stringArg(args, "path"), branch }));
    case "stat_many":
      return await outcome(await json("POST", "/v1/files/stats", { paths: args.paths, ...(branch ? { branch } : {}) }));
    case "read_file": {
      const range = typeof args.range === "object" && args.range !== null ? args.range as { start?: unknown; end?: unknown } : undefined;
      const start = typeof range?.start === "number" ? range.start : 0;
      const end = typeof range?.end === "number" ? range.end : start + READ_LIMIT_BYTES - 1;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) return toolError("invalid range");
      if (end - start + 1 > READ_LIMIT_BYTES) return toolError("read_file returns at most 256 KiB per call");
      const response = await request("GET", "/v1/files/content", { path: stringArg(args, "path"), branch }, { headers: { range: `bytes=${start}-${end}` } });
      const contentRange = response.headers.get("content-range") ?? "";
      const totalSize = Number(contentRange.split("/")[1] ?? Number.NaN);
      if (response.status === 416 && totalSize === 0 && start === 0) {
        return { result: { path: stringArg(args, "path"), encoding: stringArg(args, "encoding") ?? "utf8", content: "", totalSize: 0, start: 0, end: -1 } };
      }
      if (response.status !== 206 && response.status !== 200) return await outcome(response);
      const bytes = Buffer.from(await response.arrayBuffer());
      const size = Number.isFinite(totalSize) ? totalSize : bytes.byteLength;
      if (!range && size > READ_LIMIT_BYTES) return toolError("file is larger than 256 KiB; pass a range");
      const encoding = stringArg(args, "encoding") === "base64" ? "base64" : "utf8";
      return {
        result: {
          path: stringArg(args, "path"),
          encoding,
          content: bytes.toString(encoding),
          totalSize: size,
          start,
          end: start + bytes.byteLength - 1,
        },
      };
    }
    case "write_file": {
      if (typeof args.content !== "string") return toolError("content must be a string");
      const bytes = stringArg(args, "encoding") === "base64" ? Buffer.from(args.content, "base64") : Buffer.from(args.content, "utf8");
      if (bytes.byteLength > WRITE_LIMIT_BYTES) return toolError("write_file accepts at most 1 MiB per call");
      return await outcome(await request("PUT", "/v1/files/content", {
        path: stringArg(args, "path"),
        branch,
        ...(typeof args.overwrite === "boolean" ? { overwrite: String(args.overwrite) } : {}),
        ...(typeof args.offset === "number" ? { offset: String(args.offset) } : {}),
        ...(typeof args.mkdirs === "boolean" ? { mkdirs: String(args.mkdirs) } : {}),
      }, { body: bytes, headers: { "content-type": stringArg(args, "contentType") ?? "application/octet-stream" } }));
    }
    case "mkdir":
      return await outcome(await json("POST", "/v1/files/mkdir", { path: args.path, parents: args.parents, mode: args.mode, branch }));
    case "rename":
      return await outcome(await json("POST", "/v1/files/rename", { fromPath: args.fromPath, toPath: args.toPath, replace: args.overwrite ?? args.replace, branch }));
    case "remove":
      return await outcome(await request("DELETE", "/v1/files", {
        path: stringArg(args, "path"),
        branch,
        ...(typeof args.recursive === "boolean" ? { recursive: String(args.recursive) } : {}),
      }));
    case "batch":
      return await outcome(await json("POST", "/v1/files/batch", { operations: args.operations, branch }));
    case "sync":
      return await outcome(await json("POST", "/v1/files/sync", { branch }));
    case "fork_branch":
      return await outcome(await json("POST", "/v1/branches", { name: args.name, fromBranch: args.fromBranch }));
    case "branch_conflicts":
    case "land_branch": {
      const branchID = stringArg(args, "branchID") ?? stringArg(args, "branchName");
      if (!branchID) return toolError("branchID is required");
      if (name === "branch_conflicts") {
        return await outcome(await request("GET", `/v1/branches/${encodeURIComponent(branchID)}/conflicts`, { targetBranch: stringArg(args, "targetBranch") }));
      }
      return await outcome(await json("POST", `/v1/branches/${encodeURIComponent(branchID)}/land`, {
        targetBranch: args.targetBranch,
        strategy: args.strategy,
      }));
    }
    case "list_drives": {
      const scope = await workspaceScope(context, caller, args);
      if (!scope) return toolError("workspaceId is required");
      const drives = [];
      for (const fileSpace of await store.workspaceFileSpaces(scope.workspaceID)) {
        if (fileSpace.teamID !== scope.teamID || (caller.key?.fileSpaceID && caller.key.fileSpaceID !== fileSpace.id)) continue;
        try {
          await store.storageGrantContext({ ...scope, fileSpaceID: fileSpace.id, token: caller.token, now: now(), storage: config.storage, minAccess: "read" });
        } catch {
          continue;
        }
        drives.push({
          id: fileSpace.id,
          name: fileSpace.name,
          encryptionMode: fileSpace.encryptionMode ?? "none",
          storageClass: fileSpace.storageClass ?? "multi-zone",
          region: fileSpace.region ?? null,
          caseSensitive: Boolean(fileSpace.caseSensitive),
          createdAt: fileSpace.createdAt,
        });
      }
      return { result: { teamID: scope.teamID, workspaceID: scope.workspaceID, drives } };
    }
    case "create_drive": {
      const scope = await workspaceScope(context, caller, args);
      if (!scope) return toolError("workspaceId is required");
      return await outcome(await json("POST", `/v1/teams/${scope.teamID}/workspaces/${scope.workspaceID}/file-spaces`, {
        name: args.name,
        deviceID: "mcp",
        caseSensitive: args.caseSensitive,
        encryptionMode: args.encryptionMode,
        storageClass: args.storageClass,
        region: args.region,
      }));
    }
    case "delete_drive": {
      const scope = await workspaceScope(context, caller, args);
      const fileSpaceID = stringArg(args, "driveId");
      if (!scope || !fileSpaceID) return toolError("workspaceId and driveId are required");
      if (args.confirmationPhrase !== fileSpaceDeletionPhrase) return toolError(`confirmationPhrase must be "${fileSpaceDeletionPhrase}"`);
      if (!caller.key) {
        return await outcome(await json("DELETE", `/v1/teams/${scope.teamID}/workspaces/${scope.workspaceID}/file-spaces/${fileSpaceID}`, {
          confirmationPhrase: args.confirmationPhrase,
          code: args.code,
        }));
      }
      if (!caller.key.isAdmin || caller.key.fileSpaceID !== null) {
        return { result: { error: "delete_drive requires a workspace admin key" }, isError: true, status: 403 };
      }
      try {
        const scheduled = await store.scheduleFileSpaceDeletion({
          ...scope,
          fileSpaceID,
          token: caller.token,
          now: now(),
          storage: config.storage,
          confirmationPhrase: fileSpaceDeletionPhrase,
        });
        return { result: { deleted: true, id: fileSpaceID, scheduledPurgeAt: scheduled.purgeAt } };
      } catch (error) {
        const message = error instanceof Error ? error.message : "request failed";
        if (message.includes("forbidden")) return { result: { error: message }, isError: true, status: 403 };
        return toolError(message.includes("not found") ? "drive not found" : "request failed");
      }
    }
    default:
      return toolError(`unknown tool: ${name}`);
    }
  };

  const handle = async (context: Context, caller: Caller, message: JsonRpcRequest): Promise<{ body?: unknown; status?: 401 | 403 }> => {
    const id = message.id ?? null;
    const reply = (result: unknown) => ({ body: { jsonrpc: "2.0", id, result } });
    const fail = (code: number, text: string, status?: 401 | 403) => ({ body: { jsonrpc: "2.0", id, error: { code, message: text } }, ...(status ? { status } : {}) });
    if (message.jsonrpc !== "2.0" || typeof message.method !== "string") return fail(-32600, "invalid request");
    if (message.id === undefined) return {};
    switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "supadrive-mcp", version: "0.1.0" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools });
    case "tools/call": {
      const name = message.params?.name;
      const args = message.params?.arguments ?? {};
      if (typeof name !== "string" || typeof args !== "object" || args === null || Array.isArray(args)) {
        return fail(-32602, "invalid tool call");
      }
      if (!tools.some((candidate) => candidate.name === name)) return fail(-32602, `unknown tool: ${name}`);
      const result = await callTool(context, caller, name, args as ToolArgs);
      if (result.status) return fail(result.status === 401 ? -32001 : -32003, JSON.stringify(result.result), result.status);
      return reply({ content: [{ type: "text", text: JSON.stringify(result.result) }], ...(result.isError ? { isError: true } : {}) });
    }
    default:
      return fail(-32601, `method not found: ${message.method}`);
    }
  };

  app.use("/mcp", bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: (context) => context.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "request body too large" } }, 413),
  }));

  app.post("/mcp", async (context) => {
    const caller = await authenticate(context);
    if (!caller) {
      context.header("WWW-Authenticate", "Bearer");
      return context.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "authentication required" } }, 401);
    }
    let payload: unknown;
    try {
      payload = await context.req.json();
    } catch {
      return context.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
    }
    const messages = (Array.isArray(payload) ? payload : [payload]) as JsonRpcRequest[];
    if (messages.length === 0) {
      return context.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } }, 400);
    }
    const results = [];
    for (const message of messages) {
      results.push(await handle(context, caller, typeof message === "object" && message !== null ? message : {}));
    }
    const status = results.find((result) => result.status)?.status;
    const bodies = results.flatMap((result) => result.body === undefined ? [] : [result.body]);
    if (bodies.length === 0) return context.body(null, 202);
    return context.json(Array.isArray(payload) ? bodies : bodies[0], status ?? 200);
  });

  app.get("/mcp", (context) => {
    context.header("Allow", "POST, DELETE");
    return context.json({ error: "server-sent event streams are not offered" }, 405);
  });

  app.delete("/mcp", (context) => context.json({ terminated: true }));
}
