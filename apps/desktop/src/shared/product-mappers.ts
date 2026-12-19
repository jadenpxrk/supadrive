import type {
  BackendAppConfig,
  BackendCreateFilespaceResponse,
  BackendCreateTeamResponse,
  BackendFilespace,
  BackendLoginResponse,
  BackendTeamDirectory,
  BackendTeamInvite,
  BackendTeamState,
  BackendWorkspace,
} from "./backend-types";
import type {
  BranchConflict,
  SupadriveFolderStatus,
  ProductFilespace,
  ProductSession,
  ProductWorkspace,
  SpaceFile,
  SpaceFiles,
  UploadStatus,
  WorkspaceDirectory,
  WorkspaceInvite,
} from "./product-types";
import { emptyWorkspaceDirectory } from "./workspace-directory";

export const DEFAULT_SUPADRIVE_FOLDER_PATH = "/Volumes/Supadrive";

export const productFolderPath = (_filespaceName?: string | null, _workspaceName?: string | null): string => {
  return DEFAULT_SUPADRIVE_FOLDER_PATH;
};

export const FORBIDDEN_PRODUCT_WORDS = [
  "runtime",
  "helper",
  "probe",
  "proof",
  "manifest",
  "control key",
  "priority key",
  "bucket",
  "region",
  "aws",
  "s3",
  "profile",
  "credentials",
  "setup code",
  "setup file",
  "validation",
  "debug",
  "diagnostics",
  "start supadrive",
  "stop supadrive",
  "restart supadrive",
] as const;

export function mapSessionFromLogin(response: BackendLoginResponse | BackendCreateTeamResponse | null): ProductSession {
  if (!response) {
    return { account: null, signedIn: false };
  }
  const email =
    "user" in response ? response.user.email : response.appConfig.accountEmail;
  return {
    account: { email },
    signedIn: Boolean(response.sessionToken),
  };
}

export function mapWorkspace(workspace: BackendWorkspace): ProductWorkspace {
  return {
    id: workspace.id,
    name: workspace.name,
  };
}

export function mapFilespace(filespace: BackendFilespace): ProductFilespace {
  return {
    id: filespace.id,
    workspaceId: filespace.workspaceID,
    name: filespace.name,
    ...(filespace.caseSensitive === undefined ? {} : { caseSensitive: filespace.caseSensitive }),
    ...(filespace.encryptionMode === undefined ? {} : { encryptionMode: filespace.encryptionMode }),
    ...(filespace.kmsKeyArn === undefined ? {} : { kmsKeyArn: filespace.kmsKeyArn }),
    ...(filespace.dekVersion === undefined ? {} : { dekVersion: filespace.dekVersion }),
    ...(filespace.purgeAt ? { purgeAt: filespace.purgeAt } : {}),
  };
}

export function mapTeamState(state: BackendTeamState | null): {
  workspaces: ProductWorkspace[];
  filespaces: ProductFilespace[];
} {
  return {
    workspaces: (state?.workspaces ?? []).map(mapWorkspace),
    filespaces: (state?.fileSpaces ?? []).map(mapFilespace),
  };
}

export function mapFilespacesForCurrentConfig(
  state: BackendTeamState | null,
  currentFilespaceID: string | null,
  appConfig: BackendAppConfig | null,
): { filespaces: ProductFilespace[]; currentFilespaceID: string | null } {
  const filespaces = mapTeamState(state).filespaces;
  const configFilespaceID = appConfig?.fileSpaceID ?? null;
  if (!appConfig || !configFilespaceID) {
    return { filespaces, currentFilespaceID: null };
  }

  const selectedIndex = filespaces.findIndex((filespace) =>
    filespace.id === configFilespaceID ||
    filespace.id === currentFilespaceID
  );
  if (selectedIndex === -1) {
    return { filespaces, currentFilespaceID: null };
  }

  const selected = { ...filespaces[selectedIndex], id: configFilespaceID };
  return {
    filespaces: [selected, ...filespaces.filter((_, index) => index !== selectedIndex)],
    currentFilespaceID: configFilespaceID,
  };
}

function hasFolderConfig(config: BackendAppConfig): boolean {
  return Boolean(config.bucket && config.region && config.controlKey && config.priorityKey);
}

export function appConfigForFilespace(
  state: BackendTeamState | null,
  filespaceID: string,
  currentConfig: BackendAppConfig | null,
): BackendAppConfig | null {
  const filespace = (state?.fileSpaces ?? []).find((candidate) =>
    candidate.id === filespaceID ||
    candidate.appConfig?.fileSpaceID === filespaceID
  );
  if (filespace?.appConfig) {
    return filespace.appConfig;
  }
  return filespace && currentConfig?.fileSpaceID === filespaceID ? currentConfig : null;
}

