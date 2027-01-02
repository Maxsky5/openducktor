import { isNoProjectWorkspace, type WorkspaceSessionExecutionTarget } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";

/** Only a No project session works in a session folder, and it has no other target. */
export const requireWorkspaceTarget = (
  workspaceId: string,
  target: WorkspaceSessionExecutionTarget,
) =>
  (target.kind === "session_folder") === isNoProjectWorkspace(workspaceId)
    ? Effect.void
    : Effect.fail(
        new HostValidationError({
          field: "executionTarget",
          message: "Only a No project session works in a session folder.",
        }),
      );
