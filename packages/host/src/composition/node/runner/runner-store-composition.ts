import { createSqliteRunnerSettings } from "../../../adapters/sqlite/runner-store/sqlite-runner-settings";
import { createSqliteRunnerStoreManager } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { createSqliteTaskBranchClaims } from "../../../adapters/sqlite/runner-store/sqlite-task-branch-claims";
import { createSqliteWorkspaceCheckouts } from "../../../adapters/sqlite/runner-store/sqlite-workspace-checkouts";

/**
 * The runner store of the embedded runner: the machine-local data of this config root. It gives the
 * runner its own ID. Only the runner core holds it, and the server reaches it only through runner
 * operations.
 */
export const createNodeRunnerStore = (configRoot: string) => {
  const manager = createSqliteRunnerStoreManager({ configRoot });
  return {
    manager,
    ports: {
      runnerSettings: createSqliteRunnerSettings(manager),
      checkouts: createSqliteWorkspaceCheckouts(manager),
      taskBranchClaims: createSqliteTaskBranchClaims(manager),
    },
  };
};
