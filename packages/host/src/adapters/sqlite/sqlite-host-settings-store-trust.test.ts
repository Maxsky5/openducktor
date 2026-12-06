import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { openHostDatabaseConnection } from "./sqlite-host-database-connection";
import { importHostSharedConfig } from "./sqlite-host-settings-store";
import { createSqliteSharedSettingsDatabase } from "./sqlite-shared-settings-database";

describe("shared files trust storage", () => {
  test("stores, changes, and clears the trust, and a workspace save keeps it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "odt-host-trust-"));
    const connection = await Effect.runPromise(
      openHostDatabaseConnection(path.join(root, "database.sqlite")),
    );
    try {
      const { session } = connection;
      const config = createDefaultGlobalConfig();
      config.workspaces.one = repoConfigFixture({ workspaceId: "one", repoPath: "/one" });
      await Effect.runPromise(
        session.transaction("test.import", (transaction) =>
          importHostSharedConfig(transaction, config),
        ),
      );
      const database = createSqliteSharedSettingsDatabase({
        withHostDatabase: (_operation, use) => use(session),
      });
      const scope = { workspaceId: "one", repoPath: "/one" };
      const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
      expect(await run(database.readSharedFilesTrust("one"))).toBeNull();

      await run(
        database.updateSharedFilesTrust(scope, () => ({
          repoPath: "/one",
          commandsDigest: "sha256:a",
        })),
      );
      await run(
        database.updateConfig((current) => {
          current.workspaces.one = { ...current.workspaces.one!, branchPrefix: "team" };
          return current;
        }),
      );
      expect(await run(database.readSharedFilesTrust("one"))).toEqual({
        repoPath: "/one",
        commandsDigest: "sha256:a",
      });
      expect(await run(database.readRepoConfig("one"))).not.toHaveProperty(
        "sharedFilesTrustedRepoPath",
      );

      const moved = await run(
        Effect.flip(
          database.updateSharedFilesTrust({ workspaceId: "one", repoPath: "/two" }, () => null),
        ),
      );
      expect(moved.message).toContain("The repository path changed");

      await run(database.updateSharedFilesTrust(scope, () => null));
      expect(await run(database.readSharedFilesTrust("one"))).toBeNull();
    } finally {
      await Effect.runPromise(connection.release);
      await rm(root, { recursive: true, force: true });
    }
  });
});
