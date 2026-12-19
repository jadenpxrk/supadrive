import { z } from "zod";

const maximumIDLength = 512;
const maximumNameLength = 255;
const maximumGoogleIDTokenLength = 16 * 1024;
const deviceIDSchema = z.string().trim().min(1).max(maximumIDLength);

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const idSchema = z.string().min(1).max(maximumIDLength);

export const userSchema = z.object({
  id: idSchema,
  email: emailSchema,
  name: z.string().max(maximumNameLength).optional(),
  createdAt: z.string(),
});

export const teamSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(maximumNameLength),
  plan: z.string().min(1),
  quotaBytes: z.number().int().nonnegative(),
  createdAt: z.string(),
});

export const workspaceSchema = z.object({
  id: idSchema,
  teamID: idSchema,
  name: z.string().min(1).max(maximumNameLength),
  createdAt: z.string(),
});

export const fileSpaceDeletionPhrase = "delete space";
export const fileSpaceDeletionDelayDays = 7;

export const encryptionModeSchema = z.enum(["none", "managed_kms", "client_e2ee"]);
export const storageClassSchema = z.enum(["multi-zone", "high-performance"]);

export const fileSpaceSchema = z.object({
  id: idSchema,
  teamID: idSchema,
  workspaceID: idSchema,
  name: z.string().min(1).max(maximumNameLength),
  caseSensitive: z.boolean().optional(),
  encryptionMode: encryptionModeSchema.optional(),
  kmsKeyArn: z.string().min(1).max(512).nullable().optional(),
  dekVersion: z.number().int().positive().optional(),
  storageClass: storageClassSchema.optional(),
  region: z.string().min(1).max(64).nullable().optional(),
  createdBy: idSchema.optional(),
  createdAt: z.string(),
  purgeAt: z.string().optional(),
});

export const fileSpaceEncryptionResponseSchema = z.object({
  fileSpaceID: idSchema,
  encryptionMode: encryptionModeSchema,
  kmsKeyArn: z.string().nullable(),
  dekVersion: z.number().int().positive(),
});

export const scheduleFileSpaceDeletionSchema = z.object({
  confirmationPhrase: z.literal(fileSpaceDeletionPhrase),
  code: z.string().trim().regex(/^\d{6}$/),
});

export const appConfigSchema = z.object({
  accountEmail: emailSchema,
  tenantID: idSchema,
  workspaceID: idSchema,
  workspace: z.string().min(1).max(maximumNameLength),
  fileSpaceID: idSchema.optional(),
  fileSpace: z.string().max(maximumNameLength).optional(),
  deviceID: deviceIDSchema.optional(),
  bucket: z.string().min(1).optional(),
  region: z.string().min(1).optional(),
  endpointURL: z.string().optional(),
  controlKey: z.string().min(1).optional(),
  priorityKey: z.string().min(1).optional(),
  objectPrefix: z.string().min(1).optional(),
});

export const fileSpaceWithAppConfigSchema = fileSpaceSchema.extend({
  appConfig: appConfigSchema,
});

export const requestLoginCodeSchema = z.object({
  email: emailSchema,
});

export const verifyLoginCodeSchema = z.object({
  email: emailSchema,
  code: z.string().trim().regex(/^\d{6}$/),
  deviceID: deviceIDSchema,
});

export const googleLoginSchema = z.object({
  idToken: z.string().trim().min(1).max(maximumGoogleIDTokenLength),
  deviceID: deviceIDSchema,
});

export const restoreSessionSchema = z.object({
  deviceID: deviceIDSchema,
});

export const createTeamSchema = z.object({
  name: z.string().trim().min(1).max(maximumNameLength),
  workspace: z.string().trim().min(1).max(maximumNameLength).optional(),
  deviceID: deviceIDSchema,
});

export const createFileSpaceSchema = z.object({
  name: z.string().trim().min(1).max(maximumNameLength),
  deviceID: deviceIDSchema,
  caseSensitive: z.boolean().optional(),
  encryptionMode: encryptionModeSchema.default("none"),
  kmsKeyArn: z.string().trim().min(1).max(512).optional(),
  storageClass: storageClassSchema.optional(),
  region: z.string().trim().min(1).max(64).optional(),
});

export const rotateFileSpaceEncryptionKeySchema = z.object({
  kmsKeyArn: z.string().trim().min(1).max(512).optional(),
});

export const teamRoleSchema = z.enum(["owner", "member"]);
export const fileSpaceAccessSchema = z.enum(["none", "read", "write"]);
export const grantedFileSpaceAccessSchema = z.enum(["read", "write"]);

