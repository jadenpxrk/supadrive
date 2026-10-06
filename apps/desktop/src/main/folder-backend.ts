import type { BackendAppConfig } from "../shared/backend-types";
import type { SupadriveFolderStatus, SpaceFiles, UploadStatus } from "../shared/product-types";
import { MacOSSupadriveFolderBackend, type MacOSSupadriveFolderBackendOptions } from "./macos-folder-backend";
import {
  WindowsSupadriveFolderBackend,
  type WindowsSupadriveFolderBackendOptions,
  WindowsLocalFolderSimulatorBackend,
  type WindowsLocalFolderSimulatorBackendOptions,
} from "./windows-folder-backend";

export type FolderBackendPrepareOptions = {
  apiBaseURL?: string;
  sessionToken?: string;
  cacheSizeBytes?: number;
  cacheRootOverride?: string;
  // 0 or omitted = unlimited.
  downloadBytesPerSecond?: number;
  uploadBytesPerSecond?: number;
};

export type SupadriveFolderBackendKind = "macos-helper" | "windows-helper" | "windows-local-simulator";

export type SupadriveFolderBackend = {
  readonly kind: SupadriveFolderBackendKind;
  readonly folderRoot: string;
  prepare(config: BackendAppConfig, options?: FolderBackendPrepareOptions): Promise<SupadriveFolderStatus>;
  disconnect?(): Promise<SupadriveFolderStatus>;
  status(): Promise<SupadriveFolderStatus>;
  uploadStatus(): Promise<UploadStatus>;
  listSpaceFiles(): Promise<SpaceFiles>;
  pinnedPaths?(): Promise<string[]>;
  unpinAll?(): Promise<void>;
  dropCache?(): Promise<void>;
};

export type FolderBackendFactoryOptions = {
  platform?: NodeJS.Platform;
  macOS?: MacOSSupadriveFolderBackendOptions;
  windows?: WindowsSupadriveFolderBackendOptions & { useSimulator?: boolean; simulator?: WindowsLocalFolderSimulatorBackendOptions };
};

export function createSupadriveFolderBackend(
  repoRoot: string,
  dataRoot: string,
  options: FolderBackendFactoryOptions = {},
): SupadriveFolderBackend {
  if ((options.platform ?? process.platform) === "win32") {
    if (options.windows?.useSimulator) {
      return new WindowsLocalFolderSimulatorBackend(options.windows.simulator ?? options.windows);
    }
    return new WindowsSupadriveFolderBackend(repoRoot, {
      ...options.windows,
      dataRoot: options.windows?.dataRoot ?? dataRoot,
    });
  }
  return new MacOSSupadriveFolderBackend(repoRoot, dataRoot, options.macOS);
}
