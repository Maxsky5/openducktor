import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";
import type { RepoConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import { eq } from "drizzle-orm";
import { createDefaultGlobalConfig } from "../../../config/global-config";
import { workspaces } from "../../../adapters/sqlite/sqlite-host-settings-schema";
import { workspaceSessionOwnership } from "../../../test-support/workspace-session-ownership";
import { createNodeTaskAssetServices } from "./node-task-asset-services";
import { createWorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import { createWorkspaceSettingsServiceTestDouble } from "../../../test-support/service-test-doubles";
import { createSharedSettingsFixture } from "../../../test-support/shared-settings-fixture";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { workspaceSessionRecord } from "../../../test-support/workspace-session-fixture";

/** The host database of a config root whose settings have one workspace. */
const initializeDatabase = async (root: string, repo: RepoConfig) => {
  const config = createDefaultGlobalConfig();
  config.workspaces[repo.workspaceId] = repo;
  const { manager } = await createSharedSettingsFixture({
    configPath: path.join(root, "config.json"),
    config,
  });
  return manager;
};

test("custom config session ownership and import do not read other installations", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "odt-import-config-"));
  const home = spyOn(os, "homedir").mockReturnValue(root);
  const configDir = path.join(root, ".openducktor-local4");
  const repoPath = path.join(root, "repo");
  const scope = { workspaceId: "repo" };
  const otherStores = [".openducktor", ".openducktor-dev"].map((dir) =>
    path.join(root, dir, "task-stores", "repo", "database.sqlite"),
  );
  for (const file of otherStores) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "unreadable unrelated SQLite store");
  }
  const repoConfig = repoConfigFixture({
    ...scope,
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
  });
  const manager = await initializeDatabase(configDir, repoConfig);
  const services = createNodeTaskAssetServices({
    contextManager: manager,
    resolveTaskStoreAccess: ({ access }) => Effect.succeed(access),
    configDir: { root: configDir, scope: "dev" },
    onBackgroundFailure: () => Effect.void,
    workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({}),
  });
  const session = workspaceSessionRecord("imported", {
    externalSessionId: "native-session",
    executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
    generatedTitle: "External",
  });
  try {
    const store = services.workspaceSessionStore;
    expect(await Effect.runPromise(store.listRuntimeOwners(scope))).toEqual([]);
    expect(
      (
        await Effect.runPromise(
          store.importSession({
            ...scope,
            session,
            ownershipScope: workspaceSessionOwnership(scope),
          }),
        )
      ).created,
    ).toBe(true);
    expect(await Effect.runPromise(store.listRuntimeOwners(scope))).toContainEqual(
      expect.objectContaining({
        kind: "workspace",
        runtimeKind: "opencode",
        externalSessionId: "native-session",
        sessionId: "imported",
        archived: false,
      }),
    );
    expect(
      (
        await Effect.runPromise(
          store.importSession({
            ...scope,
            session: { ...session, id: "duplicate" },
            ownershipScope: workspaceSessionOwnership(scope),
          }),
        )
      ).created,
    ).toBe(false);
    for (const file of otherStores)
      expect(await readFile(file, "utf8")).toBe("unreadable unrelated SQLite store");
  } finally {
    await Effect.runPromise(services.taskStoreConnectionShutdownStep.run());
    home.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

test("ownership reads reject removal and removed workspaces", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "odt-ownership-removal-"));
  const repoPath = path.join(root, "missing-repo");
  const scope = { workspaceId: "repo" };
  const config = repoConfigFixture({
    ...scope,
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
  });
  const settings = createWorkspaceSettingsServiceTestDouble({});
  const admission = createWorkspaceAdmissionService({
    settingsConfig: {
      readWorkspaceCatalogSnapshot: () =>
        Effect.succeed({ catalogRevision: 0, workspaceOrder: [], workspaces: [] }),
    },
    workspaceSettingsService: settings,
  });
  const manager = await initializeDatabase(root, config);
  const services = createNodeTaskAssetServices({
    contextManager: manager,
    resolveTaskStoreAccess: admission.resolveTaskStoreAccess,
    configDir: { root, scope: "test" },
    onBackgroundFailure: () => Effect.void,
    workspaceSettingsService: settings,
  });
  const record = workspaceSessionRecord("owner", {
    runtimeKind: "codex",
    executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
  });
  const ownershipRead = { workspaces: [scope] };
  const ownedChat = {
    workspaceId: scope.workspaceId,
    id: record.id,
    runtimeKind: record.runtimeKind,
    externalSessionId: record.externalSessionId,
    workingDirectory: record.executionTarget.workingDirectory,
    generatedTitle: record.generatedTitle,
    manualTitle: record.manualTitle,
    archivedAt: record.archivedAt,
  };
  try {
    await Effect.runPromise(services.workspaceSessionStore.create({ ...scope, session: record }));
    admission.blockWorkspace({ ...scope, reason: "closed" });
    expect(
      await Effect.runPromise(
        services.workspaceSessionStore.listForWorktreeOwnership(ownershipRead),
      ),
    ).toEqual([ownedChat]);
    await Effect.runPromise(admission.reserveWorkspace({ ...scope, operation: "remove" }));
    await expect(
      Effect.runPromise(services.workspaceSessionStore.listForWorktreeOwnership(ownershipRead)),
    ).rejects.toThrow("remove operation is already in progress");
    admission.releaseReservation(scope.workspaceId);
    admission.blockWorkspace({ ...scope, reason: "removal" });
    expect(
      await Effect.runPromise(
        services.workspaceSessionStore.listForWorktreeOwnership(ownershipRead),
      ),
    ).toEqual([ownedChat]);
    await Effect.runPromise(
      manager.withHostDatabase("test.removeWorkspace", (session) =>
        session.transaction("test.removeWorkspace", (transaction) =>
          transaction.execute(
            (db) => db.delete(workspaces).where(eq(workspaces.workspaceId, scope.workspaceId)),
            "test.removeWorkspace",
          ),
        ),
      ),
    );
    admission.unblockWorkspace(scope.workspaceId);
    await expect(
      Effect.runPromise(services.workspaceSessionStore.listForWorktreeOwnership(ownershipRead)),
    ).rejects.toThrow("The workspace is no longer registered");
    expect(await Bun.file(path.join(root, "database.sqlite")).exists()).toBe(true);
  } finally {
    await Effect.runPromise(services.taskStoreConnectionShutdownStep.run());
    await rm(root, { recursive: true, force: true });
  }
});
