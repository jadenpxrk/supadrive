import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { requestSpaceThumbnail } from "./components/thumbnail-cache";
import { retryRequest } from "../../shared/request-errors";

import type {
  SupadriveFolderStatus,
  CancelFilespaceDeletionInput,
  CreateAccessKeyInput,
  CreateBranchInput,
  CreateFilespaceInput,
  DeleteFilespaceInput,
  DeleteSpaceItemInput,
  CreateWorkspaceInput,
  InviteMemberInput,
  LandBranchInput,
  ListFileVersionsInput,
  PrepareSupadriveFolderInput,
  ProductFilespace,
  ProductFilespaceList,
  RevertFileVersionInput,
  SetSpaceItemGrantInput,
  SpaceDirectory,
  SpaceTrash,
  UpdateTeamStorageInput,
  WorkspaceAccess,
  WorkspaceRole,
} from "../../shared/product-types";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: retryRequest,
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: 0,
    },
  },
});

export const queryKeys = {
  featureFlags: ["featureFlags"] as const,
  session: ["session"] as const,
  workspaces: ["workspaces"] as const,
  filespaces: ["filespaces"] as const,
  workspaceDirectory: ["workspaceDirectory"] as const,
  pendingInvites: ["pendingInvites"] as const,
  folder: ["folder"] as const,
  uploads: ["uploads"] as const,
  spaceFiles: ["spaceFiles"] as const,
  spaceTrash: ["spaceTrash"] as const,
  spaceDirectory: (filespaceID: string, path: string) => ["spaceDirectory", filespaceID, path] as const,
  spaceItemGrants: (path: string) => ["spaceItemGrants", path] as const,
  accessKeys: (filespaceID: string) => ["accessKeys", filespaceID] as const,
  branches: (filespaceID: string) => ["branches", filespaceID] as const,
  fileVersions: (filespaceID: string, itemID: string, branch?: string) =>
    ["fileVersions", filespaceID, itemID, branch ?? "main"] as const,
  teamStorage: ["teamStorage"] as const,
};

type FilespaceQueryData = ProductFilespaceList;

// The merged listing includes the cloud listing, which keeps a deleted item
// until the helper syncs the delete. Hide it meanwhile so it does not flash back.
const pendingDeleteTtlMs = 30_000;
const pendingDeletes = new Map<string, number>();

export function markPendingDelete(filespaceID: string, path: string, now = Date.now()): void {
  pendingDeletes.set(`${filespaceID}:${path}`, now + pendingDeleteTtlMs);
}

export function hidePendingDeletes(filespaceID: string, directory: SpaceDirectory, now = Date.now()): SpaceDirectory {
  const hidden: string[] = [];
  for (const [key, expiresAt] of pendingDeletes) {
    if (expiresAt <= now) pendingDeletes.delete(key);
    else if (key.startsWith(`${filespaceID}:`)) hidden.push(key.slice(filespaceID.length + 1));
  }
  if (hidden.length === 0) return directory;
  return {
    ...directory,
    entries: directory.entries.filter((entry) => !hidden.some((path) => entry.path === path || entry.path.startsWith(`${path}/`))),
  };
}

export function useFeatureFlagsQuery() {
  return useQuery({ queryKey: queryKeys.featureFlags, queryFn: () => window.supadrive.getFeatureFlags() });
}

export function useSessionQuery() {
  return useQuery({ queryKey: queryKeys.session, queryFn: () => window.supadrive.getSession() });
}

export function useWorkspaceQuery() {
  return useQuery({ queryKey: queryKeys.workspaces, queryFn: () => window.supadrive.listWorkspaces() });
}

export function useFilespaceQuery() {
  return useQuery({ queryKey: queryKeys.filespaces, queryFn: () => window.supadrive.listFilespaces() });
}

export function useWorkspaceDirectoryQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.workspaceDirectory,
    queryFn: () => window.supadrive.getWorkspaceDirectory(),
    enabled,
  });
}

export function usePendingInvitesQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.pendingInvites,
    queryFn: () => window.supadrive.listPendingInvites(),
    enabled,
  });
}

export function useFolderQuery() {
  return useQuery({
    queryKey: queryKeys.folder,
    queryFn: () => window.supadrive.getSupadriveFolderStatus(),
    refetchInterval: 3_000,
  });
}

