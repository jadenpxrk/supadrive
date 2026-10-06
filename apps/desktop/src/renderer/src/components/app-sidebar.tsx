import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Kbd,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarTrigger,
  StatusDot,
  Text,
  sx,
} from "@supadrive/ui";
import {
  IconArrowLeft as ArrowLeft,
  IconDots as MoreHorizontal,
  IconHome as House,
  IconPlus as Plus,
  IconSearch as Search,
  IconUser as User,
  IconX as X,
} from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";

import type { AppPage, SettingsSection } from "../app-types";
import { organizationSettingsNavigation, personalSettingsNavigation } from "../app-types";
import { accountDisplayName, folderStateLabel } from "../app-display";
import type { SupadriveFolderStatus, ProductFilespace } from "../../../shared/product-types";
import { app } from "../styles/app.stylex";
import { IconTooltip } from "./icon-tooltip";

export function AppSidebar({
  accountEmail,
  activePage,
  canGoHome,
  canCreateSpace,
  settingsSection,
  onSettingsSectionChange,
  onHome,
  onNewSpace,
  onOpenCommand,
  filespaces,
  currentFilespaceID,
  connectedFilespaceIDs,
  folderStatus,
  onFilespaceSelect,
}: {
  accountEmail: string;
  activePage: AppPage;
  canGoHome: boolean;
  canCreateSpace: boolean;
  settingsSection: SettingsSection;
  onSettingsSectionChange: (section: SettingsSection) => void;
  onHome: () => void;
  onNewSpace: () => void;
  onOpenCommand: () => void;
  filespaces: ProductFilespace[];
  currentFilespaceID: string | null;
  connectedFilespaceIDs: string[];
  folderStatus: SupadriveFolderStatus;
  onFilespaceSelect: (filespaceID: string) => void;
}) {
  const mode = activePage === "settings" ? "settings" : "home";
  const spacesActive = activePage === "spaces";
  const accountName = accountDisplayName(accountEmail);
  const [spacesSort, setSpacesSort] = useState<SpacesSidebarSort>("name-asc");
  const [spacesFilter, setSpacesFilter] = useState<SpacesSidebarFilter>("all");
  const [settingsSearch, setSettingsSearch] = useState("");
  const settingsSearchRef = useRef<HTMLInputElement>(null);
  const filteredSpaces = sortSidebarSpaces(
    filespaces.filter((space) => {
      const connected = connectedFilespaceIDs.includes(space.id);
      if (spacesFilter === "connected") {
        return connected;
      }
      if (spacesFilter === "disconnected") {
        return !connected;
      }
      return true;
    }),
    spacesSort,
  );
  const visiblePersonal = personalSettingsNavigation.filter((item) =>
    item.label.toLowerCase().includes(settingsSearch.trim().toLowerCase()),
  );
  const visibleOrganization = organizationSettingsNavigation.filter((item) =>
    item.label.toLowerCase().includes(settingsSearch.trim().toLowerCase()),
  );
  const hasSearch = Boolean(settingsSearch.trim());
  const matchingAccountName = !hasSearch
    || accountName.toLowerCase().includes(settingsSearch.trim().toLowerCase());
  const showOrganizationBlock = matchingAccountName || visibleOrganization.length > 0;

  useEffect(() => {
    if (mode !== "settings") {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT"
        || target?.tagName === "TEXTAREA"
        || target?.isContentEditable;
      if (
        event.key === "/"
        && !event.metaKey
        && !event.ctrlKey
        && !event.altKey
        && !isTyping
      ) {
        event.preventDefault();
        settingsSearchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode]);

  if (mode === "settings") {
    return (
      <>
        <SidebarHeader data-app-region="drag" sx={app.sidebarHeader}>
          <div {...sx(app.trafficLightRow)}>
            <div aria-hidden="true" {...sx(app.trafficLightSpacer)} />
            <div data-app-region="no-drag" {...sx(app.headerActions)}>
              <IconTooltip label="Search">
                <Button
                  aria-label="Search"
                  onClick={onOpenCommand}
                  size="icon-xs"
                  variant="ghost"
                >
                  <Search />
                </Button>
              </IconTooltip>
              <IconTooltip label="Toggle sidebar">
                <SidebarTrigger size="icon-xs" />
              </IconTooltip>
            </div>
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup sx={app.sidebarGroupTight}>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton onClick={onHome}>
                    <ArrowLeft />
                    <span>Back to Spaces</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
          <div {...sx(app.sidebarSearchPad)}>
            <div {...sx(app.searchWrap)}>
              <Search
                aria-hidden="true"
                {...sx(app.searchIcon)}
              />
              <SidebarInput
                aria-label="Search settings"
                ref={settingsSearchRef}
                onChange={(event) => setSettingsSearch(event.target.value)}
                placeholder="Search settings..."
                sx={app.searchInput}
                value={settingsSearch}
              />
              {settingsSearch ? (
                <IconTooltip label="Clear search">
                  <Button
                    aria-label="Clear search"
                    size="icon-3xs"
                    sx={app.searchClear}
                    variant="ghost"
                    onClick={() => {
                      setSettingsSearch("");
                      settingsSearchRef.current?.focus();
                    }}
                  >
                    <X />
                  </Button>
                </IconTooltip>
              ) : (
                <Kbd size="sm" sx={app.searchKbd}>
                  /
                </Kbd>
              )}
            </div>
          </div>
          <SidebarGroup sx={app.sidebarGroupFill}>
            {visiblePersonal.length > 0 || !hasSearch ? (
              <>
                <div {...sx(app.sectionHead)}>
                  <SidebarGroupLabel sx={app.sectionLabel}>
                    Personal
                  </SidebarGroupLabel>
                </div>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {visiblePersonal.map((item) => {
                      const Icon = item.icon;
                      return (
                        <SidebarMenuItem key={item.id}>
                          <SidebarMenuButton
                            isActive={settingsSection === item.id}
                            onClick={() => onSettingsSectionChange(item.id)}
                          >
                            <Icon />
                            <span>{item.label}</span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      );
                    })}
                  </SidebarMenu>
                </SidebarGroupContent>
              </>
            ) : null}
            {showOrganizationBlock ? (
              <>
                <div {...sx(app.sectionHead)}>
                  <SidebarGroupLabel sx={app.sectionLabel}>
                    Organization
                  </SidebarGroupLabel>
                </div>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {matchingAccountName ? (
                      <SidebarMenuItem>
                        <SidebarMenuButton
                          isActive={settingsSection === "overview"}
                          onClick={() => onSettingsSectionChange("overview")}
                        >
                          <User />
                          <span>{accountName}</span>
                        </SidebarMenuButton>
                        {!hasSearch || visibleOrganization.length > 0 ? (
                          <SidebarMenuSub>
                            {visibleOrganization.map((item) => {
                              const Icon = item.icon;
                              return (
                                <SidebarMenuSubItem key={item.id}>
                                  <SidebarMenuButton
                                    isActive={settingsSection === item.id}
                                    onClick={() => onSettingsSectionChange(item.id)}
                                  >
                                    <Icon />
                                    <span>{item.label}</span>
                                  </SidebarMenuButton>
                                </SidebarMenuSubItem>
                              );
                            })}
                          </SidebarMenuSub>
                        ) : null}
                      </SidebarMenuItem>
                    ) : (
                      visibleOrganization.map((item) => {
                        const Icon = item.icon;
                        return (
                          <SidebarMenuItem key={item.id}>
                            <SidebarMenuButton
                              isActive={settingsSection === item.id}
                              onClick={() => onSettingsSectionChange(item.id)}
                            >
                              <Icon />
                              <span>{item.label}</span>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        );
                      })
                    )}
                  </SidebarMenu>
                </SidebarGroupContent>
              </>
            ) : null}
            {hasSearch && visiblePersonal.length === 0 && !showOrganizationBlock ? (
              <Text size="sm" sx={app.mutedPad}>
                No matching settings.
              </Text>
            ) : null}
          </SidebarGroup>
        </SidebarContent>
      </>
    );
  }

  return (
    <>
      <SidebarHeader data-app-region="drag" sx={app.sidebarHeader}>
        <div {...sx(app.trafficLightRow)}>
          <div aria-hidden="true" {...sx(app.trafficLightSpacer)} />
          <div data-app-region="no-drag" {...sx(app.headerActions)}>
            <IconTooltip label="Search">
              <Button
                aria-label="Search"
                onClick={onOpenCommand}
                size="icon-xs"
                variant="ghost"
              >
                <Search />
              </Button>
            </IconTooltip>
            <IconTooltip label="Toggle sidebar">
              <SidebarTrigger size="icon-xs" />
            </IconTooltip>
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup sx={app.sidebarGroupPad}>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton onClick={onNewSpace} disabled={!canCreateSpace}>
                  <Plus />
                  <span>New Space</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton isActive={spacesActive} onClick={onHome} disabled={!canGoHome}>
                  <House />
                  <span>Spaces</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup sx={app.sidebarGroupFill}>
          <div {...sx(app.sectionHead)}>
            <SidebarGroupLabel sx={app.sectionLabel}>Spaces</SidebarGroupLabel>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label="Spaces options"
                    size="icon-2xs"
                    sx={app.iconButtonMuted}
                    variant="ghost"
                  />
                }
              >
                <MoreHorizontal {...sx(app.iconMuted)} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="right" sx={app.menuWidth}>
                <DropdownMenuGroup>
                  <DropdownMenuItem disabled={!canCreateSpace} onClick={onNewSpace}>
                    <Plus />
                    New Space
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Sort by</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={spacesSort}
                    onValueChange={(value) => {
                      if (value === "name-asc" || value === "name-desc") {
                        setSpacesSort(value);
                      }
                    }}
                  >
                    <DropdownMenuRadioItem closeOnClick value="name-asc">
                      Name (A–Z)
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem closeOnClick value="name-desc">
                      Name (Z–A)
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Show</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={spacesFilter}
                    onValueChange={(value) => {
                      if (value === "all" || value === "connected" || value === "disconnected") {
                        setSpacesFilter(value);
                      }
                    }}
                  >
                    <DropdownMenuRadioItem closeOnClick value="all">
                      All spaces
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem closeOnClick value="connected">
                      Connected
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem closeOnClick value="disconnected">
                      Not connected
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem disabled={!canGoHome} onClick={onHome}>
                    View all spaces
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <SidebarGroupContent sx={app.scrollPane}>
            <SidebarMenu>
              {filteredSpaces.length === 0 ? (
                <div {...sx(app.insetPad)}>
                  <Text size="sm" tone="muted">
                    {spacesFilter !== "all" ? "No matching spaces" : "No spaces yet"}
                  </Text>
                </div>
              ) : (
                filteredSpaces.map((space) => {
                  const active = space.id === currentFilespaceID;
                  const connected = connectedFilespaceIDs.includes(space.id);
                  return (
                    <SidebarMenuItem key={space.id}>
                      <SidebarMenuButton
                        isActive={active}
                        onClick={() => onFilespaceSelect(space.id)}
                      >
                        {active ? (
                          <div data-slot="sidebar-menu-button-two-line-content" {...sx(app.twoLine)}>
                            <div {...sx(app.twoLineTitleRow)}>
                              <span {...sx(app.truncate)}>{space.name}</span>
                              {connected ? (
                                <StatusDot aria-label="Connected" />
                              ) : null}
                            </div>
                            <span {...sx(app.meta)}>
                              {active ? folderStateLabel(folderStatus.state) : connected ? "Connected" : "Not connected"}
                            </span>
                          </div>
                        ) : (
                          <span {...sx(app.truncate)}>{space.name}</span>
                        )}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </>
  );
}

export type SpacesSidebarSort = "name-asc" | "name-desc";
export type SpacesSidebarFilter = "all" | "connected" | "disconnected";

export function sortSidebarSpaces(spaces: ProductFilespace[], sort: SpacesSidebarSort): ProductFilespace[] {
  const next = [...spaces];
  switch (sort) {
    case "name-asc":
      return next.sort((left, right) => left.name.localeCompare(right.name));
    case "name-desc":
      return next.sort((left, right) => right.name.localeCompare(left.name));
    default: {
      const _exhaustive: never = sort;
      return _exhaustive;
    }
  }
}
