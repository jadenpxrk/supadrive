import type { FileLockConflict, FileLockRecord, FileLockType } from "../contracts/files-api.js";

export function findLockConflict(
  activeLocks: FileLockRecord[],
  request: { ownerID: string; lockType: FileLockType; rangeStart: number; rangeEnd: number },
): FileLockConflict | null {
  const conflict = activeLocks.find((other) =>
    other.ownerID !== request.ownerID
    && (request.lockType === "write" || other.lockType === "write")
    && (request.rangeEnd === -1 || other.rangeStart <= request.rangeEnd)
    && (other.rangeEnd === -1 || request.rangeStart <= other.rangeEnd),
  );
  if (!conflict) return null;
  return {
    ownerID: conflict.ownerID,
    lockType: conflict.lockType,
    rangeStart: conflict.rangeStart,
    rangeEnd: conflict.rangeEnd,
    expiresAt: conflict.expiresAt,
  };
}