export function useUploadQuery() {
  return useQuery({
    queryKey: queryKeys.uploads,
    queryFn: () => window.supadrive.getUploadStatus(),
    refetchInterval: 2_000,
  });
}

export function useSpaceFilesQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.spaceFiles,
    queryFn: () => window.supadrive.listSpaceFiles(),
    refetchInterval: 3_000,
    enabled,
  });
}

export function useSpaceAISearchMutation() {
  return useMutation({ mutationFn: (query: string) => window.supadrive.searchSpace(query) });
}

export function useSpaceDirectoryQuery(path: string, enabled = true, filespaceID = "") {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    return window.supadrive.onSpaceChange(() => {
      void client.invalidateQueries({ queryKey: queryKeys.spaceDirectory(filespaceID, path) });
    });
  }, [client, enabled, filespaceID, path]);
  return useQuery({
    queryKey: queryKeys.spaceDirectory(filespaceID, path),
    queryFn: async () => {
      const directory = hidePendingDeletes(filespaceID, await window.supadrive.listSpaceDirectory({ path }));
      const previous = client.getQueryData<SpaceDirectory>(queryKeys.spaceDirectory(filespaceID, path));
      const known = new Map(previous?.entries.map((entry) => [entry.path, entry.contentVersion]));
      const previews = directory.entries.filter((entry) => entry.kind === "file"
        && (!known.has(entry.path) || known.get(entry.path) !== entry.contentVersion)
        && /\.(mov|mp4|m4v|avi|mkv|webm|jpe?g|png|heic|heif|gif|webp|tiff?|pdf)$/i.test(entry.path)).slice(0, 64);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(4, previews.length) }, async () => {
        while (next < previews.length) await requestSpaceThumbnail(filespaceID, previews[next++]!, true);
      }));
      return directory;
    },
    refetchInterval: 2_000,
    enabled,
  });
}

export function useRequestLoginCodeMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (email: string) => window.supadrive.requestLoginCode(email),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.session }),
  });
}

export function useVerifyLoginCodeMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ email, code }: { email: string; code: string }) => window.supadrive.verifyLoginCode(email, code),
    onSuccess: () => void invalidateProductQueries(client),
  });
}

export function useGoogleSignInMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => window.supadrive.signInWithGoogle(),
    onSuccess: () => void invalidateProductQueries(client),
  });
}

export function useSignOutMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => window.supadrive.signOut(),
    // Drop every cached file list and account record, not just mark it stale.
    onSuccess: () => void client.resetQueries(),
  });
}

export function useCreateWorkspaceMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateWorkspaceInput) => window.supadrive.createWorkspace(input),
    onSuccess: () => void invalidateProductQueries(client),
  });
}

export function useInviteMemberMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: InviteMemberInput) => window.supadrive.inviteMember(input),
    onSuccess: () => void invalidateWorkspaceQueries(client),
  });
}

export function useRevokeInviteMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (inviteID: string) => window.supadrive.revokeInvite(inviteID),
    onSuccess: () => void invalidateWorkspaceQueries(client),
  });
}

export function useAcceptInviteMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (inviteID: string) => window.supadrive.acceptInvite(inviteID),
    onSuccess: () => void invalidateProductQueries(client),
  });
}

export function useRemoveMemberMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (userID: string) => window.supadrive.removeMember(userID),
    onSuccess: () => void invalidateProductQueries(client),
  });
}

export function useUpdateMemberRoleMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ userID, role }: { userID: string; role: WorkspaceRole }) =>
      window.supadrive.updateMemberRole(userID, role),
    onSuccess: () => void invalidateWorkspaceQueries(client),
  });
}

export function useSetMemberAccessMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { fileSpaceID: string; userID: string; access: WorkspaceAccess }) =>
      window.supadrive.setMemberAccess(input),
    onSuccess: () => void invalidateProductQueries(client),
  });
}

export function useCreateFilespaceMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateFilespaceInput) => window.supadrive.createFilespace(input),
    onSuccess: (created) => {
      client.setQueryData<FilespaceQueryData>(queryKeys.filespaces, (previous) => ({
        filespaces: [created, ...(previous?.filespaces.filter((filespace) => filespace.id !== created.id) ?? [])],
        currentFilespaceID: created.id,
        connectedFilespaceIDs: previous?.connectedFilespaceIDs ?? [],
      }));
      void invalidateProductQueries(client);
    },
  });
}

