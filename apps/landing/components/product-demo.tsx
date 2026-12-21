"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import appIcon from "../../desktop/resources/icon.png";
import type { SupadrivePreloadAPI } from "../../desktop/src/preload";
import type { ProductResources } from "../../desktop/src/renderer/src/app-types";
import { AppHeader } from "../../desktop/src/renderer/src/components/app-header";
import { AppSidebar } from "../../desktop/src/renderer/src/components/app-sidebar";
import { AppStatusBar } from "../../desktop/src/renderer/src/components/app-status-bar";
import { FilespaceDashboard } from "../../desktop/src/renderer/src/components/filespace-dashboard";
import { AppShell } from "../../desktop/src/renderer/src/components/layout/app-shell";
import { queryKeys } from "../../desktop/src/renderer/src/queries";
import type {
  BranchSummary,
  SpaceDirectory,
  WorkspaceDirectory,
} from "../../desktop/src/shared/product-types";
import brandMark from "./logos/supadrive-mark.png";

const filespaces = [
  { id: "engineering", workspaceId: "acme", name: "Engineering" },
  { id: "media", workspaceId: "acme", name: "Media" },
  { id: "design-studio", workspaceId: "acme", name: "Design Studio" },
];

const directories: Record<string, Record<string, SpaceDirectory>> = {
  engineering: {
    "/": {
      path: "/",
      entries: [
        { id: "monorepo", name: "monorepo", path: "/monorepo", kind: "directory", sizeBytes: 42_860_000_000 },
        { id: "datasets", name: "datasets", path: "/datasets", kind: "directory", sizeBytes: 1_420_000_000_000 },
        { id: "weights", name: "model-weights-v4.safetensors", path: "/model-weights-v4.safetensors", kind: "file", sizeBytes: 142_000_000_000 },
        { id: "evals-root", name: "eval-runs-2026.parquet", path: "/eval-runs-2026.parquet", kind: "file", sizeBytes: 480_000_000_000 },
      ],
    },
    "/monorepo": {
      path: "/monorepo",
      entries: [
        { id: "apps", name: "apps", path: "/monorepo/apps", kind: "directory", sizeBytes: 18_400_000_000 },
        { id: "packages", name: "packages", path: "/monorepo/packages", kind: "directory", sizeBytes: 24_460_000_000 },
        { id: "package-json", name: "package.json", path: "/monorepo/package.json", kind: "file", sizeBytes: 3_840 },
      ],
    },
    "/datasets": {
      path: "/datasets",
      entries: [
        { id: "evals", name: "eval-runs-2026.parquet", path: "/datasets/eval-runs-2026.parquet", kind: "file", sizeBytes: 480_000_000_000 },
        { id: "corpus", name: "code-corpus-v4.tar", path: "/datasets/code-corpus-v4.tar", kind: "file", sizeBytes: 940_000_000_000 },
      ],
    },
    "/build-cache": {
      path: "/build-cache",
      entries: [
        { id: "linux-arm64", name: "linux-arm64", path: "/build-cache/linux-arm64", kind: "directory", sizeBytes: 98_200_000_000 },
        { id: "macos-arm64", name: "macos-arm64", path: "/build-cache/macos-arm64", kind: "directory", sizeBytes: 88_200_000_000 },
      ],
    },
  },
  media: {
    "/": {
      path: "/",
      entries: [
        { id: "renders", name: "renders", path: "/renders", kind: "directory", sizeBytes: 3_200_000_000_000 },
        { id: "audio-stems", name: "audio-stems", path: "/audio-stems", kind: "directory", sizeBytes: 84_200_000_000 },
        { id: "raw-4k", name: "A004_Raw_4K.mov", path: "/A004_Raw_4K.mov", kind: "file", sizeBytes: 48_600_000_000 },
      ],
    },
  },
  "design-studio": {
    "/": {
      path: "/",
      entries: [
        { id: "scenes", name: "3d-scenes", path: "/3d-scenes", kind: "directory", sizeBytes: 620_000_000_000 },
        { id: "exports", name: "exports", path: "/exports", kind: "directory", sizeBytes: 94_000_000_000 },
        { id: "app-icon", name: "App icon.png", path: "/App icon.png", kind: "file", sizeBytes: 344_516 },
        { id: "brand-mark", name: "Brand mark.png", path: "/Brand mark.png", kind: "file", sizeBytes: 344_516 },
      ],
    },
  },
};

const branchesByFilespace: Record<string, BranchSummary[]> = {
  engineering: [
    { id: "main", parentBranchID: null, baseRevision: 0, headRevision: 412, createdBy: "demo-user", createdAt: "2026-10-08T09:42:00Z" },
    { id: "agent-refactor", parentBranchID: "main", baseRevision: 410, headRevision: 414, createdBy: "agent-1", createdAt: "2026-10-08T14:15:00Z" },
    { id: "agent-tests", parentBranchID: "main", baseRevision: 412, headRevision: 415, createdBy: "agent-2", createdAt: "2026-10-08T15:02:00Z" },
  ],
  media: [
    { id: "main", parentBranchID: null, baseRevision: 0, headRevision: 96, createdBy: "demo-user", createdAt: "2026-10-08T09:42:00Z" },
    { id: "grade-pass-2", parentBranchID: "main", baseRevision: 94, headRevision: 98, createdBy: "demo-user", createdAt: "2026-10-08T13:10:00Z" },
  ],
  "design-studio": [
    { id: "main", parentBranchID: null, baseRevision: 0, headRevision: 54, createdBy: "demo-user", createdAt: "2026-10-08T09:42:00Z" },
  ],
};

