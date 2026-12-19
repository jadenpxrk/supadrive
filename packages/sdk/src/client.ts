import type {
  AccessKeyInfo,
  AcquireLockInput,
  BatchOperation,
  BatchOperationResult,
  BatchResult,
  BranchOption,
  BranchConflictsResult,
  BranchSummary,
  CreateBranchInput,
  CreateKeyInput,
  CreatedAccessKey,
  AccessKeySummary,
  DeleteOptions,
  DeleteResult,
  EncryptionKeyInfo,
  FetchLike,
  FileEvent,
  FileLock,
  LandBranchOptions,
  LandBranchResult,
  ListVersionsOptions,
  ListKeysOptions,
  ListVersionsResult,
  MkdirOptions,
  MutationResult,
  PatchOptions,
  ReadRangeResult,
  RegionsResult,
  ReleaseLockInput,
  RenameOptions,
  RevokeKeyResult,
  StatManyResult,
  StatResult,
  SubscribeEventsOptions,
  SupadriveClientOptions,
  SymlinkOptions,
  SyncReceipt,
  TreeOptions,
  TreeResult,
  UploadLargeOptions,
  WriteOptions,
} from "./types.js";

type QueryValue = string | number | boolean | undefined;

type RequestOptions = {
  query?: Record<string, QueryValue>;
  json?: unknown;
  body?: Uint8Array;
  headers?: Record<string, string>;
  redirect?: RequestInit["redirect"];
  signal?: AbortSignal;
};

export class SupadriveApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly body: unknown;

  constructor(status: number, code: string | undefined, message: string, body: unknown) {
    super(message);
    this.name = "SupadriveApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

async function apiError(response: Response): Promise<SupadriveApiError> {
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const message = typeof record.error === "string" ? record.error : text || response.statusText || `HTTP ${response.status}`;
  const code = typeof record.code === "string" ? record.code : undefined;
  return new SupadriveApiError(response.status, code, message, body);
}

function parseSSEFrame(frame: string): { event: string; data: string } | null {
  let event = "message";
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (line === "" || line.startsWith(":")) continue;
    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    const value = separator === -1 ? "" : line.slice(separator + 1).replace(/^ /, "");
    if (field === "event") event = value;
    if (field === "data") data.push(value);
  }
  return data.length === 0 ? null : { event, data: data.join("\n") };
}

export class SupadriveClient {
  private readonly baseURL: string;
  private readonly token: string;
  private readonly scopeHeaders: Record<string, string>;
  private readonly defaultBranch: string | undefined;
  private readonly fetchImpl: FetchLike;

  constructor(options: SupadriveClientOptions) {
    this.baseURL = options.baseURL.replace(/\/+$/, "");
    this.token = options.token;
    this.defaultBranch = options.branch;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.scopeHeaders = {
      ...(options.teamID ? { "x-supadrive-team-id": options.teamID } : {}),
      ...(options.workspaceID ? { "x-supadrive-workspace-id": options.workspaceID } : {}),
      ...(options.fileSpaceID ? { "x-supadrive-file-space-id": options.fileSpaceID } : {}),
    };
  }

  keyInfo(): Promise<AccessKeyInfo> {
    return this.json("GET", "/v1/keys/me");
  }

  createKey(input: CreateKeyInput): Promise<CreatedAccessKey> {
    return this.json("POST", "/v1/keys", { json: input });
  }

  async listKeys(opts: ListKeysOptions = {}): Promise<AccessKeySummary[]> {
    const result = await this.json<{ keys: AccessKeySummary[] }>("GET", "/v1/keys", { query: opts });
    return result.keys;
  }

  revokeKey(keyID: string): Promise<RevokeKeyResult> {
    return this.json("DELETE", `/v1/keys/${encodeURIComponent(keyID)}`);
  }

  listRegions(): Promise<RegionsResult> {
    return this.json("GET", "/v1/regions");
  }

  statMany(paths: string[], opts: BranchOption = {}): Promise<StatManyResult> {
    return this.json("POST", "/v1/files/stats", { json: { paths, branch: this.branch(opts) } });
  }

  stat(path: string, opts: BranchOption = {}): Promise<StatResult> {
    return this.json("GET", "/v1/files/stat", { query: { path, branch: this.branch(opts) } });
  }

  tree(path = "/", opts: TreeOptions = {}): Promise<TreeResult> {
    return this.json("GET", "/v1/files/tree", {
      query: { path, branch: this.branch(opts), cursor: opts.cursor, limit: opts.limit },
    });
  }

