import type { BackendAppConfig } from "../shared/backend-types";

export function hostedStorageGrantArgs(config: BackendAppConfig, apiBaseURL: string | undefined): string[] {
  const normalizedBaseURL = normalizeHostedApiBaseURL(apiBaseURL);
  if (!normalizedBaseURL) {
    return [];
  }
  if (!config.tenantID || !config.workspaceID || !config.fileSpaceID || !config.deviceID || !config.objectPrefix) {
    return [];
  }
  return [
    "--api-base-url",
    normalizedBaseURL,
    "--team-id",
    config.tenantID,
    "--workspace-id",
    config.workspaceID,
    "--file-space-id",
    config.fileSpaceID,
  ];
}

export function hasHostedStorageGrantConfig(config: BackendAppConfig, apiBaseURL: string | undefined): boolean {
  if (!normalizeHostedApiBaseURL(apiBaseURL)) {
    return true;
  }
  return hostedStorageGrantArgs(config, apiBaseURL).length > 0;
}

function normalizeHostedApiBaseURL(apiBaseURL: string | undefined): string | undefined {
  return apiBaseURL?.replace(/\/+$/, "");
}
