import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { LEFTOVER_FILE_COUNT_LIMIT } from "@openducktor/contracts";
import { hasErrorCode } from "./filesystem-error-code";

const pathExists = (inputPath: string): Promise<boolean> =>
  stat(inputPath).then(
    () => true,
    (cause: unknown) => {
      if (hasErrorCode(cause, "ENOENT")) return false;
      throw cause;
    },
  );

/** True when the `.git` entry of a folder leads to Git data, so the folder is a checkout. */
const leadsToGitData = async (directory: string): Promise<boolean> => {
  const entry = path.join(directory, ".git");
  let link: string;
  try {
    link = await readFile(entry, "utf8");
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return false;
    // The `.git` entry of a repository is a folder.
    if (hasErrorCode(cause, "EISDIR")) return true;
    throw cause;
  }
  const gitDirectory = link.replace(/^gitdir: /u, "").trim();
  return pathExists(path.resolve(directory, gitDirectory));
};

/**
 * Counts the files in a folder that Git no longer tracks, up to `LEFTOVER_FILE_COUNT_LIMIT`.
 * Returns null for a checkout. The `.git` link of the removed worktree does not count, because it
 * holds no work. The walk does not follow symbolic links, which `opendir` and `readdir` of Bun do
 * when they are recursive.
 */
export const countLeftoverFiles = async (directory: string): Promise<number | null> => {
  if (await leadsToGitData(directory)) return null;
  let count = 0;
  const directories = [directory];
  for (const current of directories) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.isDirectory()) directories.push(path.join(current, entry.name));
      else if (current !== directory || entry.name !== ".git") count += 1;
      if (count === LEFTOVER_FILE_COUNT_LIMIT) return count;
    }
  }
  return count;
};