export function useDeleteFilespaceMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: DeleteFilespaceInput) => window.supadrive.deleteFilespace(input),
    onSuccess: (next) => {
      client.setQueryData<FilespaceQueryData>(queryKeys.filespaces, next);
    },
    onSettled: () => void invalidateProductQueries(client),
  });
}

export function useCancelFilespaceDeletionMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CancelFilespaceDeletionInput) => window.supadrive.cancelFilespaceDeletion(input),
    onSuccess: (next) => {
      client.setQueryData<FilespaceQueryData>(queryKeys.filespaces, next);
      void invalidateProductQueries(client);
    },
  });
}

export function useSelectFilespaceMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { filespaceID: string }) => window.supadrive.selectFilespace(input),
    onSuccess: () => {
      for (const queryKey of [queryKeys.folder, queryKeys.uploads, queryKeys.spaceFiles, queryKeys.spaceTrash, ["spaceItemGrants"]]) {
        void client.resetQueries({ queryKey });
      }
      void invalidateProductQueries(client);
    },
  });
}

export function usePrepareFolderMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: PrepareSupadriveFolderInput) => window.supadrive.prepareSupadriveFolder(input),
    onSuccess: (status: SupadriveFolderStatus) => {
      client.setQueryData(queryKeys.folder, status);
      void invalidateProductQueries(client);
    },
  });
}

export function useDisconnectFolderMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: PrepareSupadriveFolderInput) => window.supadrive.disconnectSupadriveFolder(input),
    onSuccess: (status: SupadriveFolderStatus) => {
      client.setQueryData(queryKeys.folder, status);
      void invalidateProductQueries(client);
    },
  });
}

export function useImportFilesMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ files, destinationPath = "/" }: { files: File[]; destinationPath?: string }) =>
      window.supadrive.importFiles(files, destinationPath),
    onSuccess: () => void invalidateProductQueries(client),
  });
}

export function useDeleteSpaceItemMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: DeleteSpaceItemInput) => window.supadrive.deleteSpaceItem(input),
    onMutate: async (input) => {
      const parent = parentSpacePath(input.path);
      const key = queryKeys.spaceDirectory(input.filespaceID, parent);
      await client.cancelQueries({ queryKey: key });
      const previous = client.getQueryData<SpaceDirectory>(key);
      if (previous) {
        client.setQueryData<SpaceDirectory>(key, {
          ...previous,
          entries: previous.entries.filter((entry) => entry.path !== input.path),
        });
      }
      return { key, previous };
    },
    onError: (_error, _input, context) => {
      if (context?.previous) {
        client.setQueryData(context.key, context.previous);
      }
    },
    onSuccess: (directory, input) => {
      markPendingDelete(input.filespaceID, input.path);
      client.setQueryData(queryKeys.spaceDirectory(input.filespaceID, directory.path), directory);
      void invalidateProductQueries(client);
    },
  });
}

function parentSpacePath(path: string): string {
  const segments = path.split("/").filter(Boolean);
  if (segments.length <= 1) {
    return "/";
  }
  return `/${segments.slice(0, -1).join("/")}`;
}

export function useSpaceTrashQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.spaceTrash,
    queryFn: () => window.supadrive.listSpaceTrash(),
    enabled,
  });
}

export function useRestoreSpaceTrashItemMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (itemID: string) => window.supadrive.restoreSpaceTrashItem(itemID),
    onSuccess: (trash: SpaceTrash) => {
      client.setQueryData(queryKeys.spaceTrash, trash);
      void invalidateProductQueries(client);
    },
  });
}

export function useEmptySpaceTrashMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => window.supadrive.emptySpaceTrash(),
    onSuccess: (trash: SpaceTrash) => {
      client.setQueryData(queryKeys.spaceTrash, trash);
    },
  });
}

export function useSpaceItemGrantsQuery(path: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.spaceItemGrants(path),
    queryFn: () => window.supadrive.getSpaceItemGrants(path),
    enabled: enabled && Boolean(path),
  });
}

export function useSetSpaceItemGrantMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: SetSpaceItemGrantInput) => window.supadrive.setSpaceItemGrant(input),
    onSuccess: (_result, input) =>
      void client.invalidateQueries({ queryKey: queryKeys.spaceItemGrants(input.path) }),
  });
}

export function useCopySpaceItemLinkMutation() {
  return useMutation({
    mutationFn: (path: string) => window.supadrive.copySpaceItemLink(path),
  });
}

