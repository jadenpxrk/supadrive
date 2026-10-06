// Spaces with the same name share a mount path on case-insensitive volumes
// (APFS, NTFS), and preparing one would unmount or overlay the other.
const owners = new Map<string, string>();
const key = (mountPath: string): string => mountPath.normalize("NFC").toLowerCase();

export function mountPathOwnedByOther(mountPath: string, dataRoot: string): boolean {
  const owner = owners.get(key(mountPath));
  return owner !== undefined && owner !== dataRoot;
}

export function claimMountPath(mountPath: string, dataRoot: string): void {
  owners.set(key(mountPath), dataRoot);
}

export function releaseMountPath(mountPath: string, dataRoot: string): void {
  if (owners.get(key(mountPath)) === dataRoot) {
    owners.delete(key(mountPath));
  }
}

export function clearMountPathOwners(): void {
  owners.clear();
}
