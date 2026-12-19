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
import type { SpaceDirectory, WorkspaceDirectory } from "../../desktop/src/shared/product-types";
import brandMark from "./logos/supadrive-mark.png";

const filespaces = [
  { id: "design-studio", workspaceId: "staging", name: "Design Studio" },
];

const directories: Record<string, SpaceDirectory> = {
  "design-studio": {
    path: "/",
    entries: [
      { id: "app-icon", name: "App icon.png", path: "/App icon.png", kind: "file", sizeBytes: 344_516 },
      { id: "brand-mark", name: "Brand mark.png", path: "/Brand mark.png", kind: "file", sizeBytes: 344_516 },
    ],
  },
};

const workspaceDirectory: WorkspaceDirectory = {
  teamID: "staging",
  teamName: "Staging",
  currentUserID: "demo-user",
  currentUserRole: "owner",
  usage: {
    plan: "starter",
    planID: "starter",
    planName: "Starter",
    memberCount: 1,
    maxMembers: 5,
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

const demoWidth = 1100;
const demoHeight = 720;

function installDemoAPI(currentFilespaceID: string) {
  if (typeof window === "undefined") return;
  const methods: Partial<SupadrivePreloadAPI> = {
    getWorkspaceDirectory: async () => workspaceDirectory,
    listSpaceDirectory: async () => directories[currentFilespaceID],
    listBranches: async () => [],
    getSpaceThumbnail: async (path) => fileURLs[path] ?? null,
    openSupadriveFolder: async () => undefined,
    openSpaceFile: async () => undefined,
    importFiles: async () => ({ files: [], pendingCount: 0 }),
    deleteSpaceItem: async () => directories[currentFilespaceID],
    copySpaceItemLink: async () => ({ url: "https://supadrive.app" }),
  };
  window.supadrive = new Proxy(methods, {
    get(target, property) {
      const method = Reflect.get(target, property);
      if (method) return method;
      // Preload `on*` subscriptions return an unsubscribe function, not a promise.
      if (typeof property === "string" && property.startsWith("on")) return () => () => undefined;
      return () => Promise.resolve(undefined);
    },
  }) as SupadrivePreloadAPI;
}

export function ProductDemo() {
  const [currentFilespaceID, setCurrentFilespaceID] = useState("design-studio");
  const [view, setView] = useState<"gallery" | "list">("gallery");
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
  const folderStatus = { path: `/Volumes/Supadrive/${filespace.name}`, state: "ready" as const, message: "Connected" };
  const resources: ProductResources = {
    session: { account: { email: "demo@example.com" }, signedIn: true },
    workspaces: [{ id: "staging", name: "Staging" }],
    currentWorkspaceID: "staging",
    filespaces,
    currentFilespaceID,
    connectedFilespaceIDs: ["design-studio"],
    folderStatus,
    uploadStatus: { files: [], pendingCount: 0 },
  };

  installDemoAPI(currentFilespaceID);
  client.setQueryData(queryKeys.workspaceDirectory, workspaceDirectory);
  client.setQueryData(queryKeys.spaceDirectory(currentFilespaceID, "/"), directories[currentFilespaceID]);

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
                accountEmail="demo@example.com"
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
                connectedFilespaceIDs={["design-studio"]}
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