export function useAccessKeysQuery(filespaceID: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.accessKeys(filespaceID),
    queryFn: () => window.supadrive.listAccessKeys(filespaceID),
    enabled: enabled && Boolean(filespaceID),
  });
}

export function useCreateAccessKeyMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateAccessKeyInput) => window.supadrive.createAccessKey(input),
    onSuccess: (_created, input) =>
      void client.invalidateQueries({ queryKey: queryKeys.accessKeys(input.filespaceID) }),
  });
}

export function useRevokeAccessKeyMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ filespaceID, keyID }: { filespaceID: string; keyID: string }) =>
      window.supadrive.revokeAccessKey(filespaceID, keyID),
    onSuccess: (_result, input) =>
      void client.invalidateQueries({ queryKey: queryKeys.accessKeys(input.filespaceID) }),
  });
}

export function useBranchesQuery(filespaceID: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.branches(filespaceID),
    queryFn: () => window.supadrive.listBranches(filespaceID),
    enabled: enabled && Boolean(filespaceID),
  });
}

export function useCreateBranchMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateBranchInput) => window.supadrive.createBranch(input),
    onSuccess: (_created, input) =>
      void client.invalidateQueries({ queryKey: queryKeys.branches(input.filespaceID) }),
  });
}

export function useLandBranchMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: LandBranchInput) => window.supadrive.landBranch(input),
    onSuccess: (_result, input) => {
      void client.invalidateQueries({ queryKey: queryKeys.branches(input.filespaceID) });
      void client.invalidateQueries({ queryKey: ["spaceDirectory"] });
    },
  });
}

export function useDeleteBranchMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ filespaceID, branchID }: { filespaceID: string; branchID: string }) =>
      window.supadrive.deleteBranch(filespaceID, branchID),
    onSuccess: (_result, input) =>
      void client.invalidateQueries({ queryKey: queryKeys.branches(input.filespaceID) }),
  });
}

export function useFileVersionsQuery(input: ListFileVersionsInput, enabled = true) {
  return useQuery({
    queryKey: queryKeys.fileVersions(input.filespaceID, input.itemID, input.branch),
    queryFn: () => window.supadrive.listFileVersions(input),
    enabled: enabled && Boolean(input.filespaceID) && Boolean(input.itemID),
  });
}

export function useRevertFileVersionMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: RevertFileVersionInput) => window.supadrive.revertFileVersion(input),
    onSuccess: (_result, input) => {
      void client.invalidateQueries({ queryKey: queryKeys.fileVersions(input.filespaceID, input.itemID, input.branch) });
      void client.invalidateQueries({ queryKey: ["spaceDirectory"] });
    },
  });
}

export function useRotateFileSpaceEncryptionKeyMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (filespaceID: string) => window.supadrive.rotateFileSpaceEncryptionKey(filespaceID),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.filespaces }),
  });
}

export function useTeamStorageQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.teamStorage,
    queryFn: () => window.supadrive.getTeamStorage(),
    enabled,
  });
}

export function useUpdateTeamStorageMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateTeamStorageInput) => window.supadrive.updateTeamStorage(input),
    onSuccess: (config) => {
      client.setQueryData(queryKeys.teamStorage, config);
    },
  });
}

export function useResetTeamStorageMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => window.supadrive.resetTeamStorage(),
    onSuccess: (config) => {
      client.setQueryData(queryKeys.teamStorage, config);
    },
  });
}

function invalidateWorkspaceQueries(client: QueryClient): Promise<unknown> {
  return Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.workspaceDirectory }),
    client.invalidateQueries({ queryKey: queryKeys.pendingInvites }),
  ]);
}

function invalidateProductQueries(client: QueryClient): Promise<unknown> {
  return Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.session }),
    client.invalidateQueries({ queryKey: queryKeys.workspaces }),
    client.invalidateQueries({ queryKey: queryKeys.filespaces }),
    client.invalidateQueries({ queryKey: queryKeys.workspaceDirectory }),
    client.invalidateQueries({ queryKey: queryKeys.pendingInvites }),
    client.invalidateQueries({ queryKey: queryKeys.folder }),
    client.invalidateQueries({ queryKey: queryKeys.uploads }),
    client.invalidateQueries({ queryKey: queryKeys.spaceFiles }),
    client.invalidateQueries({ queryKey: queryKeys.spaceTrash }),
    client.invalidateQueries({ queryKey: ["spaceDirectory"] }),
  ]);
}
