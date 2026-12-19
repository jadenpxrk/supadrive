import type {
  BackendAccessKeySummary,
  BackendAISearchResponse,
  BackendBranchSummary,
  BackendCreatedAccessKey,
  BackendCreateFilespaceResponse,
  BackendCreateTeamResponse,
  BackendEncryptionKeyRotation,
  BackendEncryptionMode,
  BackendFileSpaceItems,
  BackendFileSpaceTrash,
  BackendFileVersionsResponse,
  BackendItemGrant,
  BackendItemLink,
  BackendLandBranchResult,
  BackendLoginResponse,
  BackendRevertFileResult,
  BackendTeamDirectory,
  BackendTeamInvite,
  BackendTeamState,
  BackendTeamStorageConfig,
} from "../shared/backend-types";

type JsonObject = Record<string, unknown>;
const defaultBaseURL = "http://127.0.0.1:8080";
const apiRequestTimeoutMs = 30_000;

export class AccountServiceRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(`Supadrive account request failed (${status}): ${message}`);
    this.name = "AccountServiceRequestError";
  }
}

export class AccountService {
  private readonly externalBaseURL = this.configuredBaseURL();

  async ensureStarted(): Promise<void> {
    const healthURL = `${this.baseURL()}/healthz`;

    try {
      const response = await fetch(healthURL, {
        signal: AbortSignal.timeout(apiRequestTimeoutMs),
      });
      if (response.ok) {
        return;
      }

      throw new Error(`health check returned ${response.status}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Supadrive API is unavailable at ${healthURL}: ${reason}`);
    }
  }

  async requestLoginCode(email: string): Promise<{ email: string; expiresAt: string }> {
    return this.post("/v1/login/code", { email });
  }

  async verifyLoginCode(email: string, code: string, deviceID: string): Promise<BackendLoginResponse> {
    return this.post("/v1/login/verify", { email, code, deviceID });
  }

  async signInWithGoogle(idToken: string, deviceID: string): Promise<BackendLoginResponse> {
    return this.post("/v1/login/google", { idToken, deviceID });
  }

  async restoreSession(token: string, deviceID: string): Promise<BackendLoginResponse> {
    return this.post("/v1/session/restore", { deviceID }, token);
  }

  async revokeSession(token: string): Promise<void> {
    await this.send("DELETE", "/v1/session", undefined, token);
  }

  async revokeAllSessions(token: string): Promise<void> {
    await this.send("DELETE", "/v1/sessions", undefined, token);
  }

  async createWorkspace(name: string, deviceID: string, token: string): Promise<BackendCreateTeamResponse> {
    return this.post("/v1/teams", {
      name,
      workspace: name,
      deviceID,
    }, token);
  }

  async teamState(teamID: string, token: string): Promise<BackendTeamState> {
    return this.get(`/v1/teams/${encodeURIComponent(teamID)}`, token);
  }

  async createFilespace(
    teamID: string,
    workspaceID: string,
    name: string,
    token: string,
    deviceID: string,
    options?: {
      caseSensitive?: boolean;
      encryptionMode?: BackendEncryptionMode;
      kmsKeyArn?: string;
    },
  ): Promise<BackendCreateFilespaceResponse> {
    return this.post(`/v1/teams/${encodeURIComponent(teamID)}/workspaces/${encodeURIComponent(workspaceID)}/file-spaces`, { name, deviceID, ...options }, token);
  }

  async deleteFilespace(
    teamID: string,
    workspaceID: string,
    fileSpaceID: string,
    token: string,
    confirmation: { confirmationPhrase: string; code: string },
  ): Promise<{ ok: true; purgeAt: string }> {
    return this.send(
      "DELETE",
      `/v1/teams/${encodeURIComponent(teamID)}/workspaces/${encodeURIComponent(workspaceID)}/file-spaces/${encodeURIComponent(fileSpaceID)}`,
      confirmation,
      token,
    );
  }

