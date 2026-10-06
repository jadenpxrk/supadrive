import { Kbd, KbdGroup, sx } from "@supadrive/ui";
import { IconSearch as Search } from "@tabler/icons-react";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import type { ProductFilespace } from "../../../shared/product-types";
import { app } from "../styles/app.stylex";
import {
  useSpotlightSearch,
  type SpotlightSettingsSection,
} from "./use-spotlight-search";

export type SpotlightPanelProps = {
  mounted: boolean;
  spaceName?: string;
  filespaces: ProductFilespace[];
  currentFilespaceID: string | null;
  canCreateSpace: boolean;
  openToken?: number;
  presented?: boolean;
  onClose: () => void;
  onOpenSpaces: () => void;
  onOpenSettings: (section?: SpotlightSettingsSection) => void;
  onNewSpace: () => void;
  onSelectSpace: (filespaceID: string) => void;
  onOpenFinder: () => void;
};

// Intentionally not Command/CommandDialog: those use portals and dialog motion
// that do not belong in a dedicated BrowserWindow.
export function SpotlightPanel({
  mounted,
  spaceName,
  filespaces,
  currentFilespaceID,
  canCreateSpace,
  openToken = 0,
  presented = true,
  onClose,
  onOpenSpaces,
  onOpenSettings,
  onNewSpace,
  onSelectSpace,
  onOpenFinder,
}: SpotlightPanelProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const search = useSpotlightSearch({
    mounted,
    spaceName,
    filespaces,
    currentFilespaceID,
    canCreateSpace,
    onClose,
    onOpenSpaces,
    onOpenSettings,
    onNewSpace,
    onSelectSpace,
    onOpenFinder,
  });
  const Folder = search.folderIcon;
  const File = search.fileIcon;

  useLayoutEffect(() => {
    if (!presented) {
      search.resetSearch();
      return;
    }
    if (openToken === 0) {
      return;
    }
    search.resetSearch();
    inputRef.current?.focus();
  }, [openToken, presented, search.resetSearch]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        search.moveHighlight(1);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        search.moveHighlight(-1);
        return;
      }
      if (event.key === "Enter" && search.activeId) {
        event.preventDefault();
        search.runById(search.activeId);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, search.activeId, search.moveHighlight, search.runById]);

  useLayoutEffect(() => {
    const node = rootRef.current;
    if (!node) {
      return;
    }
    const publish = () => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      if (height > 0) {
        void window.supadrive.resizeSpotlight(height);
      }
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    search.query,
    mounted,
    filespaces.length,
    search.visibleFiles.length,
    search.navigateActions.length,
    search.visibleSpaces.length,
  ]);

  return (
    <div
      ref={rootRef}
      data-slot="spotlight-panel"
      {...sx(app.spotlightRoot)}
    >
      <div {...sx(app.spotlightInputRow)}>
        <Search {...sx(app.spotlightSearchIcon)} stroke={1.5} />
        <input
          ref={inputRef}
          {...sx(app.spotlightInput)}
          placeholder="Type a command or search…"
          value={search.query}
          onChange={(event) => search.setQuery(event.target.value)}
        />
      </div>
      <div {...sx(app.spotlightList)}>
        {search.emptyMessage ? (
          <div {...sx(app.spotlightEmpty)}>
            {search.emptyMessage}
          </div>
        ) : null}
        {search.navigateActions.length > 0 ? (
          <SpotlightGroup heading="Navigate">
            {search.navigateActions.map((action) => {
              const Icon = action.icon;
              return (
                <SpotlightRow
                  active={search.activeId === action.id}
                  key={action.id}
                  onClick={() => search.runById(action.id)}
                  onHighlight={() => search.setHighlight(action.id)}
                >
                  <Icon {...sx(app.spotlightRowIcon)} stroke={1.5} />
                  {action.label}
                </SpotlightRow>
              );
            })}
          </SpotlightGroup>
        ) : null}
        {search.visibleSpaces.length > 0 ? (
          <SpotlightGroup heading="Spaces">
            {search.visibleSpaces.map((space) => (
              <SpotlightRow
                active={search.activeId === `space:${space.id}`}
                key={space.id}
                onClick={() => search.runById(`space:${space.id}`)}
                onHighlight={() => search.setHighlight(`space:${space.id}`)}
              >
                <Folder {...sx(app.spotlightRowIcon)} stroke={1.5} />
                <span {...sx(app.truncate)}>{space.name}</span>
                {space.id === currentFilespaceID ? (
                  <span {...sx(app.commandMeta)}>
                    {mounted ? "Connected" : "Current"}
                  </span>
                ) : null}
              </SpotlightRow>
            ))}
          </SpotlightGroup>
        ) : null}
        {mounted && search.visibleFiles.length > 0 ? (
          <SpotlightGroup heading={spaceName ? `Files · ${spaceName}` : "Files"}>
            {search.visibleFiles.map((file) => (
              <SpotlightRow
                active={search.activeId === `file:${file.path}`}
                key={file.id}
                onClick={() => search.runById(`file:${file.path}`)}
                onHighlight={() => search.setHighlight(`file:${file.path}`)}
              >
                <File {...sx(app.spotlightRowIcon)} stroke={1.5} />
                <span {...sx(app.truncate)}>{file.name}</span>
                <span {...sx(app.commandPath)}>{file.path}</span>
              </SpotlightRow>
            ))}
          </SpotlightGroup>
        ) : null}
      </div>
      <div {...sx(app.spotlightFooter)}>
        <span {...sx(app.spotlightHint)}>
          <KbdGroup>
            <Kbd size="sm">↑</Kbd>
            <Kbd size="sm">↓</Kbd>
          </KbdGroup>
          Navigate
        </span>
        <span {...sx(app.spotlightHint)}>
          <Kbd size="sm">esc</Kbd>
          Close
        </span>
        <span {...sx([app.spotlightHint, app.spotlightHintEnd])}>
          <Kbd size="sm">↵</Kbd>
          Open
        </span>
      </div>
    </div>
  );
}

function SpotlightGroup({
  heading,
  children,
}: {
  heading: string;
  children: ReactNode;
}) {
  return (
    <div {...sx(app.spotlightGroup)}>
      <div {...sx(app.spotlightHeading)}>{heading}</div>
      <div {...sx(app.spotlightRows)}>{children}</div>
    </div>
  );
}

function SpotlightRow({
  active,
  children,
  onClick,
  onHighlight,
}: {
  active: boolean;
  children: ReactNode;
  onClick: () => void;
  onHighlight: () => void;
}) {
  return (
    <button
      type="button"
      {...sx([app.spotlightRow, active && app.spotlightRowActive])}
      onClick={onClick}
      onMouseEnter={onHighlight}
    >
      {children}
    </button>
  );
}
