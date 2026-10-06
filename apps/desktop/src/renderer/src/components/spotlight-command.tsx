import {
  Command,
  CommandEmpty,
  CommandFooter,
  CommandFooterItem,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Kbd,
  KbdGroup,
  sx,
} from "@supadrive/ui";
import { IconFolder as Folder } from "@tabler/icons-react";
import { useEffect } from "react";

import type { ProductFilespace } from "../../../shared/product-types";
import { app } from "../styles/app.stylex";
import {
  useSpotlightSearch,
  type SpotlightSettingsSection,
} from "./use-spotlight-search";

export type SpotlightPaletteProps = {
  mounted: boolean;
  spaceName?: string;
  filespaces: ProductFilespace[];
  currentFilespaceID: string | null;
  canCreateSpace: boolean;
  onClose: () => void;
  onOpenSpaces: () => void;
  onOpenSettings: (section?: SpotlightSettingsSection) => void;
  onNewSpace: () => void;
  onSelectSpace: (filespaceID: string) => void;
  onOpenFinder: () => void;
};

/** In-app CommandDialog content only. Cmd+K uses `SpotlightPanel`. */
export function SpotlightPalette({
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
}: SpotlightPaletteProps) {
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
  const File = search.fileIcon;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <Command
      autoHighlight
      filter={null}
      inline
      inputValue={search.query}
      onInputValueChange={search.setQuery}
      onItemHighlighted={(value) => {
        if (typeof value === "string") {
          search.setHighlight(value);
        }
      }}
    >
      <CommandInput
        autoFocus
        placeholder="Type a command or search…"
        size="lg"
        onKeyDown={(event) => {
          if (event.key === "Enter" && search.activeId) {
            event.preventDefault();
            search.runById(search.activeId);
          }
        }}
      />
      <CommandList sx={app.commandList} inline>
        {search.emptyMessage ? <CommandEmpty>{search.emptyMessage}</CommandEmpty> : null}
        {search.navigateActions.length > 0 ? (
          <CommandGroup heading="Navigate">
            {search.navigateActions.map((action) => {
              const Icon = action.icon;
              return (
                <CommandItem
                  data-command-active={search.activeId === action.id}
                  key={action.id}
                  value={action.id}
                  onClick={() => search.runById(action.id)}
                >
                  <Icon stroke={1.5} />
                  {action.label}
                </CommandItem>
              );
            })}
          </CommandGroup>
        ) : null}
        {search.visibleSpaces.length > 0 ? (
          <CommandGroup heading="Spaces">
            {search.visibleSpaces.map((space) => (
              <CommandItem
                data-command-active={search.activeId === `space:${space.id}`}
                key={space.id}
                value={`space:${space.id}`}
                onClick={() => search.runById(`space:${space.id}`)}
              >
                <Folder stroke={1.5} />
                <span {...sx(app.truncate)}>{space.name}</span>
                {space.id === currentFilespaceID ? (
                  <span {...sx(app.commandMeta)}>
                    {mounted ? "Connected" : "Current"}
                  </span>
                ) : null}
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        {mounted && search.visibleFiles.length > 0 ? (
          <CommandGroup heading={spaceName ? `Files · ${spaceName}` : "Files"}>
            {search.visibleFiles.map((file) => (
              <CommandItem
                data-command-active={search.activeId === `file:${file.path}`}
                key={file.id}
                value={`file:${file.path}`}
                onClick={() => search.runById(`file:${file.path}`)}
              >
                <File stroke={1.5} />
                <span {...sx(app.truncate)}>{file.name}</span>
                <span {...sx(app.commandPath)}>{file.path}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
      </CommandList>
      <CommandFooter>
        <CommandFooterItem>
          <KbdGroup>
            <Kbd size="sm">↑</Kbd>
            <Kbd size="sm">↓</Kbd>
          </KbdGroup>
          Navigate
        </CommandFooterItem>
        <CommandFooterItem>
          <Kbd size="sm">esc</Kbd>
          Close
        </CommandFooterItem>
        <CommandFooterItem align="end">
          <Kbd size="sm">↵</Kbd>
          Open
        </CommandFooterItem>
      </CommandFooter>
    </Command>
  );
}