  async cancelFilespaceDeletion(teamID: string, workspaceID: string, fileSpaceID: string, token: string): Promise<void> {
    await this.post(
      `/v1/teams/${encodeURIComponent(teamID)}/workspaces/${encodeURIComponent(workspaceID)}/file-spaces/${encodeURIComponent(fileSpaceID)}/cancel-deletion`,
      {},
      token,
    );
  }

  async teamDirectory(teamID: string, token: string): Promise<BackendTeamDirectory> {
    return this.get(`/v1/teams/${encodeURIComponent(teamID)}/members`, token);
  }

  async createInvite(teamID: string, email: string, token: string, defaultAccess: "read" | "write" = "write"): Promise<BackendTeamInvite> {
    return this.post(`/v1/teams/${encodeURIComponent(teamID)}/invites`, { email, defaultAccess }, token);
  }

  async revokeInvite(teamID: string, inviteID: string, token: string): Promise<void> {
    await this.send("DELETE", `/v1/teams/${encodeURIComponent(teamID)}/invites/${encodeURIComponent(inviteID)}`, undefined, token);
  }

  async pendingInvites(token: string): Promise<{ invites: BackendTeamInvite[] }> {
    return this.get("/v1/invites", token);
  }

  async acceptInvite(inviteID: string, token: string): Promise<BackendCreateTeamResponse> {
    return this.post(`/v1/invites/${encodeURIComponent(inviteID)}/accept`, {}, token);
  }

  async removeMember(teamID: string, userID: string, token: string): Promise<void> {
    await this.send("DELETE", `/v1/teams/${encodeURIComponent(teamID)}/members/${encodeURIComponent(userID)}`, undefined, token);
  }

  async updateMemberRole(teamID: string, userID: string, role: "owner" | "member", token: string): Promise<void> {
    await this.send("PATCH", `/v1/teams/${encodeURIComponent(teamID)}/members/${encodeURIComponent(userID)}`, { role }, token);
  }

  async setFileSpaceGrant(teamID: string, fileSpaceID: string, userID: string, access: "none" | "read" | "write", token: string): Promise<void> {
    await this.send("PUT", `/v1/teams/${encodeURIComponent(teamID)}/file-spaces/${encodeURIComponent(fileSpaceID)}/grants`, { userID, access }, token);
  }

  async fileSpaceTrash(teamID: string, workspaceID: string, fileSpaceID: string, token: string): Promise<BackendFileSpaceTrash> {
    return this.get(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/trash`, token);
  }

  async restoreFileSpaceItem(
    teamID: string,
    workspaceID: string,
    fileSpaceID: string,
    itemID: string,
    body: { deviceID: string; idempotencyKey: string; baseRevision: number; baseVersion: number },
    token: string,
  ): Promise<void> {
    await this.post(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/items/${encodeURIComponent(itemID)}/restore`, body, token);
  }

  async emptyFileSpaceTrash(teamID: string, workspaceID: string, fileSpaceID: string, token: string): Promise<{ removed: number }> {
    return this.post(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/trash/empty`, {}, token);
  }

  async fileSpaceItems(teamID: string, workspaceID: string, fileSpaceID: string, token: string): Promise<BackendFileSpaceItems> {
    return this.get(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/items`, token);
  }

