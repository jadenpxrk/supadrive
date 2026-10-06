import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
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
import { IconFolder as Folder, IconFolderFilled as FolderFilled, IconPlus as Plus, IconSearch as Search } from "@tabler/icons-react";
import { useState } from "react";

import type { SupadriveFolderStatus, ProductFilespace } from "../../../shared/product-types";
import { folderStateLabel } from "../app-display";
import { app } from "../styles/app.stylex";

export function SpacesBrowser({
  filespaces,
  currentFilespaceID,
  connectedFilespaceIDs,
  folderStatus,
  view,
  onViewChange,
  onOpenSpace,
  onNewSpace,
}: {
  filespaces: ProductFilespace[];
  currentFilespaceID: string | null;
  connectedFilespaceIDs: string[];
  folderStatus: SupadriveFolderStatus;
  view: "gallery" | "list";
  onViewChange: (view: "gallery" | "list") => void;
  onOpenSpace: (filespaceID: string) => void;
  onNewSpace?: () => void;
}) {
  const [search, setSearch] = useState("");
  const filteredSpaces = filespaces
    .filter((space) => space.name.toLowerCase().includes(search.trim().toLowerCase()))
    .slice()
    .sort((left, right) => left.name.localeCompare(right.name));

  return (
    <div {...sx(app.filesRoot)}>
      <div {...sx(app.spacesToolbar)}>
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
        <div {...sx(app.spacesSearch)}>
          <Search {...sx(app.filesSearchIcon)} />
          <Input
            aria-label="Search spaces"
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder="Search spaces"
            sx={app.filesSearchInput}
            value={search}
          />
        </div>
      </div>

      <div {...sx(app.filesBody)}>
        {filteredSpaces.length === 0 ? (
          <Empty sx={app.emptyPad}>
            <EmptyHeader>
              <EmptyMedia variant="icon"><Folder /></EmptyMedia>
              <EmptyTitle>{search.trim() ? "No matching spaces" : "No spaces yet"}</EmptyTitle>
              <EmptyDescription>
                {search.trim()
                  ? "Try a different search."
                  : "Create a Space to start storing files with Supadrive."}
              </EmptyDescription>
            </EmptyHeader>
            {!search.trim() && onNewSpace ? (
              <EmptyContent>
                <Button onClick={onNewSpace}>
                  <Plus />
                  New Space
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        ) : view === "list" ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead sx={app.tablePad}>Name</TableHead>
                <TableHead sx={app.tableKind}>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredSpaces.map((space) => {
                const active = space.id === currentFilespaceID;
                const connected = connectedFilespaceIDs.includes(space.id);
                return (
                  <TableRow
                    key={space.id}
                    data-state={active ? "selected" : undefined}
                    onClick={() => onOpenSpace(space.id)}
                    sx={app.tableRow}
                  >
                    <TableCell sx={app.tableCellPad}>
                      <div {...sx(app.tableName)}>
                        <FolderFilled {...sx(connected ? app.iconConnected : app.iconMuted)} />
                        <span {...sx(app.nameText)}>{space.name}</span>
                      </div>
                    </TableCell>
                    <TableCell sx={app.tableCellPad}>
                      <span {...sx(app.meta)}>
                        {active
                          ? folderStateLabel(folderStatus.state)
                          : connected
                            ? "Connected"
                            : "—"}
                      </span>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <div {...sx(app.gallery)}>
            {filteredSpaces.map((space) => {
              const active = space.id === currentFilespaceID;
              const connected = connectedFilespaceIDs.includes(space.id);
              return (
                <button
                  key={space.id}
                  type="button"
                  aria-pressed={active}
                  data-active={active ? "true" : undefined}
                  onClick={() => onOpenSpace(space.id)}
                  {...sx(app.galleryItem)}
                >
                  <FolderFilled {...sx(connected ? app.galleryFolderLargeConnected : app.galleryFolderLarge)} />
                  <span {...sx(app.galleryName)}>{space.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
