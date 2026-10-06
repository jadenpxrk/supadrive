import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { BackendAppConfig, BackendCreateTeamResponse, BackendLoginResponse } from "../shared/backend-types";
import type { KeychainStore } from "./keychain-store";

const accountSessionService = "com.supadrive.account-session";
const objectStorageService = "com.supadrive.object-storage";
const appConfigSecretFields = ["bucket", "region", "endpointURL", "controlKey", "priorityKey", "objectPrefix"] as const;

type AppConfigSecretField = (typeof appConfigSecretFields)[number];
type RedactedBackendAppConfig = Omit<BackendAppConfig, AppConfigSecretField>;

export type StoredDesktopSession = {
  accountEmail: string;
  userID: string;
  sessionToken: string | null;
  sessionExpiresAt: string | null;
  teamID: string | null;
  workspaceID: string | null;
  filespaceID: string | null;
  autoConnectFilespaceIDs: string[];
  appConfig: BackendAppConfig | null;
  firstLocalFileName: string | null;
};

type StoredDesktopSessionDisk = Omit<StoredDesktopSession, "sessionToken" | "sessionExpiresAt" | "appConfig"> & {
  appConfig: RedactedBackendAppConfig | null;
};

const emptySession: StoredDesktopSession = {
  accountEmail: "",
  userID: "",
  sessionToken: null,
  sessionExpiresAt: null,
  teamID: null,
  workspaceID: null,
  filespaceID: null,
  autoConnectFilespaceIDs: [],
  appConfig: null,
  firstLocalFileName: null,
};

const emptyDiskSession: StoredDesktopSessionDisk = {
  accountEmail: "",
  userID: "",
  teamID: null,
  workspaceID: null,
  filespaceID: null,
  autoConnectFilespaceIDs: [],
  appConfig: null,
  firstLocalFileName: null,
};

export class SessionStore {
  private session: StoredDesktopSession = emptySession;

  constructor(
    private readonly userDataPath: string,
    private readonly deviceID: string,
    private readonly keychain: KeychainStore,
  ) {}

  async load(): Promise<StoredDesktopSession> {
    let rawSession: Partial<StoredDesktopSession> | null = null;
    try {
      const raw = await readFile(this.path(), "utf8");
      rawSession = JSON.parse(raw) as Partial<StoredDesktopSession>;
    } catch {
      this.session = emptySession;
      return this.session;
    }
    await this.migrateLegacySecrets(rawSession);
    this.session = await this.hydrate(this.diskSessionFrom(rawSession));
    // Connected Spaces do not survive quit, crash, or reinstall. Remount only
    // after the user connects again in this process.
    this.session = { ...this.session, autoConnectFilespaceIDs: [] };
    await this.writeDisk(this.session);
    return this.session;
  }

  get(): StoredDesktopSession {
    return this.session;
  }

  async save(session: StoredDesktopSession): Promise<StoredDesktopSession> {
    await this.persistSecrets(session);
    this.session = session;
    await this.writeDisk(session);
    return this.session;
  }

  private async writeDisk(session: StoredDesktopSession): Promise<void> {
    await mkdir(dirname(this.path()), { recursive: true });
    await writeFile(this.path(), JSON.stringify(redactDiskSession(session), null, 2), { mode: 0o600 });
  }

  async setPendingUser(user: { id: string; email: string }): Promise<StoredDesktopSession> {
    return this.save({
      ...this.session,
      accountEmail: user.email,
      userID: user.id,
    });
  }

