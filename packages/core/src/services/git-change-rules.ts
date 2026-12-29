import type { GitFileDiff } from "@openducktor/contracts";

/**
 * Why a change can only move as a whole file, or null when it can move by text chunk. Untracked
 * files have the `added` type.
 */
export const wholeFileChangeReason = (diff: GitFileDiff): string | null => {
  if (diff.type === "submodule") return "Submodule changes have no text chunks.";
  if (diff.type === "added") return "New files change only as a whole file.";
  if (diff.type === "deleted") return "Deleted files change only as a whole file.";
  if (diff.type === "renamed") return "Renamed files change only as a whole file.";
  if (/^(?:old|new) mode 120000$/mu.test(diff.diff)) {
    return "A symbolic link changes only as a whole file.";
  }
  return null;
};

const SUBMODULE_EDITS_ONLY = /^-Subproject commit ([0-9a-f]+)\n\+Subproject commit \1-dirty$/mu;

/** Edits inside a submodule that stays on its recorded commit. Git shows them with `-dirty`. */
export const hasOnlySubmoduleEdits = (diff: GitFileDiff): boolean =>
  diff.type === "submodule" && SUBMODULE_EDITS_ONLY.test(diff.diff);

/**
 * Why Discard cannot run, or null when it can. Discard cannot change the commit that a submodule
 * has checked out, or the files inside it.
 */
export const discardUnavailableReason = (diff: GitFileDiff): string | null => {
  if (diff.type !== "submodule") return null;
  return hasOnlySubmoduleEdits(diff)
    ? `${diff.file} has edits inside the submodule. Discard them inside the submodule, for example with \`git -C ${diff.file} restore .\`.`
    : `${diff.file} is a submodule. Discard cannot change the commit that the submodule has checked out. Run \`git submodule update -- ${diff.file}\` to check out the recorded commit, or unstage the change.`;
};
