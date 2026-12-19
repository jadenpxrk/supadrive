import { describe, expect, it } from "vitest";

import { appConfigForFilespace, FORBIDDEN_PRODUCT_WORDS, mapCreatedFilespace, mapFilespace, mapFilespacesForCurrentConfig, mapFolderStatus, mapSpaceFiles, mapTeamState, mapUploadStatus, mapWorkspaceDirectory, mapWorkspaceInvite, parseBranchConflicts } from "./product-mappers";
import { emptyWorkspaceDirectory } from "./workspace-directory";

describe("product mappers", () => {
  it("maps backend team state into product words", () => {
    const mapped = mapTeamState({
      team: { id: "team-1", name: "Acme" },
      workspaces: [{ id: "workspace-1", teamID: "team-1", name: "Acme Workspace" }],
      fileSpaces: [{ id: "filespace-1", teamID: "team-1", workspaceID: "workspace-1", name: "Projects" }],
    });

    expect(mapped.workspaces).toEqual([{ id: "workspace-1", name: "Acme Workspace" }]);
    expect(mapped.filespaces).toEqual([{ id: "filespace-1", workspaceId: "workspace-1", name: "Projects" }]);
  });

  it("uses the app config filespace id after creation", () => {
    expect(mapCreatedFilespace({
      fileSpace: { id: "backend-row-1", teamID: "team-1", workspaceID: "workspace-1", name: "Projects" },
      appConfig: {
        accountEmail: "person@example.com",
        tenantID: "team-1",
        workspaceID: "workspace-1",
        workspace: "Acme Workspace",
        fileSpaceID: "config-filespace-1",
      },
    })).toEqual({ id: "config-filespace-1", workspaceId: "workspace-1", name: "Projects" });
  });

  it("keeps listed filespaces aligned with the selected app config filespace id", () => {
    expect(mapFilespacesForCurrentConfig(
      {
        team: { id: "team-1", name: "Acme" },
        workspaces: [{ id: "workspace-1", teamID: "team-1", name: "Acme Workspace" }],
        fileSpaces: [{ id: "backend-row-1", teamID: "team-1", workspaceID: "workspace-1", name: "Projects" }],
      },
      "backend-row-1",
      {
        accountEmail: "person@example.com",
        tenantID: "team-1",
        workspaceID: "workspace-1",
        workspace: "Acme Workspace",
        fileSpaceID: "config-filespace-1",
        fileSpace: "Projects",
        bucket: "supadrive-test",
        region: "us-east-1",
        controlKey: "tenants/team-1/workspace-1/filespace-1/control.json",
        priorityKey: "tenants/team-1/workspace-1/filespace-1/priority.json",
      },
    )).toEqual({
      filespaces: [{ id: "config-filespace-1", workspaceId: "workspace-1", name: "Projects" }],
      currentFilespaceID: "config-filespace-1",
    });
  });

  it("does not select a backend filespace without a local filespace config", () => {
    expect(mapFilespacesForCurrentConfig(
      {
        team: { id: "team-1", name: "Acme" },
        workspaces: [{ id: "workspace-1", teamID: "team-1", name: "Acme Workspace" }],
        fileSpaces: [{ id: "backend-row-1", teamID: "team-1", workspaceID: "workspace-1", name: "Projects" }],
      },
      "backend-row-1",
      {
        accountEmail: "person@example.com",
        tenantID: "team-1",
        workspaceID: "workspace-1",
        workspace: "Acme Workspace",
      },
    )).toEqual({
      filespaces: [{ id: "backend-row-1", workspaceId: "workspace-1", name: "Projects" }],
      currentFilespaceID: null,
    });
  });

  it("keeps the selected filespace when the local folder config is incomplete", () => {
    expect(mapFilespacesForCurrentConfig(
      {
        team: { id: "team-1", name: "Acme" },
        workspaces: [{ id: "workspace-1", teamID: "team-1", name: "Acme Workspace" }],
        fileSpaces: [{ id: "backend-row-1", teamID: "team-1", workspaceID: "workspace-1", name: "Projects" }],
      },
      "backend-row-1",
      {
        accountEmail: "person@example.com",
        tenantID: "team-1",
        workspaceID: "workspace-1",
        workspace: "Acme Workspace",
        fileSpaceID: "config-filespace-1",
        fileSpace: "Projects",
      },
    )).toEqual({
      filespaces: [{ id: "config-filespace-1", workspaceId: "workspace-1", name: "Projects" }],
      currentFilespaceID: "config-filespace-1",
    });
  });

  it("finds fresh app config for a stale local filespace selection", () => {
    const appConfig = {
      accountEmail: "person@example.com",
      tenantID: "team-1",
      workspaceID: "workspace-1",
      workspace: "Acme Workspace",
      fileSpaceID: "filespace-1",
      fileSpace: "Projects",
      bucket: "supadrive-test",
      region: "us-east-1",
      controlKey: "tenants/team-1/workspace-1/filespace-1/control.json",
      priorityKey: "tenants/team-1/workspace-1/filespace-1/priority.json",
    };

    expect(appConfigForFilespace(
      {
        team: { id: "team-1", name: "Acme" },
        workspaces: [{ id: "workspace-1", teamID: "team-1", name: "Acme Workspace" }],
        fileSpaces: [{ id: "filespace-1", teamID: "team-1", workspaceID: "workspace-1", name: "Projects", appConfig }],
      },
      "filespace-1",
      {
        accountEmail: "person@example.com",
        tenantID: "team-1",
        workspaceID: "workspace-1",
        workspace: "Acme Workspace",
        fileSpaceID: "filespace-1",
        fileSpace: "Projects",
      },
    )).toEqual(appConfig);
  });

  it("does not show a local filespace config that is missing from account state", () => {
    expect(mapFilespacesForCurrentConfig(
      {
        team: { id: "team-1", name: "Acme" },
        workspaces: [{ id: "workspace-1", teamID: "team-1", name: "Acme Workspace" }],
        fileSpaces: [{ id: "filespace-1", teamID: "team-1", workspaceID: "workspace-1", name: "Projects" }],
      },
      "stale-filespace",
      {
        accountEmail: "person@example.com",
        tenantID: "team-1",
        workspaceID: "workspace-1",
        workspace: "Acme Workspace",
        fileSpaceID: "stale-filespace",
        fileSpace: "Supadrive Media Test",
        bucket: "supadrive-test",
        region: "us-east-1",
        controlKey: "tenants/team-1/workspace-1/stale/control.json",
        priorityKey: "tenants/team-1/workspace-1/stale/priority.json",
      },
    )).toEqual({
      filespaces: [{ id: "filespace-1", workspaceId: "workspace-1", name: "Projects" }],
      currentFilespaceID: null,
    });
  });

  it("does not recover a missing filespace config by matching the old name", () => {
    expect(appConfigForFilespace(
      {
        team: { id: "team-1", name: "Acme" },
        workspaces: [{ id: "workspace-1", teamID: "team-1", name: "Acme Workspace" }],
        fileSpaces: [{ id: "filespace-1", teamID: "team-1", workspaceID: "workspace-1", name: "Supadrive Media Test" }],
      },
      "stale-filespace",
      {
        accountEmail: "person@example.com",
        tenantID: "team-1",
        workspaceID: "workspace-1",
        workspace: "Acme Workspace",
        fileSpaceID: "stale-filespace",
        fileSpace: "Supadrive Media Test",
      },
    )).toBeNull();
  });

  it("keeps the current config when account state has the selected filespace without app config", () => {
    const currentConfig = {
      accountEmail: "person@example.com",
      tenantID: "team-1",
      workspaceID: "workspace-1",
      workspace: "Acme Workspace",
      fileSpaceID: "filespace-1",
      fileSpace: "Projects",
    };

    expect(appConfigForFilespace(
      {
        team: { id: "team-1", name: "Acme" },
        workspaces: [{ id: "workspace-1", teamID: "team-1", name: "Acme Workspace" }],
        fileSpaces: [{ id: "filespace-1", teamID: "team-1", workspaceID: "workspace-1", name: "Projects" }],
      },
      "filespace-1",
      currentConfig,
    )).toBe(currentConfig);
  });

  it("does not expose backend words in normal product DTOs", () => {
    const productText = JSON.stringify({
      folder: mapFolderStatus({ mounted: false, permissionNeeded: true }),
      uploads: mapUploadStatus({ pendingCount: 1, uploadedBytes: 50, totalBytes: 100 }),
    }).toLowerCase();

    for (const word of FORBIDDEN_PRODUCT_WORDS) {
      expect(productText).not.toContain(word);
    }
  });

  it("keeps Supadrive Folder error messages visible", () => {
    expect(mapFolderStatus({ mounted: false, error: "Supadrive Folder is not enabled in macOS." })).toEqual({
      path: "/Volumes/Supadrive",
      state: "error",
      message: "Supadrive Folder is not enabled in macOS.",
    });
  });

  it("prefers needsPermission over a leftover mounted path", () => {
    expect(mapFolderStatus({ mounted: true, permissionNeeded: true, path: "/Volumes/Projects" })).toEqual({
      path: "/Volumes/Projects",
      state: "needsPermission",
      message: "Enable Supadrive Folder in macOS to continue.",
    });
  });

  it("maps namespace files into space file rows", () => {
    expect(
      mapSpaceFiles({
        files: [
          { path: "/docs/Resume.pdf", logicalSizeBytes: 116869, type: "application/pdf" },
          { path: "notes.txt", logicalSizeBytes: 12 },
          { path: "" },
        ],
      }),
    ).toEqual({
      files: [
        {
          id: "/docs/Resume.pdf",
          name: "Resume.pdf",
          path: "/docs/Resume.pdf",
          sizeBytes: 116869,
          contentType: "application/pdf",
        },
        {
          id: "/notes.txt",
          name: "notes.txt",
          path: "/notes.txt",
          sizeBytes: 12,
        },
      ],
    });
  });

  it("maps a team directory and pending invite", () => {
    const directory = {
      team: { id: "team-1", name: "Studio", plan: "Supadrive Starter", quotaBytes: 200_000_000_000 },
      currentUserID: "owner-1",
      currentUserRole: "owner" as const,
      usage: {
        plan: "Supadrive Starter",
        planID: "starter" as const,
        planName: "Supadrive Starter",
        memberCount: 2,
        maxMembers: 10,
        usedBytes: 1,
        includedBytes: 200_000_000_000,
        quotaBytes: 200_000_000_000,
        maxBytes: 1_000_000_000_000,
      },
      members: [{
        userID: "owner-1",
        email: "owner@example.com",
        role: "owner" as const,
        createdAt: "2026-01-01T00:00:00.000Z",
        access: [{ fileSpaceID: "space-1", fileSpaceName: "Editorial", access: "write" as const }],
      }],
      invites: [{
        id: "invite-1",
        teamID: "team-1",
        teamName: "Studio",
        email: "pending@example.com",
        role: "member" as const,
        defaultAccess: "write" as const,
        invitedByUserID: "owner-1",
        expiresAt: "2026-01-15T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        status: "pending" as const,
      }],
    };
    expect(mapWorkspaceDirectory(null)).toEqual(emptyWorkspaceDirectory);
    expect(mapWorkspaceDirectory(directory)).toEqual({
      teamID: "team-1",
      teamName: "Studio",
      currentUserID: "owner-1",
      currentUserRole: "owner",
      usage: directory.usage,
      members: directory.members,
      invites: directory.invites,
    });
    expect(mapWorkspaceInvite(directory.invites[0]!)).toEqual({
      id: "invite-1",
      teamID: "team-1",
      teamName: "Studio",
      email: "pending@example.com",
      role: "member",
      defaultAccess: "write",
      expiresAt: "2026-01-15T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      status: "pending",
    });
  });

  it("maps optional filespace encryption and case-sensitivity fields", () => {
    expect(mapFilespace({
      id: "space-1",
      teamID: "team-1",
      workspaceID: "ws-1",
      name: "Vault",
      caseSensitive: true,
      encryptionMode: "managed_kms",
      kmsKeyArn: "arn:aws:kms:us-east-1:123:key/abc",
    })).toEqual({
      id: "space-1",
      workspaceId: "ws-1",
      name: "Vault",
      caseSensitive: true,
      encryptionMode: "managed_kms",
      kmsKeyArn: "arn:aws:kms:us-east-1:123:key/abc",
    });
  });

  it("parses structured branch conflict lists from 409 error messages", () => {
    const error = new Error(
      'Supadrive account request failed (409): {"error":"branch conflict","conflicts":[{"path":"/a.txt","itemID":"item-1","reason":"modified on both branches"}]}',
    );
    expect(parseBranchConflicts(error)).toEqual([
      { path: "/a.txt", itemID: "item-1", reason: "modified on both branches" },
    ]);
    expect(parseBranchConflicts(new Error("network failure"))).toEqual([]);
  });
});
