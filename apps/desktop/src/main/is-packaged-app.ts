import { win32 } from "node:path";

export function isPackagedDesktopApp(input: {
  isPackaged: boolean;
  appPath: string;
  execPath: string;
}): boolean {
  if (input.isPackaged) {
    return true;
  }
  if (input.appPath.includes(".app/Contents/Resources/app")) {
    return true;
  }
  return win32.basename(input.execPath).toLowerCase() === "supadrive.exe";
}
