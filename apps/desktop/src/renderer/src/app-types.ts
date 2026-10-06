import { IconCreditCard as CreditCard, IconDatabase as HardDrive, IconKeyboard as Keyboard, IconSettings as Settings, IconUser as User, IconUsers as Users } from "@tabler/icons-react";

import type {
  SupadriveFolderStatus,
  ProductFilespace,
  ProductSession,
  ProductWorkspace,
  UploadStatus,
} from "../../shared/product-types";
import { productFolderPath } from "../../shared/product-mappers";

export type ProductResources = {
  session: ProductSession;
  workspaces: ProductWorkspace[];
  currentWorkspaceID: string | null;
  filespaces: ProductFilespace[];
  currentFilespaceID: string | null;
  connectedFilespaceIDs: string[];
  folderStatus: SupadriveFolderStatus;
  uploadStatus: UploadStatus;
};

export type SettingsSection = "overview" | "account" | "preferences" | "filespace" | "keyboard" | "members" | "plan";

export type AppPage = "login" | "setup-workspace" | "setup-filespace" | "setup-dashboard" | "mounted" | "settings" | "spaces";

export const personalSettingsNavigation: Array<{
  id: Extract<SettingsSection, "preferences">;
  label: string;
  icon: typeof Settings;
}> = [
  { id: "preferences", label: "Preferences", icon: Settings },
];

export const organizationSettingsNavigation: Array<{
  id: Extract<SettingsSection, "account" | "members" | "plan" | "filespace" | "keyboard">;
  label: string;
  icon: typeof User;
}> = [
  { id: "account", label: "Account", icon: User },
  { id: "members", label: "Members", icon: Users },
  { id: "plan", label: "Plan", icon: CreditCard },
  { id: "filespace", label: "Spaces", icon: HardDrive },
  { id: "keyboard", label: "Keyboard", icon: Keyboard },
];

export const settingsNavigation = [...personalSettingsNavigation, ...organizationSettingsNavigation];

export function isSettingsSection(value: string): value is SettingsSection {
  return (
    value === "overview"
    || value === "account"
    || value === "preferences"
    || value === "filespace"
    || value === "keyboard"
    || value === "members"
    || value === "plan"
  );
}

export function normalizeSettingsSection(value: string): SettingsSection {
  if (value === "appearance") {
    return "preferences";
  }
  return isSettingsSection(value) ? value : "overview";
}

export type NavigationState = {
  entries: AppPage[];
  index: number;
};

export type PageContext = {
  hasAccountContext: boolean;
  workspace?: ProductWorkspace;
  filespace?: ProductFilespace;
  isMounted: boolean;
};

export const defaultFolderStatus: SupadriveFolderStatus = {
  path: productFolderPath(),
  state: "notPrepared",
  message: "Supadrive Folder is not connected yet.",
};
