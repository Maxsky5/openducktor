import { createTransferCleanupStore } from "../../sqlite/runner-store/sqlite-transfer-cleanup";
import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import { createSqliteRunnerSettings } from "../../sqlite/runner-store/sqlite-runner-settings";
import { createRunnerStoreFixture } from "../../sqlite/runner-store/sqlite-runner-store-test-support";
import { createSqliteTaskBranchClaims } from "../../sqlite/runner-store/sqlite-task-branch-claims";
import { createSqliteWorkspaceCheckouts } from "../../sqlite/runner-store/sqlite-workspace-checkouts";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { createRemoteRunnerSettings, createRemoteWorkspaceCheckouts } from "./remote-runner-store";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const cleanups: (() => Promise<void>)[] = [];
const links: RunnerCoreLink[] = [];

afterEach(async () => {
  for (const link of links.splice(0)) link.close();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A runner core over a real runner store in a new config root, and the remote ports of the server. */
const openRemoteRunnerStore = async () => {
  const fixture = await createRunnerStoreFixture();
  cleanups.push(fixture.cleanup);
  const link = await openRunnerCoreLink({
    paths: createMachinePathsTestDouble({
      defaultWorktreeBasePath: (workspaceId) => `/worktrees/${workspaceId}`,
      resolveConfiguredPath: (path) => path,
    }),
    store: {
      transfers: createTransferCleanupStore(fixture.store),
      checkouts: createSqliteWorkspaceCheckouts(fixture.store),
      runnerSettings: createSqliteRunnerSettings(fixture.store),
      taskBranchClaims: createSqliteTaskBranchClaims(fixture.store),
    },
  });
  links.push(link);
  return {
    runnerId: await run(fixture.store.runnerId()),
    checkouts: createRemoteWorkspaceCheckouts(link.runner),
    runnerSettings: createRemoteRunnerSettings(link.runner),
  };
};

describe("remote runner store", () => {
  test("reads the runner values with the worktree bases of each checkout", async () => {
    const { checkouts, runnerSettings, runnerId } = await openRemoteRunnerStore();
    await run(
      checkouts.create({ workspaceId: "one", repoPath: "/repos/one", worktreeBasePath: "/w" }),
    );

    const values = await run(runnerSettings.readValues());

    expect(values.runnerId).toBe(runnerId);
    expect(values.checkouts).toEqual(
      new Map([
        [
          "one",
          {
            repoPath: "/repos/one",
            worktreeBasePath: "/w",
            defaultWorktreeBasePath: "/worktrees/one",
            effectiveWorktreeBasePath: "/w",
          },
        ],
      ]),
    );
  });
});