export function mapCreatedWorkspace(response: BackendCreateTeamResponse): ProductWorkspace {
  return mapWorkspace(response.workspace);
}

export function mapCreatedFilespace(response: BackendCreateFilespaceResponse): ProductFilespace {
  const ids = appConfigIDs(response.appConfig);
  return { ...mapFilespace(response.fileSpace), id: ids.filespaceID ?? response.fileSpace.id };
}

export function mapFolderStatus(input: {
  path?: string;
  mounted: boolean;
  permissionNeeded?: boolean;
  connecting?: boolean;
  error?: string;
}): SupadriveFolderStatus {
  const path = input.path ?? DEFAULT_SUPADRIVE_FOLDER_PATH;
  if (input.error) {
    return { path, state: "error", message: input.error };
  }
  // Permission gate wins over a leftover/zombie mount entry.
  if (input.permissionNeeded) {
    return { path, state: "needsPermission", message: "Enable Supadrive Folder in macOS to continue." };
  }
  if (input.mounted) {
    return { path, state: "ready", message: "Supadrive Folder is ready." };
  }
  if (input.connecting) {
    return { path, state: "connecting", message: "Supadrive Folder is connecting." };
  }
  return { path, state: "notPrepared", message: "Prepare Supadrive Folder to continue." };
}

export function mapUploadStatus(input: { pendingCount: number; uploadedBytes: number; totalBytes: number }): UploadStatus {
  if (input.pendingCount <= 0) {
    return { pendingCount: 0, files: [] };
  }
  const progress = input.totalBytes > 0 ? Math.min(99, Math.round((input.uploadedBytes / input.totalBytes) * 100)) : 1;
  return {
    pendingCount: input.pendingCount,
    files: [
      {
        id: "local-upload",
        name: input.pendingCount === 1 ? "1 file" : `${input.pendingCount} files`,
        status: progress >= 99 ? "uploading" : "pending",
        progress,
      },
    ],
  };
}

export function mapSpaceFiles(input: {
  files?: Array<{ path?: string; logicalSizeBytes?: number; type?: string }>;
}): SpaceFiles {
  const files: SpaceFile[] = [];
  for (const file of input.files ?? []) {
    const path = normalizeSpaceFilePath(file.path ?? "");
    if (!path) {
      continue;
    }
    const name = path.split("/").filter(Boolean).at(-1) ?? path;
    const mapped: SpaceFile = {
      id: path,
      name,
      path,
      sizeBytes: Math.max(0, Number(file.logicalSizeBytes ?? 0) || 0),
    };
    const contentType = file.type?.trim();
    if (contentType) {
      mapped.contentType = contentType;
    }
    files.push(mapped);
  }
  return { files };
}

function normalizeSpaceFilePath(path: string): string {
  const parts = path.trim().split("/").filter(Boolean);
  if (parts.length === 0) {
    return "";
  }
  return `/${parts.join("/")}`;
}

export function appConfigIDs(config: BackendAppConfig): { teamID: string; workspaceID: string; filespaceID: string | null } {
  return {
    teamID: config.tenantID,
    workspaceID: config.workspaceID,
    filespaceID: config.fileSpaceID ?? null,
  };
}

export function mapWorkspaceDirectory(directory: BackendTeamDirectory | null): WorkspaceDirectory {
  if (!directory) {
    return emptyWorkspaceDirectory;
  }
  return {
    teamID: directory.team.id,
    teamName: directory.team.name,
    currentUserID: directory.currentUserID,
    currentUserRole: directory.currentUserRole,
    usage: directory.usage,
    members: directory.members,
    invites: directory.invites,
  };
}

export function mapWorkspaceInvite(invite: BackendTeamInvite): WorkspaceInvite {
  return {
    id: invite.id,
    teamID: invite.teamID,
    teamName: invite.teamName,
    email: invite.email,
    role: invite.role,
    defaultAccess: invite.defaultAccess,
    expiresAt: invite.expiresAt,
    createdAt: invite.createdAt,
    status: invite.status,
  };
}

export function parseBranchConflicts(error: unknown): BranchConflict[] {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const jsonStart = message.indexOf("{");
  if (jsonStart < 0) {
    return [];
  }
  try {
    const parsed = JSON.parse(message.slice(jsonStart)) as { conflicts?: unknown };
    if (!Array.isArray(parsed.conflicts)) {
      return [];
    }
    return parsed.conflicts.filter((item): item is BranchConflict =>
      typeof item === "object"
      && item !== null
      && typeof (item as BranchConflict).path === "string"
      && typeof (item as BranchConflict).itemID === "string"
      && typeof (item as BranchConflict).reason === "string",
    );
  } catch {
    return [];
  }
}
