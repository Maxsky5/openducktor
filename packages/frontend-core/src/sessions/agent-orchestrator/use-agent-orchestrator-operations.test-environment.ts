import type { HostClient } from "@openducktor/host-client";
import { effectiveRepoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import {
  createSettingsSnapshotFixture,
  createWireTaskCardFixture,
} from "../../test-support/shared-test-fixtures";
import { createTestHostConnection } from "../../test-support/test-client-connection";

/** The host client of one test. Tests replace its commands before they create dependencies. */
export const setupOrchestratorOperationsTestEnvironment = (): HostClient =>
  createTestHostConnection({
    client: {
      workspaceSessionListActive: async () => [],
      tasksListAll: async () => [createWireTaskCardFixture({ id: "task-1" })],
      workspaceGetRepoConfig: async () =>
        effectiveRepoConfigFixture({
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/tmp/repo" } }],
        }),
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    },
  }).client;
