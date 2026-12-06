import {
  copyPathProblem,
  type SettingsRepoConfig,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import { dropBlankLines } from "@/state/read-models/settings-read-model";

/** An invalid path of the Files copied to worktrees field, with the fix that it needs. */
export type CopyPathError = { readonly path: string; readonly problem: string };

/**
 * The invalid paths of the field, once each, in field order. Blank lines are not paths: a save
 * drops them.
 */
export const copyPathErrors = (paths: readonly string[]): CopyPathError[] =>
  [...new Set(dropBlankLines(paths))].flatMap((path) => {
    const problem = copyPathProblem(path);
    return problem === null ? [] : [{ path, problem }];
  });

/**
 * The invalid copy paths that a save would write: the field of the selected repository as its
 * section shows it, a shared value included, and the drafts of the other repositories.
 */
export const countCopyPathErrors = (
  snapshotDraft: SettingsSnapshot | null,
  selected: SettingsRepoConfig | null,
): number =>
  Object.values(snapshotDraft?.workspaces ?? {}).reduce((count, repo) => {
    const shown = repo.workspaceId === selected?.workspaceId ? selected : repo;
    return count + copyPathErrors(shown.worktreeCopyPaths).length;
  }, 0);
