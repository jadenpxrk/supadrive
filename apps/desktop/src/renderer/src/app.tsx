import { Button, CommandDialog, Text, sx } from "@supadrive/ui";
import { IconInfoCircle as Info } from "@tabler/icons-react";
import { onlineManager } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { requestErrorKind } from "../../shared/request-errors";

import {
  connectFeedbackForFilespace,
  folderStatusForFilespace,
  isFileSystemExtensionMessage,
  needsFileSystemExtensionAccess,
} from "../../shared/folder-display-status";
import type { AppPage, NavigationState, ProductResources, SettingsSection } from "./app-types";
import { defaultFolderStatus, normalizeSettingsSection } from "./app-types";
import {
  advanceHomeFlowHistory,
  findNextPageIndex,
  findPreviousPageIndex,
  homePageForContext,
  isPageAvailable,
  spacesPageForContext,
} from "./app-navigation";
import { AppHeader } from "./components/app-header";
import { AppSidebar } from "./components/app-sidebar";
import { AppStatusBar } from "./components/app-status-bar";
import { FilespaceDashboard } from "./components/filespace-dashboard";
import { AppErrorView, LoadingView } from "./components/loading-view";
import { LoginView } from "./components/login-view";
import { AppShell } from "./components/layout/app-shell";
import { NewSpaceDialog } from "./components/new-space-dialog";
import { SettingsView } from "./components/settings-view";
import { SetupView } from "./components/setup-view";
import { SpacesBrowser } from "./components/spaces-browser";
import { SpotlightPalette } from "./components/spotlight-command";
import {
  useFeatureFlagsQuery,
  useFilespaceQuery,
  useFolderQuery,
  usePrepareFolderMutation,
  useSelectFilespaceMutation,
  useSessionQuery,
  useSignOutMutation,
  useUploadQuery,
  useWorkspaceQuery,
} from "./queries";
import { app } from "./styles/app.stylex";

