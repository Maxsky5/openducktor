import { createBranchAutoUpdateService } from "../../../application/git/branch-auto-update-service";
import type { NodeServerServices } from "./node-server-handlers";

/** The automatic branch updates of the server, which publish each result to the clients. */
export const createNodeBranchAutoUpdates = ({
  ports,
  settingsConfig,
  workspaceSettingsService,
  eventBus,
  logFailure,
}: Pick<
  NodeServerServices,
  "ports" | "settingsConfig" | "workspaceSettingsService" | "eventBus" | "logFailure"
>) =>
  createBranchAutoUpdateService({
    runners: ports.runners,
    settingsConfig,
    workspaceSettings: workspaceSettingsService,
    targetBranches: ports.runner.targetBranches,
    publish: (payload) =>
      eventBus.publish({ channel: "openducktor://branch-auto-update-updated", payload }),
    logFailure,
  });