  private async fetchContent(path: string, opts: BranchOption, range?: string): Promise<Response> {
    const headers = range ? { range } : undefined;
    const response = await this.request("GET", "/v1/files/content", {
      query: { path, branch: this.branch(opts) },
      ...(headers ? { headers } : {}),
      redirect: "manual",
    });
    const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (!location) return response;
    await response.body?.cancel();
    const object = await this.fetchImpl(new URL(location, this.baseURL), headers ? { headers } : undefined);
    if (!object.ok) throw await apiError(object);
    return object;
  }

  async readBytes(path: string, opts: BranchOption = {}): Promise<Uint8Array> {
    return new Uint8Array(await (await this.fetchContent(path, opts)).arrayBuffer());
  }

  async readRange(path: string, start: number, end?: number, opts: BranchOption = {}): Promise<ReadRangeResult> {
    const response = await this.fetchContent(path, opts, `bytes=${start}-${end ?? ""}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
    return match
      ? { bytes, start: Number(match[1]), end: Number(match[2]), totalSize: Number(match[3]) }
      : { bytes, start: 0, end: bytes.byteLength - 1, totalSize: bytes.byteLength };
  }

  async readText(path: string, opts: BranchOption = {}): Promise<string> {
    return new TextDecoder().decode(await this.readBytes(path, opts));
  }

  writeBytes(path: string, data: Uint8Array, opts: WriteOptions = {}): Promise<MutationResult> {
    return this.json("PUT", "/v1/files/content", {
      query: { path, branch: this.branch(opts), mkdirs: opts.mkdirs, mode: opts.mode, overwrite: opts.overwrite },
      body: data,
      headers: { "content-type": opts.contentType ?? "application/octet-stream" },
    });
  }

  patchBytes(path: string, offset: number, data: Uint8Array, opts: PatchOptions = {}): Promise<MutationResult> {
    return this.json("PUT", "/v1/files/content", {
      query: { path, branch: this.branch(opts), offset },
      body: data,
      headers: { "content-type": opts.contentType ?? "application/octet-stream" },
    });
  }

  link(targetPath: string, linkPath: string, opts: BranchOption = {}): Promise<MutationResult> {
    return this.json("POST", "/v1/files/link", { json: { targetPath, linkPath, branch: this.branch(opts) } });
  }

  sync(opts: BranchOption = {}): Promise<SyncReceipt> {
    return this.json("POST", "/v1/files/sync", { json: { branch: this.branch(opts) } });
  }

  writeText(path: string, text: string, opts: WriteOptions = {}): Promise<MutationResult> {
    return this.writeBytes(path, new TextEncoder().encode(text), {
      ...opts,
      contentType: opts.contentType ?? "text/plain; charset=utf-8",
    });
  }

  async uploadLarge(
    path: string,
    data: Uint8Array | ReadableStream<Uint8Array>,
    opts: UploadLargeOptions,
  ): Promise<MutationResult> {
    const branch = this.branch(opts);
    const prepared = await this.json<{
      uploadID: string;
      method: string;
      url: string;
      headers?: Record<string, string>;
    }>("POST", "/v1/files/uploads/prepare", {
      json: {
        path,
        sizeBytes: opts.sizeBytes,
        contentType: opts.contentType,
        mkdirs: opts.mkdirs,
        mode: opts.mode,
        branch,
      },
    });
    const upload = await this.fetchImpl(prepared.url, {
      method: prepared.method,
      headers: prepared.headers ?? {},
      body: data,
      ...(data instanceof Uint8Array ? {} : { duplex: "half" }),
    } as RequestInit);
    if (!upload.ok) throw await apiError(upload);
    await upload.body?.cancel();
    return this.json("POST", `/v1/files/uploads/${encodeURIComponent(prepared.uploadID)}/finalize`, {
      json: { branch },
    });
  }

  mkdir(path: string, opts: MkdirOptions = {}): Promise<MutationResult> {
    return this.json("POST", "/v1/files/mkdir", {
      json: { path, parents: opts.parents, mode: opts.mode, branch: this.branch(opts) },
    });
  }

  symlink(path: string, target: string, opts: SymlinkOptions = {}): Promise<MutationResult> {
    return this.json("POST", "/v1/files/symlink", {
      json: { path, target, parents: opts.parents, mode: opts.mode, branch: this.branch(opts) },
    });
  }

  rename(fromPath: string, toPath: string, opts: RenameOptions = {}): Promise<MutationResult> {
    return this.json("POST", "/v1/files/rename", {
      json: { fromPath, toPath, replace: opts.replace, branch: this.branch(opts) },
    });
  }

  delete(path: string, opts: DeleteOptions = {}): Promise<DeleteResult> {
    return this.json("DELETE", "/v1/files", {
      query: { path, recursive: opts.recursive, branch: this.branch(opts) },
    });
  }

  async chmod(path: string, mode: number, opts: BranchOption = {}): Promise<BatchOperationResult> {
    const result = await this.batch([{ op: "chmod", path, mode }], opts);
    return result.results[0]!;
  }

  batch(operations: BatchOperation[], opts: BranchOption = {}): Promise<BatchResult> {
    return this.json("POST", "/v1/files/batch", { json: { branch: this.branch(opts), operations } });
  }

  async listBranches(): Promise<BranchSummary[]> {
    const result = await this.json<{ branches: BranchSummary[] }>("GET", "/v1/branches");
    return result.branches;
  }

  createBranch(input: CreateBranchInput): Promise<BranchSummary> {
    return this.json("POST", "/v1/branches", { json: input });
  }

  landBranch(branchID: string, opts: LandBranchOptions = {}): Promise<LandBranchResult> {
    return this.json("POST", `/v1/branches/${encodeURIComponent(branchID)}/land`, { json: opts });
  }

  branchConflicts(branchID: string, opts: { targetBranch?: string } = {}): Promise<BranchConflictsResult> {
    return this.json("GET", `/v1/branches/${encodeURIComponent(branchID)}/conflicts`, { query: { targetBranch: opts.targetBranch } });
  }

  deleteBranch(branchID: string): Promise<{ deleted: true; id: string }> {
    return this.json("DELETE", `/v1/branches/${encodeURIComponent(branchID)}`);
  }

  listVersions(path: string, opts: ListVersionsOptions = {}): Promise<ListVersionsResult> {
    return this.json("GET", "/v1/files/versions", {
      query: { path, branch: this.branch(opts), limit: opts.limit },
    });
  }

  revertVersion(path: string, version: number, opts: BranchOption = {}): Promise<MutationResult> {
    return this.json("POST", "/v1/files/revert", { json: { path, version, branch: this.branch(opts) } });
  }

  async acquireLock(input: AcquireLockInput): Promise<FileLock> {
    const result = await this.json<{ lock: FileLock }>("POST", "/v1/files/locks/acquire", {
      json: { ...input, branch: this.branch(input) },
    });
    return result.lock;
  }

  async releaseLock(input: ReleaseLockInput): Promise<boolean> {
    const result = await this.json<{ released: boolean }>("POST", "/v1/files/locks/release", {
      json: { ...input, branch: this.branch(input) },
    });
    return result.released;
  }

  async listLocks(path: string, opts: BranchOption = {}): Promise<FileLock[]> {
    const result = await this.json<{ locks: FileLock[] }>("GET", "/v1/files/locks", {
      query: { path, branch: this.branch(opts) },
    });
    return result.locks;
  }

  getEncryptionKey(opts: { version?: number } = {}): Promise<EncryptionKeyInfo> {
    return this.json("GET", "/v1/files/encryption/key", { query: { version: opts.version } });
  }

  async *subscribeEvents(opts: SubscribeEventsOptions = {}): AsyncGenerator<FileEvent> {
    const response = await this.request("GET", "/v1/files/events", {
      query: { after: opts.after, branch: this.branch(opts) },
      headers: { accept: "text/event-stream" },
      signal: opts.signal,
    });
    if (!response.body) return;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += value;
        const pendingCR = buffer.endsWith("\r") ? "\r" : "";
        buffer = buffer.slice(0, buffer.length - pendingCR.length).replace(/\r\n?/g, "\n");
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const frame = parseSSEFrame(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          if (frame && (frame.event === "revision" || frame.event === "key_revoked")) {
            yield JSON.parse(frame.data) as FileEvent;
          }
          boundary = buffer.indexOf("\n\n");
        }
        buffer += pendingCR;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  private branch(opts: BranchOption): string | undefined {
    return opts.branch ?? this.defaultBranch;
  }

  private async request(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    const url = new URL(this.baseURL + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      ...this.scopeHeaders,
      ...options.headers,
    };
    let body: RequestInit["body"] = options.body;
    if (options.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.json);
    }
    const response = await this.fetchImpl(url, {
      method,
      headers,
      body,
      ...(options.redirect ? { redirect: options.redirect } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok && !(response.status >= 300 && response.status < 400 && options.redirect === "manual")) {
      throw await apiError(response);
    }
    return response;
  }

  private async json<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.request(method, path, options);
    return (await response.json()) as T;
  }
}