  async setLogin(response: BackendLoginResponse): Promise<StoredDesktopSession> {
    const currentAppConfig = this.session.appConfig;
    const first = currentAppConfig
      ? response.teams.find((candidate) =>
          candidate.team.id === currentAppConfig.tenantID &&
          candidate.workspace.id === currentAppConfig.workspaceID
        ) ?? response.teams[0]
      : response.teams[0];
    const restoredAppConfig = first?.appConfig ?? null;
    const appConfig = currentAppConfig?.fileSpaceID &&
      restoredAppConfig &&
      !restoredAppConfig.fileSpaceID &&
      currentAppConfig.tenantID === restoredAppConfig.tenantID &&
      currentAppConfig.workspaceID === restoredAppConfig.workspaceID
      ? { ...currentAppConfig, deviceID: restoredAppConfig.deviceID ?? this.deviceID }
      : restoredAppConfig;
    return this.save({
      accountEmail: response.user.email,
      userID: response.user.id,
      sessionToken: response.sessionToken ?? null,
      sessionExpiresAt: response.sessionExpiresAt ?? null,
      teamID: first?.team.id ?? null,
      workspaceID: first?.workspace.id ?? null,
      filespaceID: appConfig?.fileSpaceID ?? null,
      autoConnectFilespaceIDs: this.session.userID === response.user.id
        ? this.session.autoConnectFilespaceIDs
        : [],
      appConfig,
      firstLocalFileName: this.session.firstLocalFileName,
    });
  }

  async setCreatedWorkspace(ownerUserID: string, response: BackendCreateTeamResponse): Promise<StoredDesktopSession> {
    return this.save({
      accountEmail: response.appConfig.accountEmail,
      userID: ownerUserID,
      sessionToken: response.sessionToken ?? null,
      sessionExpiresAt: response.sessionExpiresAt ?? null,
      teamID: response.team.id,
      workspaceID: response.workspace.id,
      filespaceID: null,
      autoConnectFilespaceIDs: [],
      appConfig: response.appConfig,
      firstLocalFileName: null,
    });
  }

  async setFilespace(filespaceID: string, appConfig: BackendAppConfig): Promise<StoredDesktopSession> {
    const resolvedFilespaceID = appConfig.fileSpaceID ?? filespaceID;
    return this.save({
      ...this.session,
      teamID: appConfig.tenantID,
      workspaceID: appConfig.workspaceID,
      filespaceID: resolvedFilespaceID,
      autoConnectFilespaceIDs: this.session.autoConnectFilespaceIDs,
      appConfig,
    });
  }

  async setAutoConnectFilespace(filespaceID: string): Promise<StoredDesktopSession> {
    return this.save({
      ...this.session,
      autoConnectFilespaceIDs: this.session.autoConnectFilespaceIDs.includes(filespaceID)
        ? this.session.autoConnectFilespaceIDs
        : [...this.session.autoConnectFilespaceIDs, filespaceID],
    });
  }

  async removeAutoConnectFilespace(filespaceID: string): Promise<StoredDesktopSession> {
    return this.save({
      ...this.session,
      autoConnectFilespaceIDs: this.session.autoConnectFilespaceIDs.filter((candidate) => candidate !== filespaceID),
    });
  }

  async clearFilespace(filespaceID: string): Promise<StoredDesktopSession> {
    const clearingCurrent = this.session.filespaceID === filespaceID;
    const appConfig = this.session.appConfig;
    return this.save({
      ...this.session,
      filespaceID: clearingCurrent ? null : this.session.filespaceID,
      autoConnectFilespaceIDs: this.session.autoConnectFilespaceIDs.filter((candidate) => candidate !== filespaceID),
      appConfig: clearingCurrent && appConfig
        ? { ...appConfig, fileSpaceID: undefined, fileSpace: undefined }
        : appConfig,
    });
  }

  async clearAutoConnectFilespaces(): Promise<StoredDesktopSession> {
    if (this.session.autoConnectFilespaceIDs.length === 0) {
      return this.session;
    }
    return this.save({
      ...this.session,
      autoConnectFilespaceIDs: [],
    });
  }

  async setFirstLocalFile(name: string): Promise<StoredDesktopSession> {
    return this.save({
      ...this.session,
      firstLocalFileName: name,
    });
  }

  async clear(): Promise<StoredDesktopSession> {
    if (this.session.appConfig) {
      await this.deleteAppConfigSecrets(this.session.appConfig);
    }
    return this.save(emptySession);
  }

  private path(): string {
    return join(this.userDataPath, "DesktopSession.json");
  }

  private diskSessionFrom(raw: Partial<StoredDesktopSession> & { autoConnectFilespaceID?: string | null }): StoredDesktopSessionDisk {
    const { autoConnectFilespaceID, ...current } = raw;
    return {
      ...emptyDiskSession,
      ...current,
      autoConnectFilespaceIDs: Array.isArray(current.autoConnectFilespaceIDs)
        ? current.autoConnectFilespaceIDs
        : autoConnectFilespaceID
          ? [autoConnectFilespaceID]
          : [],
      appConfig: redactAppConfig(raw.appConfig ?? null),
    };
  }

