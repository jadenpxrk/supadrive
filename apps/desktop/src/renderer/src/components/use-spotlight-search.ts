import {
  IconCreditCard as CreditCard,
  IconFile as File,
  IconFolder as Folder,
  IconFolderOpen as FolderOpen,
  IconHome as House,
  IconKeyboard as Keyboard,
  IconPlus as Plus,
  IconSettings as Settings,
  IconUser as User,
  IconUsers as Users,
} from "@tabler/icons-react";
import { useCallback, useMemo, useState } from "react";

import type { ProductFilespace, SpaceFile } from "../../../shared/product-types";
import type { SpotlightSettingsSection } from "../../../shared/spotlight";
import { useSpaceFilesQuery } from "../queries";

export type { SpotlightSettingsSection };

export type SpotlightSearchInput = {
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

export type SpotlightNavigateAction = {
  id: string;
  label: string;
  keywords: string;
  icon: typeof House;
  run: () => void;
};

function matchesQuery(haystack: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return haystack.toLowerCase().includes(needle);
}

function matchesFile(file: SpaceFile, query: string): boolean {
  return matchesQuery(`${file.name} ${file.path}`, query);
}

export function useSpotlightSearch(input: SpotlightSearchInput) {
  const {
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
  } = input;
  const spaceFiles = useSpaceFilesQuery(mounted);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<string | undefined>(undefined);

  const navigateActions = useMemo<SpotlightNavigateAction[]>(() => {
    const actions: SpotlightNavigateAction[] = [
      {
        id: "nav:spaces",
        label: "Spaces",
        keywords: "spaces home filespaces",
        icon: House,
        run: onOpenSpaces,
      },
      {
        id: "nav:settings-account",
        label: "Settings · Account",
        keywords: "settings account profile logout",
        icon: User,
        run: () => onOpenSettings("account"),
      },
      {
        id: "nav:settings-preferences",
        label: "Preferences",
        keywords: "settings preferences appearance theme dark light mode profile",
        icon: Settings,
        run: () => onOpenSettings("preferences"),
      },
      {
        id: "nav:settings-filespace",
        label: "Settings · Spaces",
        keywords: "settings spaces filespace folder mount",
        icon: Folder,
        run: () => onOpenSettings("filespace"),
      },
      {
        id: "nav:settings-keyboard",
        label: "Settings · Keyboard",
        keywords: "settings keyboard shortcuts hotkeys",
        icon: Keyboard,
        run: () => onOpenSettings("keyboard"),
      },
      {
        id: "nav:settings-members",
        label: "Settings · Members",
        keywords: "settings members team invite people access seats",
        icon: Users,
        run: () => onOpenSettings("members"),
      },
      {
        id: "nav:settings-plan",
        label: "Settings · Plan",
        keywords: "settings plan billing seats storage quota",
        icon: CreditCard,
        run: () => onOpenSettings("plan"),
      },
    ];
    if (canCreateSpace) {
      actions.push({
        id: "nav:new-space",
        label: "New Space",
        keywords: "create new space filespace",
        icon: Plus,
        run: onNewSpace,
      });
    }
    if (mounted) {
      actions.push({
        id: "nav:open-finder",
        label: spaceName ? `Open ${spaceName} in Finder` : "Open in Finder",
        keywords: "finder open folder reveal mount",
        icon: FolderOpen,
        run: onOpenFinder,
      });
    }
    return actions.filter((action) => matchesQuery(`${action.label} ${action.keywords}`, query));
  }, [canCreateSpace, mounted, onNewSpace, onOpenFinder, onOpenSettings, onOpenSpaces, query, spaceName]);

  const visibleSpaces = useMemo(
    () => filespaces.filter((space) => matchesQuery(space.name, query)).slice(0, 20),
    [filespaces, query],
  );

  const visibleFiles = useMemo(() => {
    if (!query.trim()) {
      return [];
    }
    const files = spaceFiles.data?.files ?? [];
    return files.filter((file) => matchesFile(file, query)).slice(0, 40);
  }, [query, spaceFiles.data?.files]);

  const flatResults = useMemo(() => {
    const items: Array<{ id: string; run: () => void }> = [
      ...navigateActions.map((action) => ({ id: action.id, run: () => action.run() })),
      ...visibleSpaces.map((space) => ({
        id: `space:${space.id}`,
        run: () => onSelectSpace(space.id),
      })),
    ];
    if (mounted) {
      for (const file of visibleFiles) {
        items.push({
          id: `file:${file.path}`,
          run: () => {
            void window.supadrive.openSpaceFile(file.path);
            onClose();
          },
        });
      }
    }
    return items;
  }, [mounted, navigateActions, onClose, onSelectSpace, visibleFiles, visibleSpaces]);

  const activeId = useMemo(() => {
    if (highlight && flatResults.some((item) => item.id === highlight)) {
      return highlight;
    }
    return flatResults[0]?.id;
  }, [flatResults, highlight]);

  const emptyMessage = flatResults.length === 0
    ? spaceFiles.isLoading && mounted && query.trim()
      ? "Loading files…"
      : "No matching results."
    : null;

  const runById = useCallback(
    (id: string) => {
      const match = flatResults.find((item) => item.id === id);
      if (!match) {
        return;
      }
      match.run();
    },
    [flatResults],
  );

  const moveHighlight = useCallback(
    (delta: number) => {
      if (flatResults.length === 0) {
        return;
      }
      const currentIndex = Math.max(
        0,
        flatResults.findIndex((item) => item.id === activeId),
      );
      const nextIndex = (currentIndex + delta + flatResults.length) % flatResults.length;
      setHighlight(flatResults[nextIndex]?.id);
    },
    [activeId, flatResults],
  );

  const resetSearch = useCallback(() => {
    setQuery("");
    setHighlight(undefined);
  }, []);

  const setQueryValue = useCallback((value: string) => {
    setHighlight(undefined);
    setQuery(value);
  }, []);

  return {
    query,
    setQuery: setQueryValue,
    activeId,
    setHighlight,
    navigateActions,
    visibleSpaces,
    visibleFiles,
    currentFilespaceID,
    mounted,
    spaceName,
    emptyMessage,
    runById,
    moveHighlight,
    resetSearch,
    fileIcon: File,
    folderIcon: Folder,
  };
}
