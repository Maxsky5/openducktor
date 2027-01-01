import type { UnreadFolderList } from "@openducktor/contracts";
import type { MachineFact } from "../../domain/machine-resources/machine-facts";

export type WatchedFolder = {
  readonly path: string;
  /** Why the runner could not list this folder now. Its disk is then unavailable, not removed. */
  readonly unlisted?: string | undefined;
};

export type WatchedFolders = {
  readonly folders: readonly WatchedFolder[];
  readonly unreadLists: readonly UnreadFolderList[];
};

/**
 * One list of folders to watch, such as the repositories. While the list cannot be read, it gives
 * its last known folders with the reason.
 */
export const createFolderSource = (list: UnreadFolderList["list"]) => {
  let known: readonly string[] | null = null;
  return (listed: MachineFact<readonly string[]>): WatchedFolders => {
    if (listed.value) {
      known = listed.value;
      return { folders: known.map((path) => ({ path })), unreadLists: [] };
    }
    const reason = listed.error;
    return known
      ? { folders: known.map((path) => ({ path, unlisted: reason })), unreadLists: [] }
      : { folders: [], unreadLists: [{ list, reason }] };
  };
};

/**
 * Joins the sources, so the runner reads each folder once. One source that lists the folder is
 * enough.
 */
export const joinFolders = (sources: readonly WatchedFolders[]): WatchedFolders => {
  const folders = new Map<string, WatchedFolder>();
  for (const folder of sources.flatMap((source) => source.folders)) {
    const other = folders.get(folder.path);
    folders.set(
      folder.path,
      other ? { ...other, unlisted: other.unlisted && folder.unlisted } : folder,
    );
  }
  return {
    folders: [...folders.values()],
    unreadLists: sources.flatMap((source) => source.unreadLists),
  };
};