const workspaceDirectory: WorkspaceDirectory = {
  teamID: "acme",
  teamName: "Workspace",
  currentUserID: "demo-user",
  currentUserRole: "owner",
  usage: {
    plan: "starter",
    planID: "starter",
    planName: "Starter",
    memberCount: 4,
    maxMembers: 10,
    usedBytes: 0,
    includedBytes: 10_000_000_000,
    quotaBytes: 10_000_000_000,
    maxBytes: 10_000_000_000,
  },
  members: [],
  invites: [],
};

const fileURLs: Record<string, string> = {
  "/App icon.png": appIcon.src,
  "/Brand mark.png": brandMark.src,
};

const demoWidth = 1160;
const demoHeight = 720;

function lookupDirectory(filespaceID: string, path = "/"): SpaceDirectory {
  const spaceDirs = directories[filespaceID] ?? directories.engineering;
  return spaceDirs[path] ?? { path, entries: [] };
}

function installDemoAPI(currentFilespaceID: string) {
  if (typeof window === "undefined") return;
  const methods: Partial<SupadrivePreloadAPI> = {
    getWorkspaceDirectory: async () => workspaceDirectory,
    listSpaceDirectory: async (input) => lookupDirectory(currentFilespaceID, input?.path ?? "/"),
    listBranches: async (filespaceID) => branchesByFilespace[filespaceID || currentFilespaceID] ?? [],
    getSpaceThumbnail: async (path) => fileURLs[path] ?? null,
    openSupadriveFolder: async () => undefined,
    openSpaceFile: async () => undefined,
    importFiles: async () => ({ files: [], pendingCount: 0 }),
    deleteSpaceItem: async () => lookupDirectory(currentFilespaceID, "/"),
    copySpaceItemLink: async () => ({ url: "https://supadrive.app" }),
  };
  window.supadrive = new Proxy(methods, {
    get(target, property) {
      const method = Reflect.get(target, property);
      if (method) return method;
      if (typeof property === "string" && property.startsWith("on")) return () => () => undefined;
      return () => Promise.resolve(undefined);
    },
  }) as SupadrivePreloadAPI;
}

export function ProductDemo() {
  const [currentFilespaceID, setCurrentFilespaceID] = useState("engineering");
  const [view, setView] = useState<"gallery" | "list">("list");
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
  }));
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new ResizeObserver(([entry]) => setScale(Math.min(1, entry.contentRect.width / demoWidth)));
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);
  const filespace = filespaces.find((item) => item.id === currentFilespaceID) ?? filespaces[0];
  const folderStatus = { path: `/Volumes/${filespace.name}`, state: "ready" as const, message: "0 B on disk" };
  const resources: ProductResources = {
    session: { account: { email: "alex@team.dev" }, signedIn: true },
    workspaces: [{ id: "acme", name: "Workspace" }],
    currentWorkspaceID: "acme",
    filespaces,
    currentFilespaceID,
    connectedFilespaceIDs: filespaces.map((item) => item.id),
    folderStatus,
    uploadStatus: { files: [], pendingCount: 0 },
  };

  installDemoAPI(currentFilespaceID);
  client.setQueryData(queryKeys.workspaceDirectory, workspaceDirectory);
  client.setQueryData(queryKeys.branches(currentFilespaceID), branchesByFilespace[currentFilespaceID] ?? []);
  for (const [path, directory] of Object.entries(directories[currentFilespaceID] ?? {})) {
    client.setQueryData(queryKeys.spaceDirectory(currentFilespaceID, path), directory);
  }

  return (
    <div ref={frameRef} className="relative" style={{ height: demoHeight * scale }}>
      <div
        className="absolute top-0 left-0 origin-top-left overflow-hidden rounded-lg border border-[#dedede] bg-background shadow-md"
        style={{ width: scale < 1 ? demoWidth : "100%", height: demoHeight, transform: `scale(${scale})` }}
      >
        <QueryClientProvider client={client}>
          <AppShell
            embedded
            sidebar={
              <AppSidebar
                accountEmail="alex@team.dev"
                activePage="mounted"
                canGoHome
                canCreateSpace
                settingsSection="overview"
                onSettingsSectionChange={() => undefined}
                onHome={() => undefined}
                onNewSpace={() => undefined}
                onOpenCommand={() => document.getElementById("supadrive-demo")?.querySelector<HTMLInputElement>('input[aria-label="Search in this Space"]')?.focus()}
                filespaces={filespaces}
                currentFilespaceID={currentFilespaceID}
                connectedFilespaceIDs={filespaces.map((item) => item.id)}
                folderStatus={folderStatus}
                onFilespaceSelect={setCurrentFilespaceID}
              />
            }
            header={
              <AppHeader
                resources={resources}
                onSettings={() => undefined}
                onSignOut={() => undefined}
                onBack={() => undefined}
                onForward={() => undefined}
                canGoBack={false}
                canGoForward={false}
                activePage="mounted"
                settingsSection="overview"
                showAccountMenu
              />
            }
            status={<AppStatusBar filespace={filespace} status={folderStatus} pendingCount={0} />}
          >
            <FilespaceDashboard
              filespace={filespace}
              status={folderStatus}
              uploads={[]}
              connecting={false}
              onConnect={() => undefined}
              view={view}
              onViewChange={setView}
            />
          </AppShell>
        </QueryClientProvider>
      </div>
    </div>
  );
}