export const createTeamInviteSchema = z.object({
  email: emailSchema,
  defaultAccess: grantedFileSpaceAccessSchema.optional(),
});

export const updateMemberRoleSchema = z.object({
  role: teamRoleSchema,
});

export const setFileSpaceGrantSchema = z.object({
  userID: idSchema,
  access: fileSpaceAccessSchema,
});

export const teamInviteSchema = z.object({
  id: idSchema,
  teamID: idSchema,
  teamName: z.string().min(1).max(maximumNameLength),
  email: emailSchema,
  role: teamRoleSchema,
  defaultAccess: grantedFileSpaceAccessSchema,
  invitedByUserID: idSchema,
  expiresAt: z.string(),
  acceptedAt: z.string().optional(),
  createdAt: z.string(),
  status: z.enum(["pending", "expired", "accepted"]),
});

export const teamMemberSchema = z.object({
  userID: idSchema,
  email: emailSchema,
  name: z.string().max(maximumNameLength).optional(),
  role: teamRoleSchema,
  createdAt: z.string(),
  access: z.array(z.object({
    fileSpaceID: idSchema,
    fileSpaceName: z.string().min(1).max(maximumNameLength),
    access: fileSpaceAccessSchema,
  })),
});

export const teamUsageSchema = z.object({
  plan: z.string().min(1),
  planID: z.enum(["starter", "business"]),
  planName: z.string().min(1),
  memberCount: z.number().int().nonnegative(),
  maxMembers: z.number().int().positive(),
  usedBytes: z.number().int().nonnegative(),
  includedBytes: z.number().int().nonnegative(),
  quotaBytes: z.number().int().nonnegative(),
  maxBytes: z.number().int().nonnegative(),
});

export const teamDirectorySchema = z.object({
  team: teamSchema,
  currentUserID: idSchema,
  currentUserRole: teamRoleSchema,
  usage: teamUsageSchema,
  members: z.array(teamMemberSchema),
  invites: z.array(teamInviteSchema),
});

export const loginCodeResultSchema = z.object({
  email: emailSchema,
  expiresAt: z.string(),
  devCode: z.string().optional(),
});

export const loginResponseSchema = z.object({
  user: userSchema,
  teams: z.array(z.object({
    team: teamSchema,
    workspace: workspaceSchema,
    appConfig: appConfigSchema,
  })),
  sessionToken: z.string().optional(),
  sessionExpiresAt: z.string().optional(),
});

export const createTeamResponseSchema = z.object({
  team: teamSchema,
  workspace: workspaceSchema,
  appConfig: appConfigSchema,
  sessionToken: z.string().optional(),
  sessionExpiresAt: z.string().optional(),
});

export const teamStateSchema = z.object({
  team: teamSchema,
  workspaces: z.array(workspaceSchema),
  fileSpaces: z.array(fileSpaceWithAppConfigSchema),
});

export const createFileSpaceResponseSchema = z.object({
  fileSpace: fileSpaceSchema,
  appConfig: appConfigSchema,
});

export type User = z.infer<typeof userSchema>;
export type Team = z.infer<typeof teamSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type FileSpace = z.infer<typeof fileSpaceSchema>;
export type EncryptionMode = z.infer<typeof encryptionModeSchema>;
export type StorageClass = z.infer<typeof storageClassSchema>;
export type FileSpaceEncryptionResponse = z.infer<typeof fileSpaceEncryptionResponseSchema>;
export type ScheduleFileSpaceDeletion = z.infer<typeof scheduleFileSpaceDeletionSchema>;
export type FileSpaceWithAppConfig = z.infer<typeof fileSpaceWithAppConfigSchema>;
export type AppConfig = z.infer<typeof appConfigSchema>;
export type LoginResponse = z.infer<typeof loginResponseSchema>;
export type CreateTeamResponse = z.infer<typeof createTeamResponseSchema>;
export type TeamState = z.infer<typeof teamStateSchema>;
export type CreateFileSpaceResponse = z.infer<typeof createFileSpaceResponseSchema>;
export type TeamRole = z.infer<typeof teamRoleSchema>;
export type FileSpaceAccess = z.infer<typeof fileSpaceAccessSchema>;
export type GrantedFileSpaceAccess = z.infer<typeof grantedFileSpaceAccessSchema>;
export type TeamInvite = z.infer<typeof teamInviteSchema>;
export type TeamMember = z.infer<typeof teamMemberSchema>;
export type TeamUsage = z.infer<typeof teamUsageSchema>;
export type TeamDirectory = z.infer<typeof teamDirectorySchema>;
