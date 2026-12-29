import type { Stats } from "node:fs";
import { hasErrorCode } from "./filesystem-error-code";
import { plainFiles } from "./plain-files";

/** The entry at `target`, or null when no entry exists. It does not follow a link. */
export const existingStat = async (target: string): Promise<Stats | null> => {
  try {
    return await plainFiles.lstat(target);
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return null;
    throw cause;
  }
};