function subscribeToNetworkChanges(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

export function App() {
  const online = useSyncExternalStore(subscribeToNetworkChanges, () => navigator.onLine);
  useEffect(() => onlineManager.setOnline(online), [online]);
  const featureFlags = useFeatureFlagsQuery();
  const session = useSessionQuery();
  const workspaces = useWorkspaceQuery();
  const filespaces = useFilespaceQuery();
  const folder = useFolderQuery();
  const uploads = useUploadQuery();
  const prepareFolder = usePrepareFolderMutation();
  const selectFilespace = useSelectFilespaceMutation();
  const [contentView, setContentView] = useState<"gallery" | "list">("gallery");
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("overview");
  const [newSpaceOpen, setNewSpaceOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  const resources: ProductResources = useMemo(
    () => ({
      session: session.data ?? { account: null, signedIn: false },
      workspaces: workspaces.data?.workspaces ?? [],
      currentWorkspaceID: workspaces.data?.currentWorkspaceID ?? null,
      filespaces: filespaces.data?.filespaces ?? [],
      currentFilespaceID: filespaces.data?.currentFilespaceID ?? null,
      connectedFilespaceIDs: filespaces.data?.connectedFilespaceIDs ?? [],
      folderStatus: folder.data ?? defaultFolderStatus,
      uploadStatus: uploads.data ?? { files: [], pendingCount: 0 },
    }),
    [filespaces.data, folder.data, session.data, uploads.data, workspaces.data],
  );

  const workspace = resources.workspaces.find((item) => item.id === resources.currentWorkspaceID) ?? resources.workspaces[0];
  const filespace = (resources.currentFilespaceID
    ? resources.filespaces.find((item) => item.id === resources.currentFilespaceID)
    : undefined) ?? resources.filespaces[0];
  const folderStatus = folderStatusForFilespace({
    status: resources.folderStatus,
    filespaceID: filespace?.id,
    connectedFilespaceIDs: resources.connectedFilespaceIDs,
    activePrepareFilespaceID: prepareFolder.variables?.filespaceID,
  });
  const connectFeedback = connectFeedbackForFilespace({
    filespaceID: filespace?.id,
    prepareFilespaceID: prepareFolder.variables?.filespaceID,
    preparePending: prepareFolder.isPending,
    prepareError: prepareFolder.error?.message,
  });
  const viewResources: ProductResources = { ...resources, folderStatus };
  const hasAccountContext = resources.session.signedIn || resources.session.canCreateWorkspace === true;
  const isMounted = folderStatus.state === "ready";
  const initialLoading = session.isLoading || featureFlags.isLoading || (hasAccountContext && (workspaces.isLoading || filespaces.isLoading));
  const queryErrors = [session, workspaces, filespaces, folder, uploads].map((query) => query.failureReason ?? query.error);
  const queryError = queryErrors.find((error) => requestErrorKind(error) === "session") ?? queryErrors.find(Boolean) ?? null;
  const signOut = useSignOutMutation();
  const sessionExpired = requestErrorKind(queryError) === "session";
  const resettingExpiredSession = useRef(false);
  useEffect(() => {
    if (!sessionExpired) {
      resettingExpiredSession.current = false;
    } else if (!resettingExpiredSession.current) {
      resettingExpiredSession.current = true;
      signOut.mutate();
    }
  }, [sessionExpired, signOut.mutate]);
  const missingInitialData = !session.data || (hasAccountContext && (!workspaces.data || !filespaces.data));
  const initialContent = initialLoading ? <LoadingView /> : missingInitialData ? (
    <div {...sx(app.centerFill)}><Text tone="muted">Supadrive</Text></div>
  ) : null;
  const errorNotice = (queryError || !online) && (!sessionExpired || signOut.isError) ? (
    <AppErrorView
      key={queryError?.message ?? "offline"}
      error={queryError}
      online={online}
      hasLoadedData={!missingInitialData}
      onRetry={() => Promise.all([session.refetch(), workspaces.refetch(), filespaces.refetch(), folder.refetch(), uploads.refetch()])}
      onSignIn={() => signOut.mutateAsync()}
    />
  ) : null;
  const showFrameActions = hasAccountContext && !missingInitialData;
  const pageContext = {
    hasAccountContext,
    workspace: workspace,
    filespace: filespace,
    isMounted,
  };
  const homePage = homePageForContext(pageContext);
  const spacesPage = spacesPageForContext(pageContext);
  const [history, setHistory] = useState<NavigationState>(() => ({
    entries: [homePage],
    index: 0,
  }));
  const activePage = isPageAvailable(history.entries[history.index], pageContext) ? history.entries[history.index] : homePage;
  const previousIndex = findPreviousPageIndex(history.entries, history.index, pageContext);
  const nextIndex = findNextPageIndex(history.entries, history.index, pageContext);
  const canGoBack = previousIndex >= 0;
  const canGoForward = nextIndex >= 0;

  useEffect(() => {
    if (initialLoading || queryError) {
      return;
    }

    setHistory((previous) => advanceHomeFlowHistory(previous, homePage));
  }, [homePage, initialLoading, queryError]);

  const navigateTo = useCallback((page: AppPage) => {
    setHistory((previous) => {
      if (previous.entries[previous.index] === page) {
        return previous;
      }

      const trimmed = previous.entries.slice(0, previous.index + 1);
      return {
        entries: [...trimmed, page],
        index: trimmed.length,
      };
    });
  }, []);

  useEffect(() => {
    return window.supadrive.onNavigate((target) => {
      if (target === "settings" || target.startsWith("settings:")) {
        const section = target === "settings"
          ? "overview"
          : target.slice("settings:".length);
        setSettingsSection(normalizeSettingsSection(section));
        navigateTo("settings");
        return;
      }
      if (target === "spaces") {
        navigateTo(spacesPage);
        return;
      }
      if (target === "new-space") {
        setNewSpaceOpen(true);
        return;
      }
      if (target.startsWith("select-space:")) {
        const filespaceID = target.slice("select-space:".length);
        if (!filespaceID) {
          return;
        }
        void selectFilespace.mutateAsync({ filespaceID });
        navigateTo(homePage);
      }
    });
  }, [homePage, navigateTo, selectFilespace, spacesPage]);

  if (!hasAccountContext) {
    return (
      <div {...sx(app.screenColumn)}>
        <div aria-hidden="true" data-app-region="drag" {...sx(app.titleDragBar)} />
        <main {...sx(app.loginMain)}>
          {initialContent ?? (
            <LoginView flags={featureFlags.data ?? { canSignInWithGoogle: false, showAdvancedSettings: false }} />
          )}
        </main>
        {errorNotice ? <div {...sx(app.noticeStack)}>{errorNotice}</div> : null}
      </div>
    );
  }

  return (
    <>
      <AppShell
        header={
          <AppHeader
            activePage={activePage}
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            settingsSection={settingsSection}
            onBack={() => setHistory((previous) => {
              const target = findPreviousPageIndex(previous.entries, previous.index, pageContext);
              if (target < 0) {
                return previous;
              }
              return { ...previous, index: target };
            })}
            onForward={() => setHistory((previous) => {
              const target = findNextPageIndex(previous.entries, previous.index, pageContext);
              if (target < 0) {
                return previous;
              }
              return { ...previous, index: target };
            })}
            onSettings={() => {
              setSettingsSection("overview");
              navigateTo("settings");
            }}
            resources={resources}
            onSignOut={() => void signOut.mutateAsync()}
            showAccountMenu={showFrameActions}
          />
        }
        sidebar={
          <AppSidebar
            accountEmail={resources.session.account?.email ?? ""}
            activePage={activePage}
            canGoHome={isPageAvailable(spacesPage, pageContext)}
            canCreateSpace={Boolean(workspace)}
            settingsSection={settingsSection}
            onSettingsSectionChange={setSettingsSection}
            onHome={() => {
              navigateTo(spacesPage);
            }}
            onNewSpace={() => setNewSpaceOpen(true)}
            onOpenCommand={() => setCommandOpen(true)}
            filespaces={resources.filespaces}
            currentFilespaceID={resources.currentFilespaceID}
            connectedFilespaceIDs={resources.connectedFilespaceIDs}
            folderStatus={folderStatus}
            onFilespaceSelect={(filespaceID) => {
              void selectFilespace.mutateAsync({ filespaceID });
              navigateTo(homePage);
            }}
          />
        }
        status={activePage === "settings" ? undefined : (
          <AppStatusBar
            filespace={filespace}
            status={folderStatus}
            pendingCount={resources.uploadStatus.pendingCount}
          />
        )}
        notice={
          <div {...sx(app.noticeStack)}>
            {errorNotice}
            {(needsFileSystemExtensionAccess(folderStatus)
              || isFileSystemExtensionMessage(connectFeedback.error)
              ? (
                <div {...sx(app.permissionToast)} role="status">
                  <div {...sx(app.permissionToastIcon)} aria-hidden="true">
                    <Info size={16} stroke={1.5} />
                  </div>
                  <Text size="sm" sx={app.permissionToastCopy}>
                    Enable Supadrive in File System Extensions
                  </Text>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void window.supadrive.openFileSystemExtensions()}
                  >
                    Open Settings
                  </Button>
                </div>
              ) : null)}
          </div>
        }
      >
        <div {...sx(app.fillColumn)}>
          {initialContent ? initialContent : activePage === "settings" ? (
            <div {...sx(app.pagePadResponsive)}>
              <SettingsView
                resources={viewResources}
                workspace={workspace}
                section={settingsSection}
                onSectionChange={setSettingsSection}
              />
            </div>
          ) : activePage === "spaces" ? (
            <SpacesBrowser
              filespaces={resources.filespaces}
              currentFilespaceID={resources.currentFilespaceID}
              connectedFilespaceIDs={resources.connectedFilespaceIDs}
              folderStatus={folderStatus}
              view={contentView}
              onViewChange={setContentView}
              onOpenSpace={(filespaceID) => {
                void selectFilespace.mutateAsync({ filespaceID });
                navigateTo(homePage);
              }}
              onNewSpace={workspace ? () => setNewSpaceOpen(true) : undefined}
            />
          ) : activePage === "setup-workspace" || activePage === "setup-filespace" ? (
            <div {...sx(app.pagePad)}>
              <SetupView resources={viewResources} workspace={workspace} filespace={filespace} />
            </div>
          ) : activePage === "setup-dashboard" || activePage === "mounted" ? (
            <FilespaceDashboard
              filespace={filespace ?? resources.filespaces[0]}
              status={folderStatus}
              uploads={resources.uploadStatus.files}
              connecting={connectFeedback.connecting}
              error={connectFeedback.error}
              view={contentView}
              onViewChange={setContentView}
              onConnect={() => {
                if (!filespace?.id) {
                  return;
                }
                void prepareFolder.mutateAsync({ filespaceID: filespace.id });
              }}
            />
          ) : (
            <div {...sx(app.pagePad)}>
              <SetupView resources={viewResources} workspace={workspace} filespace={filespace} />
            </div>
          )}
        </div>
      </AppShell>
      {workspace ? (
        <NewSpaceDialog
          open={newSpaceOpen}
          onOpenChange={setNewSpaceOpen}
          workspaceID={workspace.id}
        />
      ) : null}
      <CommandDialog
        open={commandOpen}
        onOpenChange={setCommandOpen}
        title="Search"
        description="Search Spaces, settings, and files"
      >
        <SpotlightPalette
          canCreateSpace={Boolean(workspace)}
          currentFilespaceID={resources.currentFilespaceID}
          filespaces={resources.filespaces}
          mounted={isMounted}
          spaceName={filespace?.name}
          onClose={() => setCommandOpen(false)}
          onNewSpace={() => {
            setCommandOpen(false);
            setNewSpaceOpen(true);
          }}
          onOpenFinder={() => {
            setCommandOpen(false);
            void window.supadrive.openSupadriveFolder();
          }}
          onOpenSettings={(section) => {
            setCommandOpen(false);
            setSettingsSection(section ?? "overview");
            navigateTo("settings");
          }}
          onOpenSpaces={() => {
            setCommandOpen(false);
            navigateTo(spacesPage);
          }}
          onSelectSpace={(filespaceID) => {
            setCommandOpen(false);
            void selectFilespace.mutateAsync({ filespaceID });
            navigateTo(homePage);
          }}
        />
      </CommandDialog>
    </>
  );
}
