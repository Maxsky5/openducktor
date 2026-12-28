import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { openHostDatabaseConnection } from "./sqlite-host-database-connection";
import { importHostSharedConfig } from "./sqlite-host-settings-store";
import { createSqliteRunnerStoreManager } from "./runner-store/sqlite-runner-store-manager";
import { createSqliteSharedSettingsDatabase } from "./sqlite-shared-settings-database";
import { createSqliteWorkspaceCheckouts } from "./runner-store/sqlite-workspace-checkouts";

describe("shared files trust storage", () => {
  test("stores, changes, and clears the trust, and a workspace save keeps it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "odt-host-trust-"));
    const connection = await Effect.runPromise(
      openHostDatabaseConnection(path.join(root, "database.sqlite")),
    );
    const runnerStore = createSqliteRunnerStoreManager({ configRoot: root });
    try {
      const { session } = connection;
      const config = createDefaultGlobalConfig();
      config.workspaces.one = repoConfigFixture({
        workspaceId: "one",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/one" } }],
      });
      await Effect.runPromise(
        session.transaction("test.import", (transaction) =>
          importHostSharedConfig(transaction, config),
        ),
      );
      const checkouts = createSqliteWorkspaceCheckouts(runnerStore);
      const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
      await run(checkouts.create({ workspaceId: "one", repoPath: "/one", worktreeBasePath: null }));
      const database = createSqliteSharedSettingsDatabase({
        withHostDatabase: (_operation, use) => use(session),
      });
      expect(await run(checkouts.readTrust("one"))).toBeNull();

      await run(checkouts.updateTrust("one", { kind: "trust", commandsDigest: "sha256:a" }));
      await run(
        database.updateConfig((current) => {
          current.workspaces.one = { ...current.workspaces.one!, branchPrefix: "team" };
          return current;
        }),
      );
      expect(await run(checkouts.readTrust("one"))).toEqual({
        repoPath: "/one",
        commandsDigest: "sha256:a",
      });
      expect(await run(database.readRepoConfig("one"))).not.toHaveProperty(
        "sharedFilesTrustedRepoPath",
      );

      await run(checkouts.updateTrust("one", { kind: "revoke" }));
      expect(await run(checkouts.readTrust("one"))).toBeNull();
    } finally {
      await Effect.runPromise(runnerStore.dispose());
      await Effect.runPromise(connection.release);
      await rm(root, { recursive: true, force: true });
    }
  });
});
