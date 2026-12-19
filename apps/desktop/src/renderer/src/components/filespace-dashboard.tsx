import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsList,
  TabsTrigger,
  sx,
} from "@supadrive/ui";
import {
  IconChevronDown as ChevronDown,
  IconFilter as Filter,
  IconFolder as Folder,
  IconFolderOpen as FolderOpen,
  IconGitBranch as GitBranch,
  IconSearch as Search,
  IconSlash as Slash,
  IconSparkles as Sparkles,
} from "@tabler/icons-react";
import type { DragEvent, KeyboardEvent } from "react";
import { useEffect, useRef, useState } from "react";

import type { SupadriveFolderStatus, ProductFilespace, SpaceEntry, UploadItem } from "../../../shared/product-types";
import { isFileSystemExtensionMessage, needsFileSystemExtensionAccess } from "../../../shared/folder-display-status";
import { formatBytes } from "../app-display";
import { app } from "../styles/app.stylex";
import {
  useBranchesQuery,
  useCopySpaceItemLinkMutation,
  useDeleteSpaceItemMutation,
  useImportFilesMutation,
  useSpaceAISearchMutation,
  useSpaceDirectoryQuery,
  useWorkspaceDirectoryQuery,
} from "../queries";
import { ForkBranchDialog, LandBranchDialog } from "./branch-dialogs";
import { ErrorMessage } from "./error-message";
import { FileVersionsDialog } from "./file-versions-dialog";
import { ShareFolderDialog } from "./share-folder-dialog";
import { SpaceFileThumbnail } from "./space-file-thumbnail";