  async fileSpaceItemGrants(teamID: string, workspaceID: string, fileSpaceID: string, itemID: string, token: string): Promise<{ grants: BackendItemGrant[] }> {
    return this.get(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/items/${encodeURIComponent(itemID)}/grants`, token);
  }

  async setFileSpaceItemGrant(
    teamID: string,
    workspaceID: string,
    fileSpaceID: string,
    itemID: string,
    userID: string,
    access: "none" | "read" | "write",
    token: string,
  ): Promise<void> {
    await this.send(
      "PUT",
      `${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/items/${encodeURIComponent(itemID)}/grants`,
      { userID, access },
      token,
    );
  }

  async createFileSpaceItemLink(teamID: string, workspaceID: string, fileSpaceID: string, itemID: string, token: string): Promise<BackendItemLink> {
    return this.post(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/items/${encodeURIComponent(itemID)}/links`, {}, token);
  }

  async listAccessKeys(teamID: string, workspaceID: string, fileSpaceID: string, token: string): Promise<{ keys: BackendAccessKeySummary[] }> {
    return this.get(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/keys`, token);
  }

  async createAccessKey(
    teamID: string,
    workspaceID: string,
    fileSpaceID: string,
    body: { name: string; access: "read" | "write"; branchID?: string; expiresInSeconds?: number },
    token: string,
  ): Promise<BackendCreatedAccessKey> {
    return this.post(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/keys`, body, token);
  }

  async revokeAccessKey(teamID: string, workspaceID: string, fileSpaceID: string, keyID: string, token: string): Promise<void> {
    await this.send("DELETE", `${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/keys/${encodeURIComponent(keyID)}`, undefined, token);
  }

  async listBranches(teamID: string, workspaceID: string, fileSpaceID: string, token: string): Promise<{ branches: BackendBranchSummary[] }> {
    return this.get(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/branches`, token);
  }

  async createBranch(
    teamID: string,
    workspaceID: string,
    fileSpaceID: string,
    body: { name: string; fromBranch?: string },
    token: string,
  ): Promise<BackendBranchSummary> {
    return this.post(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/branches`, body, token);
  }

  async landBranch(
    teamID: string,
    workspaceID: string,
    fileSpaceID: string,
    branchID: string,
    body: { targetBranch?: string; strategy?: "fail" | "source_wins" },
    token: string,
  ): Promise<BackendLandBranchResult> {
    return this.post(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/branches/${encodeURIComponent(branchID)}/land`, body, token);
  }

  async deleteBranch(teamID: string, workspaceID: string, fileSpaceID: string, branchID: string, token: string): Promise<void> {
    await this.send("DELETE", `${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/branches/${encodeURIComponent(branchID)}`, undefined, token);
  }

  async listFileVersions(
    teamID: string,
    workspaceID: string,
    fileSpaceID: string,
    itemID: string,
    token: string,
    query?: { branch?: string; limit?: number },
  ): Promise<BackendFileVersionsResponse> {
    const params = new URLSearchParams();
    if (query?.branch) {
      params.set("branch", query.branch);
    }
    if (query?.limit !== undefined) {
      params.set("limit", String(query.limit));
    }
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return this.get(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/items/${encodeURIComponent(itemID)}/versions${suffix}`, token);
  }

  async revertFileVersion(
    teamID: string,
    workspaceID: string,
    fileSpaceID: string,
    itemID: string,
    body: { version: number; branch?: string },
    token: string,
  ): Promise<BackendRevertFileResult> {
    return this.post(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/items/${encodeURIComponent(itemID)}/revert`, body, token);
  }

  async rotateFileSpaceEncryptionKey(
    teamID: string,
    workspaceID: string,
    fileSpaceID: string,
    token: string,
  ): Promise<BackendEncryptionKeyRotation> {
    return this.post(`${this.fileSpacePath(teamID, workspaceID, fileSpaceID)}/encryption/rotate`, {}, token);
  }

  async getTeamStorage(teamID: string, token: string): Promise<BackendTeamStorageConfig> {
    return this.get(`/v1/teams/${encodeURIComponent(teamID)}/storage`, token);
  }

  async updateTeamStorage(
    teamID: string,
    body: {
      bucket: string;
      region: string;
      endpointURL?: string;
      prefix?: string;
      accessKeyID?: string;
      secretAccessKey?: string;
      iamRoleArn?: string;
      kmsKeyArn?: string;
    },
    token: string,
  ): Promise<BackendTeamStorageConfig> {
    return this.send("PUT", `/v1/teams/${encodeURIComponent(teamID)}/storage`, body, token);
  }

  async resetTeamStorage(teamID: string, token: string): Promise<BackendTeamStorageConfig> {
    return this.send("DELETE", `/v1/teams/${encodeURIComponent(teamID)}/storage`, undefined, token);
  }

  async searchFileSpace(
    scope: { teamID: string; workspaceID: string; fileSpaceID: string; sessionToken: string },
    query: string,
  ): Promise<BackendAISearchResponse> {
    return this.post(this.fileSpacePath(scope.teamID, scope.workspaceID, scope.fileSpaceID) + "/ai-search", { query }, scope.sessionToken);
  }

  async watchSpaceChanges(
    scope: { teamID: string; workspaceID: string; fileSpaceID: string; sessionToken: string },
    signal: AbortSignal,
    onRevision: () => void,
  ): Promise<void> {
    const response = await fetch(`${this.baseURL()}${this.fileSpacePath(scope.teamID, scope.workspaceID, scope.fileSpaceID)}/events?after=0`, {
      headers: { Authorization: `Bearer ${scope.sessionToken}` }, signal,
    });
    if (!response.ok) throw new AccountServiceRequestError("event stream unavailable", response.status);
    if (!response.body) throw new Error("event stream has no body");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let boundary: number;
        while ((boundary = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, boundary).trimEnd();
          pending = pending.slice(boundary + 1);
          if (line.startsWith("data:")) {
            const event = JSON.parse(line.slice(5).trim()) as { fileSpaceID?: string; revision?: number };
            if (event.fileSpaceID === scope.fileSpaceID && Number.isSafeInteger(event.revision)) onRevision();
          }
        }
        if (pending.length > 64 * 1024) throw new Error("event stream frame too large");
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  async sharedThumbnail(
    scope: { teamID: string; workspaceID: string; fileSpaceID: string; sessionToken: string },
    path: string,
  ): Promise<{ objectKey: string; uploading: boolean; jpeg: string | null }> {
    return this.get(`${this.fileSpacePath(scope.teamID, scope.workspaceID, scope.fileSpaceID)}/thumbnail?path=${encodeURIComponent(path)}`, scope.sessionToken);
  }

  async publishThumbnail(
    scope: { teamID: string; workspaceID: string; fileSpaceID: string; sessionToken: string },
    path: string,
    objectKey: string,
    jpeg: string,
  ): Promise<void> {
    await this.send("PUT", `${this.fileSpacePath(scope.teamID, scope.workspaceID, scope.fileSpaceID)}/thumbnail?path=${encodeURIComponent(path)}`, { objectKey, jpeg }, scope.sessionToken);
  }

  private fileSpacePath(teamID: string, workspaceID: string, fileSpaceID: string): string {
    return `/v1/teams/${encodeURIComponent(teamID)}/workspaces/${encodeURIComponent(workspaceID)}/file-spaces/${encodeURIComponent(fileSpaceID)}`;
  }

  apiBaseURL(): string {
    return this.baseURL();
  }

  supportsHostedAuth(): boolean {
    return true;
  }

  private async get<T>(path: string, token?: string): Promise<T> {
    return this.send("GET", path, undefined, token);
  }

  private async post<T>(path: string, body: JsonObject, token?: string): Promise<T> {
    return this.send("POST", path, body, token);
  }

  private async send<T>(method: string, path: string, body?: JsonObject, token?: string): Promise<T> {
    const response = await fetch(`${this.baseURL()}${path}`, {
      method,
      signal: AbortSignal.timeout(apiRequestTimeoutMs),
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return this.decode<T>(response);
  }

  private async decode<T>(response: Response): Promise<T> {
    const text = await response.text();
    if (!response.ok) {
      throw new AccountServiceRequestError(text || "Supadrive account request failed.", response.status);
    }
    return JSON.parse(text) as T;
  }

  private baseURL(): string {
    return this.externalBaseURL;
  }

  private configuredBaseURL(): string {
    const baseURL = (process.env.SUPADRIVE_API_BASE_URL ?? defaultBaseURL).replace(/\/+$/, "");
    const url = new URL(baseURL);
    // Bearer tokens must not travel over plain HTTP except to a local dev API.
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
      throw new Error("Supadrive API must use HTTPS.");
    }
    return baseURL;
  }
}
