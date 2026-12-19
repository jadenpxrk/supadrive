import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";

import { BranchConflictError, FileSpaceConflictError } from "../store/file-space-store.js";

export function jsonError(context: Context, error: unknown): Response {
  if (error instanceof ZodError) {
    return respond(context, { error: "invalid request", issues: error.issues }, 400);
  }
  if (error instanceof BranchConflictError) {
    return respond(context, {
      error: "branch conflict",
      conflicts: error.conflicts,
    }, 409);
  }
  if (error instanceof FileSpaceConflictError) {
    return respond(context, {
      error: "version conflict",
      code: error.currentVersion === undefined ? "revision_conflict" : "version_conflict",
      currentRevision: error.currentRevision,
      ...(error.currentVersion === undefined ? {} : { currentVersion: error.currentVersion }),
    }, 409);
  }
  const message = error instanceof Error ? error.message : "request failed";
  if (message.includes("delete space to confirm") || message.includes("requires a managed_kms filespace")) {
    return respond(context, { error: message }, 400);
  }
  if (message.includes("not found")) {
    return respond(context, { error: "resource not found", code: message.includes("item") ? "item_not_found" : "resource_not_found" }, 404);
  }
  if (message.includes("expired") || message.includes("invalid sign-in code")) {
    return respond(context, { error: "authentication failed" }, 401);
  }
  if (message.includes("not configured")) {
    return respond(context, { error: "service not configured" }, 501);
  }
  if (message.includes("email delivery failed")) {
    return respond(context, { error: "email delivery failed" }, 502);
  }
  if (message.includes("invalid path")) {
    return respond(context, { error: message, code: "invalid_path" }, 400);
  }
  if (message.includes("bucket validation failed")) {
    return respond(context, { error: message, code: "bucket_validation_failed" }, 400);
  }
  if (message.includes("already exists") || message.includes("idempotency key already used")) {
    return respond(context, { error: message, code: message.includes("idempotency") ? "idempotency_mismatch" : "filename_collision" }, 409);
  }
  if (
    message.includes("cannot replace non-directory with directory")
    || message.includes("cannot replace directory with non-directory")
    || message.includes("cannot overwrite directory")
    || message.includes("path is not a directory")
    || message.includes("item is not a file")
  ) {
    return respond(context, { error: message, code: "type_mismatch" }, 409);
  }
  if (message.includes("uploaded object size mismatch") || message.includes("uploaded object version is unavailable") || message.includes("folder is not empty")) {
    return respond(context, { error: message === "folder is not empty" ? "directory not empty" : message, code: message === "folder is not empty" ? "directory_not_empty" : "uploaded_object_mismatch" }, 409);
  }
  if (message.includes("upload chunk is invalid")) {
    return respond(context, { error: message, code: "invalid_chunk_request" }, 409);
  }
  if (message.includes("upload is missing chunks")) {
    return respond(context, { error: message, code: "upload_incomplete" }, 409);
  }
  if (message.includes("cannot move into its descendant") || message.includes("cannot contain itself")) {
    return respond(context, { error: "invalid item hierarchy", code: "invalid_item_hierarchy" }, 409);
  }
  if (message.includes("cannot delete main branch") || message.includes("cannot land main branch")) {
    return respond(context, { error: message, code: "invalid_branch_operation" }, 400);
  }
  if (message.includes("branch has active child branches")) {
    return respond(context, { error: message, code: "branch_has_children" }, 409);
  }
  if (message.includes("not ready") || message.includes("control manifest changed") || message.includes("cannot be fenced")) {
    return respond(context, { error: "filespace migration is not ready", code: "not_ready" }, 503);
  }
  if (message.includes("not authorized")) {
    return respond(context, { error: "download is not authorized", code: "download_not_authorized" }, 403);
  }
  if (message.includes("forbidden") || message.includes("cannot invite yourself") || message.includes("cannot change owner access") || message.includes("transfer ownership") || message.includes("ownership must be transferred")) {
    return respond(context, { error: message, code: "forbidden" }, 403);
  }
  if (message.includes("seat limit")) {
    return respond(context, { error: "workspace seat limit reached", code: "seat_limit" }, 409);
  }
  if (message.includes("already a member") || message.includes("invite already")) {
    return respond(context, { error: message, code: "already_member" }, 409);
  }
  if (message.includes("quota exceeded")) {
    return respond(context, { error: "team storage quota exceeded", code: "quota_exceeded" }, 409);
  }
  if (message.includes("priority request")) {
    return respond(context, { error: message, code: "invalid_priority_request" }, 409);
  }
  if (databaseErrorCode(error) === "23505") {
    return respond(context, { error: "resource already exists", code: "resource_conflict" }, 409);
  }
  console.error("supadrive api request failed", error);
  return respond(context, { error: "request failed" }, 500);
}

function respond(context: Context, body: Record<string, unknown>, status: ContentfulStatusCode): Response {
  return context.json({ ...body, effect: status >= 500 ? "Unknown" : "None" }, status);
}

function databaseErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  return typeof error.code === "string" ? error.code : undefined;
}
