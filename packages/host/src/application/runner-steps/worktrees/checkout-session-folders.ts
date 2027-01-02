import { Effect } from "effect";
import {
  type MachineSessionFoldersPort,
  requireOutsideSessionFolders,
} from "../../../ports/session-folders-port";
import type { WorkspaceCheckoutRecord } from "../../../ports/workspace-checkouts-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";

/** Refuses a checkout whose repository or own worktree folder is in the session folders. */
export const requireCheckoutsOutsideSessionFolders = (
  {
    sessionFolders,
    worktreeBases,
  }: {
    sessionFolders: Pick<MachineSessionFoldersPort, "findInside">;
    worktreeBases: Pick<WorktreeBasesPort, "managedBase">;
  },
  checkouts: readonly WorkspaceCheckoutRecord[],
) =>
  Effect.forEach(
    checkouts.flatMap((checkout) =>
      checkout.worktreeBasePath === null
        ? [checkout.repoPath]
        : [checkout.repoPath, worktreeBases.managedBase(checkout)],
    ),
    (directory) => requireOutsideSessionFolders(sessionFolders, directory),
    { discard: true },
  );