export function FilespaceDashboard({
  filespace,
  status,
  uploads,
  connecting,
  error,
  onConnect,
  view,
  onViewChange,
}: {
  filespace: ProductFilespace;
  status: SupadriveFolderStatus;
  uploads: UploadItem[];
  connecting: boolean;
  error?: string;
  onConnect: () => void;
  view: "list" | "gallery";
  onViewChange: (view: "list" | "gallery") => void;
}) {
  const importFiles = useImportFilesMutation();
  const deleteSpaceItem = useDeleteSpaceItemMutation();
  const copyLink = useCopySpaceItemLinkMutation();
  const aiSearch = useSpaceAISearchMutation();
  const workspaceDirectory = useWorkspaceDirectoryQuery();
  const isOwner = workspaceDirectory.data?.currentUserRole === "owner";
  const [currentPath, setCurrentPath] = useState("/");
  const [search, setSearch] = useState("");
  const [displaySort, setDisplaySort] = useState<DisplaySort>("name-asc");
  const [displayKind, setDisplayKind] = useState<DisplayKind>("all");
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dragDepth = useRef(0);
  const [shareEntry, setShareEntry] = useState<SpaceEntry | null>(null);
  const [versionEntry, setVersionEntry] = useState<SpaceEntry | null>(null);
  const [activeBranch, setActiveBranch] = useState("main");
  const [forkOpen, setForkOpen] = useState(false);
  const [landOpen, setLandOpen] = useState(false);
  const isReady = status.state === "ready";
  const branchesQuery = useBranchesQuery(filespace.id, isReady);
  const branches = branchesQuery.data ?? [];
  const branchItems: Record<string, string> = Object.fromEntries(branches.map((branch) => [branch.id, branch.id]));
  if (branches.length > 0 && !branchItems[activeBranch]) {
    branchItems[activeBranch] = activeBranch;
  }
  const directory = useSpaceDirectoryQuery(currentPath, isReady, filespace.id);
  const pathSegments = currentPath.split("/").filter(Boolean);
  const pendingCount = uploads.filter((file) => file.status === "uploading" || file.status === "pending").length;

  useEffect(() => {
    setCurrentPath("/");
    setSearch("");
    aiSearch.reset();
    setDisplayKind("all");
    setActiveBranch("main");
    setVersionEntry(null);
  }, [filespace.id]);

  useEffect(() => {
    if (branches.length > 0 && !branches.some((branch) => branch.id === activeBranch)) {
      setActiveBranch(branches.some((branch) => branch.id === "main") ? "main" : branches[0]!.id);
    }
  }, [activeBranch, branches]);

  const aiResults = aiSearch.data?.results;
  const aiResultsByID = new Map(aiResults?.map((result) => [result.id, result]));
  const sourceEntries: SpaceEntry[] = aiResults
    ? aiResults.map((result) => ({ id: result.id, name: result.name, path: result.path, kind: "file", sizeBytes: result.sizeBytes }))
    : directory.data?.entries ?? [];
  const filtered = sourceEntries.filter((entry) => {
    if (displayKind !== "all" && entry.kind !== displayKind) {
      return false;
    }
    return aiResults ? true : entry.name.toLowerCase().includes(search.trim().toLowerCase());
  });
  const entries = aiResults ? filtered : sortSpaceEntries(filtered, displaySort);
  const hasActiveFilters = Boolean(search.trim()) || displayKind !== "all";

  function openEntry(entry: SpaceEntry) {
    if (entry.kind === "directory") {
      setCurrentPath(entry.path);
      setSearch("");
      aiSearch.reset();
      return;
    }
    void window.supadrive.openSpaceFile(entry.path);
  }

  function runAISearch() {
    const query = search.trim();
    if (query.length >= 3) aiSearch.mutate(query);
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") runAISearch();
  }

  function deleteEntry(entry: SpaceEntry) {
    void deleteSpaceItem.mutateAsync({ filespaceID: filespace.id, path: entry.path });
  }

  function resetFileDrag() {
    dragDepth.current = 0;
    setDraggingFiles(false);
  }

  function onFileDragEnter(event: DragEvent<HTMLDivElement>) {
    if (!isReady || !event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    dragDepth.current += 1;
    setDraggingFiles(true);
  }

  function onFileDragOver(event: DragEvent<HTMLDivElement>) {
    if (!isReady || !event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }

  function onFileDragLeave() {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) {
      setDraggingFiles(false);
    }
  }

  function onFileDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    resetFileDrag();
    if (!isReady) {
      return;
    }
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) {
      return;
    }
    void importFiles.mutateAsync({ files, destinationPath: currentPath });
  }

  return (
    <div
      {...sx(app.filesRoot)}
      onDragEnter={onFileDragEnter}
      onDragLeave={onFileDragLeave}
      onDragOver={onFileDragOver}
      onDrop={onFileDrop}
    >
      {isReady ? (
        <div {...sx(app.filesToolbar)}>
          <div {...sx(app.filesToolbarStart)}>
            <Tabs value={view} onValueChange={(value) => {
              if (value === "gallery" || value === "list") {
                onViewChange(value);
              }
            }}>
              <TabsList variant="segmented">
                <TabsTrigger value="gallery">Gallery</TabsTrigger>
                <TabsTrigger value="list">List</TabsTrigger>
              </TabsList>
            </Tabs>
            {pathSegments.length > 0 ? (
              <Breadcrumb>
                <BreadcrumbList>
                  <BreadcrumbItem>
                    <BreadcrumbLink
                      aria-label="Space root"
                      render={<button type="button" onClick={() => setCurrentPath("/")} />}
                    >
                      <Folder {...sx(app.folderTiny)} />
                    </BreadcrumbLink>
                  </BreadcrumbItem>
                  {pathSegments.map((segment, index) => {
                    const segmentPath = `/${pathSegments.slice(0, index + 1).join("/")}`;
                    const isLast = index === pathSegments.length - 1;
                    return (
                      <BreadcrumbItem key={segmentPath}>
                        <BreadcrumbSeparator>
                          <Slash />
                        </BreadcrumbSeparator>
                        {isLast ? (
                          <BreadcrumbPage>{segment}</BreadcrumbPage>
                        ) : (
                          <BreadcrumbLink
                            render={<button type="button" onClick={() => setCurrentPath(segmentPath)} />}
                          >
                            {segment}
                          </BreadcrumbLink>
                        )}
                      </BreadcrumbItem>
                    );
                  })}
                </BreadcrumbList>
              </Breadcrumb>
            ) : null}
          </div>
          <div {...sx(app.filesToolbarEnd)}>
            {branches.length > 0 ? (
              <>
                <Select
                  items={branchItems}
                  value={activeBranch}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      setActiveBranch(value);
                    }
                  }}
                >
                  <SelectTrigger aria-label="Branch" size="sm" sx={app.branchSelect}>
                    <GitBranch {...sx(app.folderTiny)} />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.keys(branchItems).map((branchID) => (
                      <SelectItem key={branchID} value={branchID}>{branchID}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button onClick={() => setForkOpen(true)} size="sm" variant="outline">
                  Fork
                </Button>
                {activeBranch !== "main" ? (
                  <Button onClick={() => setLandOpen(true)} size="sm" variant="outline">
                    Land
                  </Button>
                ) : null}
              </>
            ) : null}
            <div {...sx(app.filesSearch)}>
              <Search {...sx(app.filesSearchIcon)} />
              <Input
                aria-label="Search in this Space"
                onChange={(event) => {
                  setSearch(event.currentTarget.value);
                  aiSearch.reset();
                }}
                onKeyDown={onSearchKeyDown}
                placeholder="Describe a file"
                sx={app.filesSearchInput}
                value={search}
              />
            </div>
            <Button
              disabled={search.trim().length < 3}
              loading={aiSearch.isPending}
              onClick={runAISearch}
              variant="outline"
            >
              <Sparkles />
              AI search
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button aria-label="Filter" variant="outline" />}
              >
                <Filter />
                Filter
                <ChevronDown />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sx={app.menuWidth}>
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Show</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={displayKind}
                    onValueChange={(value) => {
                      if (value === "all" || value === "directory" || value === "file") {
                        setDisplayKind(value);
                      }
                    }}
                  >
                    <DropdownMenuRadioItem closeOnClick value="all">All items</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem closeOnClick value="directory">Folders</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem closeOnClick value="file">Files</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Sort</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={displaySort}
                    onValueChange={(value) => {
                      if (
                        value === "name-asc" ||
                        value === "name-desc" ||
                        value === "size-desc" ||
                        value === "size-asc"
                      ) {
                        setDisplaySort(value);
                      }
                    }}
                  >
                    <DropdownMenuRadioItem closeOnClick value="name-asc">Name (A–Z)</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem closeOnClick value="name-desc">Name (Z–A)</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem closeOnClick value="size-desc">Size (largest)</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem closeOnClick value="size-asc">Size (smallest)</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              onClick={() => void window.supadrive.openSupadriveFolder(currentPath)}
              variant="outline"
              size="default"
            >
              <FolderOpen />
              Open in Finder
            </Button>
          </div>
        </div>
      ) : null}

      <div {...sx(app.dropTarget)}>
        {draggingFiles ? <div {...sx(app.dropOverlay)}>Drop files to add them</div> : null}
        <div {...sx(app.filesBody)}>
        {!isReady ? (
          <Empty sx={app.emptyPad}>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Folder />
              </EmptyMedia>
              <EmptyTitle>Connect this Space</EmptyTitle>
              <EmptyDescription>
                Supadrive will make this filespace available in Finder on this Mac.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                disabled={connecting || status.state === "connecting"}
                loading={connecting || status.state === "connecting"}
                onClick={onConnect}
              >
                {connecting || status.state === "connecting" ? "Connecting…" : "Connect"}
              </Button>
              {status.state === "error" && !needsFileSystemExtensionAccess(status) ? (
                <ErrorMessage message={status.message} />
              ) : null}
              {error && !isFileSystemExtensionMessage(error) ? <ErrorMessage message={error} /> : null}
            </EmptyContent>
          </Empty>
        ) : directory.isLoading && !directory.data ? (
          <Empty sx={app.emptyPad}>
            <EmptyHeader>
              <EmptyMedia variant="icon"><Spinner /></EmptyMedia>
              <EmptyTitle>Loading Space…</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : directory.isError ? (
          <Empty sx={app.emptyPad}>
            <EmptyHeader>
              <EmptyMedia variant="icon"><Folder /></EmptyMedia>
              <EmptyTitle>Could not open this Space</EmptyTitle>
              <EmptyDescription>
                {directory.error instanceof Error
                  ? directory.error.message
                  : "Try reconnecting this Space, then open it again."}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={() => void directory.refetch()} variant="outline">
                Try again
              </Button>
            </EmptyContent>
          </Empty>
        ) : entries.length === 0 ? (
          <Empty sx={app.emptyPad}>
            <EmptyHeader>
              <EmptyMedia variant="icon"><Folder /></EmptyMedia>
              <EmptyTitle>{aiResults ? "No AI matches" : hasActiveFilters ? "No matching items" : "This Space is empty"}</EmptyTitle>
              <EmptyDescription>
                {aiResults
                  ? "Try a shorter or more concrete description."
                  : hasActiveFilters
                  ? "Try a different search or filter."
                  : "Drop files here to add them to this Space."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : view === "list" ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead sx={app.tablePad}>Name</TableHead>
                <TableHead sx={app.tableKind}>{aiResults ? "Match" : "Kind"}</TableHead>
                <TableHead sx={app.tableSize}>Size</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => (
                <ContextMenu key={entry.id}>
                  <ContextMenuTrigger
                    render={
                      <TableRow
                        onClick={() => openEntry(entry)}
                        sx={app.tableRow}
                      />
                    }
                  >
                    <TableCell sx={app.tableCellPad}>
                      <div {...sx(app.tableName)}>
                        {entry.kind === "directory" ? (
                          <Folder {...sx(app.iconMuted)} />
                        ) : (
                          <SpaceFileThumbnail entry={entry} filespaceID={filespace.id} variant="list" />
                        )}
                        <span {...sx(app.nameText)}>{entry.name}</span>
                      </div>
                    </TableCell>
                    <TableCell sx={app.tableMuted}>
                      {aiResultsByID.get(entry.id)
                        ? formatAIMatch(aiResultsByID.get(entry.id)!)
                        : entry.kind === "directory" ? "Folder" : "File"}
                    </TableCell>
                    <TableCell sx={app.tableMuted}>
                      {entry.kind === "directory" ? "—" : formatBytes(entry.sizeBytes)}
                    </TableCell>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onClick={() => openEntry(entry)}>
                      Open
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={copyLink.isPending}
                      onClick={() => void copyLink.mutateAsync(entry.path)}
                    >
                      Copy Link
                    </ContextMenuItem>
                    {entry.kind === "file" ? (
                      <ContextMenuItem onClick={() => setVersionEntry(entry)}>
                        Version history
                      </ContextMenuItem>
                    ) : null}
                    {isOwner && entry.kind === "directory" ? (
                      <ContextMenuItem onClick={() => setShareEntry(entry)}>
                        Share…
                      </ContextMenuItem>
                    ) : null}
                    <ContextMenuItem
                      disabled={deleteSpaceItem.isPending}
                      variant="destructive"
                      onClick={() => deleteEntry(entry)}
                    >
                      Delete
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              ))}
            </TableBody>
          </Table>
        ) : (
          <div {...sx(app.gallery)}>
            {entries.map((entry) => (
              <ContextMenu key={entry.id}>
                <ContextMenuTrigger
                  render={
                    <button
                      type="button"
                      onClick={() => openEntry(entry)}
                      {...sx(app.galleryItem)}
                    />
                  }
                >
                  {entry.kind === "directory" ? (
                    <div {...sx(app.galleryFolder)}>
                      <Folder {...sx(app.galleryIcon)} />
                    </div>
                  ) : (
                    <SpaceFileThumbnail entry={entry} filespaceID={filespace.id} variant="gallery" />
                  )}
                  <span {...sx(app.galleryName)}>{entry.name}</span>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem onClick={() => openEntry(entry)}>
                    Open
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={copyLink.isPending}
                    onClick={() => void copyLink.mutateAsync(entry.path)}
                  >
                    Copy Link
                  </ContextMenuItem>
                  {entry.kind === "file" ? (
                    <ContextMenuItem onClick={() => setVersionEntry(entry)}>
                      Version history
                    </ContextMenuItem>
                  ) : null}
                  {isOwner && entry.kind === "directory" ? (
                    <ContextMenuItem onClick={() => setShareEntry(entry)}>
                      Share…
                    </ContextMenuItem>
                  ) : null}
                  <ContextMenuItem
                    disabled={deleteSpaceItem.isPending}
                    variant="destructive"
                    onClick={() => deleteEntry(entry)}
                  >
                    Delete
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            ))}
          </div>
        )}
      </div>
      </div>

      {deleteSpaceItem.error ? <ErrorMessage message={deleteSpaceItem.error.message} /> : null}
      {importFiles.error ? <ErrorMessage message={importFiles.error.message} /> : null}
      {copyLink.error ? <ErrorMessage message={copyLink.error.message} /> : null}
      {aiSearch.error ? <ErrorMessage message={aiSearch.error.message} /> : null}

      <ShareFolderDialog
        entry={shareEntry}
        onOpenChange={(open) => {
          if (!open) {
            setShareEntry(null);
          }
        }}
      />
      <FileVersionsDialog
        branch={activeBranch === "main" ? undefined : activeBranch}
        entry={versionEntry}
        filespaceID={filespace.id}
        onOpenChange={(open) => {
          if (!open) {
            setVersionEntry(null);
          }
        }}
      />
      {branches.length > 0 ? (
        <>
          <ForkBranchDialog
            branches={branches}
            defaultFromBranch={activeBranch}
            filespaceID={filespace.id}
            onCreated={(branch) => setActiveBranch(branch.id)}
            onOpenChange={setForkOpen}
            open={forkOpen}
          />
          <LandBranchDialog
            branches={branches}
            filespaceID={filespace.id}
            onLanded={(target) => setActiveBranch(target)}
            onOpenChange={setLandOpen}
            open={landOpen}
            sourceBranchID={activeBranch}
          />
        </>
      ) : null}
    </div>
  );
}

type DisplaySort = "name-asc" | "name-desc" | "size-desc" | "size-asc";
type DisplayKind = "all" | "directory" | "file";

function sortSpaceEntries(entries: SpaceEntry[], sort: DisplaySort): SpaceEntry[] {
  const next = [...entries];
  next.sort((left, right) => {
    if (left.kind !== right.kind) {
      return left.kind === "directory" ? -1 : 1;
    }
    if (sort === "size-desc" || sort === "size-asc") {
      const compared = left.sizeBytes - right.sizeBytes;
      return sort === "size-asc" ? compared : -compared;
    }
    const compared = left.name.localeCompare(right.name);
    return sort === "name-asc" ? compared : -compared;
  });
  return next;
}

function formatAIMatch(result: { reason: string; timestampSeconds?: number }): string {
  if (result.timestampSeconds === undefined) return result.reason;
  const minutes = Math.floor(result.timestampSeconds / 60);
  const seconds = Math.floor(result.timestampSeconds % 60).toString().padStart(2, "0");
  return `${minutes}:${seconds} · ${result.reason}`;
}
