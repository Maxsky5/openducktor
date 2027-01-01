import {
  branchAutoUpdateRunRequestSchema,
  branchAutoUpdateStatusRequestSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { BranchAutoUpdateService } from "../../application/git/branch-auto-update-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput } from "./command-inputs";

export const createBranchAutoUpdateCommandHandlers = (
  updates: Pick<BranchAutoUpdateService, "getSnapshot" | "updateNow">,
) =>
  ({
    branch_auto_update_run: (args) => {
      const { workspaceId, targetRunnerId } = parseCommandInput(
        branchAutoUpdateRunRequestSchema,
        args,
        "branch_auto_update_run",
      );
      return updates.updateNow({ workspaceId, runnerId: targetRunnerId });
    },
    branch_auto_update_status_get: (args) =>
      Effect.succeed(
        updates.getSnapshot(
          parseCommandInput(
            branchAutoUpdateStatusRequestSchema,
            args,
            "branch_auto_update_status_get",
          ),
        ),
      ),
  }) satisfies HostCommandHandlerDefinitions;
