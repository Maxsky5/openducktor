import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { hasErrorCode } from "../filesystem/filesystem-error-code";

export const isMissing = (cause: unknown): boolean => hasErrorCode(cause, "ENOENT");

export const existingStat = async (target: string): Promise<Stats | null> => {
  try {
    return await lstat(target);
  } catch (cause) {
    if (isMissing(cause)) {
      return null;
    }
    throw cause;
  }
};
