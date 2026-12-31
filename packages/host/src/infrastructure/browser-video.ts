import { constants, accessSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { BROWSER_VIDEO_CAPABILITY } from "@openducktor/contracts";

// Do not search the active workspace or pass page-controlled text to a shell.
export function videoExecutable() {
  for (const dir of process.env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      continue;
    }
  }
  return undefined;
}

export const videoCapabilities = () => (videoExecutable() ? [BROWSER_VIDEO_CAPABILITY] : []);
