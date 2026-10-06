import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";

export function normalizeSpacePath(spacePath: string): string {
  const parts = spacePath.trim().split(/[/\\]/).filter((part) => part.length > 0);
  if (parts.includes("..") || parts.includes(".")) {
    throw new Error("Invalid file path.");
  }
  if (parts.length === 0) {
    return "/";
  }
  return `/${parts.join("/")}`;
}

export function resolveMountedSpacePath(mountRoot: string, spacePath: string): string {
  const normalized = normalizeSpacePath(spacePath);
  const resolvedMount = resolve(mountRoot);
  if (normalized === "/") {
    return resolvedMount;
  }
  const relative = normalized.slice(1);
  const resolvedPath = resolve(resolvedMount, relative);
  if (resolvedPath !== resolvedMount && !resolvedPath.startsWith(`${resolvedMount}${sep}`)) {
    throw new Error("Path is outside the mounted Space.");
  }
  return resolvedPath;
}

export function joinSpacePath(parentPath: string, name: string): string {
  const parent = normalizeSpacePath(parentPath);
  const child = name.trim();
  if (!child || child.includes("/") || child.includes("\\") || child === "." || child === "..") {
    throw new Error("Invalid folder name.");
  }
  return parent === "/" ? `/${child}` : `${parent}/${child}`;
}

export function parentSpacePath(spacePath: string): string {
  const path = normalizeSpacePath(spacePath);
  if (path === "/") {
    return "/";
  }
  const segments = path.split("/").filter(Boolean);
  return segments.length <= 1 ? "/" : `/${segments.slice(0, -1).join("/")}`;
}

export function isPathInsideRoot(candidate: string, root: string): boolean {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  return resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(`${resolvedRoot}${sep}`);
}

export async function assertRealPathInsideRoot(candidate: string, root: string): Promise<string> {
  const [resolvedCandidate, resolvedRoot] = await Promise.all([realpath(candidate), realpath(root)]);
  if (!isPathInsideRoot(resolvedCandidate, resolvedRoot)) {
    throw new Error("Path is outside the mounted Space.");
  }
  return resolvedCandidate;
}

export function shouldHideSpaceEntry(name: string): boolean {
  if (name === ".DS_Store" || name === ".localized" || name === ".VolumeIcon.icns") {
    return true;
  }
  if (name === "Icon\r") {
    return true;
  }
  if (name.startsWith("._")) {
    return true;
  }
  return false;
}
