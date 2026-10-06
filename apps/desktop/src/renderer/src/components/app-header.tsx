import {
  Avatar,
  AvatarFallback,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Text,
  sx,
} from "@supadrive/ui";
import { IconArrowLeft as ArrowLeft, IconArrowRight as ArrowRight, IconChevronDown as ChevronDown, IconSlash as Slash } from "@tabler/icons-react";
import { useState } from "react";

import type { AppPage, ProductResources, SettingsSection } from "../app-types";
import { settingsNavigation } from "../app-types";
import { accountDisplayName, accountInitials } from "../app-display";
import { app } from "../styles/app.stylex";
import { IconTooltip } from "./icon-tooltip";

export function AppHeader({
  resources,
  onSettings,
  onSignOut,
  onBack,
  onForward,
  canGoBack,
  canGoForward,
  activePage,
  settingsSection,
  showAccountMenu,
}: {
  resources: ProductResources;
  onSettings: () => void;
  onSignOut: () => void;
  onBack: () => void;
  onForward: () => void;
  canGoBack: boolean;
  canGoForward: boolean;
  activePage: AppPage;
  settingsSection: SettingsSection;
  showAccountMenu: boolean;
}) {
  const email = resources.session.account?.email ?? "";
  const initials = accountInitials(email);
  const displayName = accountDisplayName(email);
  const [accountOpen, setAccountOpen] = useState(false);
  const settingsLabel = settingsNavigation.find((item) => item.id === settingsSection)?.label;
  const title = activePage === "settings"
    ? null
    : activePage === "spaces"
      ? "Spaces"
      : resources.filespaces.find((item) => item.id === resources.currentFilespaceID)?.name
        ?? resources.filespaces[0]?.name
        ?? "Home";

  function closeAccountMenu() {
    setAccountOpen(false);
  }

  return (
    <div {...sx(app.headerRow)}>
      <div data-app-region="no-drag" {...sx(app.headerNav)}>
        <IconTooltip label="Back">
          <Button variant="ghost" size="icon-xs" onClick={onBack} disabled={!canGoBack} aria-label="Back">
            <ArrowLeft />
          </Button>
        </IconTooltip>
        <IconTooltip label="Forward">
          <Button variant="ghost" size="icon-xs" onClick={onForward} disabled={!canGoForward} aria-label="Forward">
            <ArrowRight />
          </Button>
        </IconTooltip>
      </div>
      {activePage === "settings" ? (
        <Breadcrumb data-app-region="no-drag" sx={app.breadcrumb}>
          <BreadcrumbList sx={app.breadcrumbList}>
            {settingsSection === "overview" || !settingsLabel ? (
              <BreadcrumbItem>
                <BreadcrumbPage>Settings</BreadcrumbPage>
              </BreadcrumbItem>
            ) : (
              <>
                <BreadcrumbItem>
                  <BreadcrumbLink
                    render={
                      <button type="button" onClick={onSettings} />
                    }
                  >
                    Settings
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator>
                  <Slash />
                </BreadcrumbSeparator>
                <BreadcrumbItem>
                  <BreadcrumbPage>{settingsLabel}</BreadcrumbPage>
                </BreadcrumbItem>
              </>
            )}
          </BreadcrumbList>
        </Breadcrumb>
      ) : (
        <Text size="sm" sx={app.headerTitle} truncate weight="medium">{title}</Text>
      )}
      {showAccountMenu && email ? (
        <Popover open={accountOpen} onOpenChange={setAccountOpen}>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                radius="full"
                aria-label="Account"
                data-app-region="no-drag"
                sx={app.accountTrigger}
              />
            }
          >
            <Avatar size="xs" sx={app.accountAvatar}>
              <AvatarFallback>{initials}</AvatarFallback>
            </Avatar>
            <ChevronDown {...sx(app.chevronMuted)} />
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={4}
            sx={app.menuWidth}
          >
            <div {...sx(app.accountMenuRow)}>
              <Avatar size="md" sx={app.accountAvatar}>
                <AvatarFallback>{initials}</AvatarFallback>
              </Avatar>
              <div {...sx(app.accountMenuCopy)}>
                <span {...sx(app.accountName)}>
                  {displayName}
                </span>
                <span {...sx(app.accountEmail)}>
                  {email}
                </span>
              </div>
            </div>
            <Button
              layout="full-start"
              size="provider"
              onClick={() => {
                closeAccountMenu();
                onSettings();
              }}
              variant="inline"
            >
              Settings
            </Button>
            <Button
              layout="full-start"
              size="provider"
              onClick={() => {
                closeAccountMenu();
                onSignOut();
              }}
              variant="inline"
            >
              Create a new account
            </Button>
            <Button
              layout="full-start"
              size="provider"
              onClick={() => {
                closeAccountMenu();
                onSignOut();
              }}
              variant="inline"
            >
              Log out
            </Button>
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}