  private async hydrate(disk: StoredDesktopSessionDisk): Promise<StoredDesktopSession> {
    const sessionToken = await this.keychain.get(accountSessionService, account(this.deviceID, "sessionToken"));
    const sessionExpiresAt = await this.keychain.get(accountSessionService, account(this.deviceID, "sessionExpiresAt"));
    const appConfig = await this.hydrateAppConfig(disk.appConfig);
    return {
      ...emptySession,
      ...disk,
      sessionToken,
      sessionExpiresAt,
      appConfig,
    };
  }

  private async hydrateAppConfig(appConfig: RedactedBackendAppConfig | null): Promise<BackendAppConfig | null> {
    if (!appConfig) {
      return null;
    }
    const deviceID = appConfig.deviceID ?? this.deviceID;
    const hydrated: BackendAppConfig = { ...appConfig };
    for (const field of appConfigSecretFields) {
      const value = await this.keychain.get(objectStorageService, account(deviceID, field));
      if (value) {
        hydrated[field] = value;
      }
    }
    return hydrated;
  }

  private async migrateLegacySecrets(raw: Partial<StoredDesktopSession>): Promise<void> {
    if (raw.sessionToken) {
      await this.keychain.set(accountSessionService, account(this.deviceID, "sessionToken"), raw.sessionToken);
    }
    if (raw.sessionExpiresAt) {
      await this.keychain.set(accountSessionService, account(this.deviceID, "sessionExpiresAt"), raw.sessionExpiresAt);
    }
    if (raw.appConfig) {
      await this.persistAppConfigSecrets(raw.appConfig);
    }
  }

  private async persistSecrets(session: StoredDesktopSession): Promise<void> {
    await this.persistOptionalSecret(accountSessionService, account(this.deviceID, "sessionToken"), session.sessionToken);
    await this.persistOptionalSecret(accountSessionService, account(this.deviceID, "sessionExpiresAt"), session.sessionExpiresAt);
    if (session.appConfig) {
      await this.persistAppConfigSecrets(session.appConfig);
    }
  }

  private async persistAppConfigSecrets(appConfig: BackendAppConfig): Promise<void> {
    const deviceID = appConfig.deviceID ?? this.deviceID;
    for (const field of appConfigSecretFields) {
      await this.persistOptionalSecret(objectStorageService, account(deviceID, field), appConfig[field] ?? null);
    }
  }

  private async deleteAppConfigSecrets(appConfig: BackendAppConfig): Promise<void> {
    const deviceID = appConfig.deviceID ?? this.deviceID;
    for (const field of appConfigSecretFields) {
      await this.keychain.delete(objectStorageService, account(deviceID, field));
    }
  }

  private async persistOptionalSecret(service: string, accountName: string, value: string | null | undefined): Promise<void> {
    if (value) {
      await this.keychain.set(service, accountName, value);
    } else {
      await this.keychain.delete(service, accountName);
    }
  }
}

function account(deviceID: string, field: string): string {
  return `${deviceID}.${field}`;
}

function redactDiskSession(session: StoredDesktopSession): StoredDesktopSessionDisk {
  return {
    accountEmail: session.accountEmail,
    userID: session.userID,
    teamID: session.teamID,
    workspaceID: session.workspaceID,
    filespaceID: session.filespaceID,
    autoConnectFilespaceIDs: session.autoConnectFilespaceIDs,
    appConfig: redactAppConfig(session.appConfig),
    firstLocalFileName: session.firstLocalFileName,
  };
}

function redactAppConfig(appConfig: BackendAppConfig | null): RedactedBackendAppConfig | null {
  if (!appConfig) {
    return null;
  }
  const {
    bucket: _bucket,
    region: _region,
    endpointURL: _endpointURL,
    controlKey: _controlKey,
    priorityKey: _priorityKey,
    objectPrefix: _objectPrefix,
    ...redacted
  } = appConfig;
  return redacted;
}
