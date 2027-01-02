import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  NO_PROJECT_WORKSPACE_ID,
  type TransferMove,
  type TransferReview,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createMachinePaths } from "../../adapters/filesystem/machine-paths-adapter";
import { createRunnerStoreFixture } from "../../adapters/sqlite/runner-store/sqlite-runner-store-test-support";
import { createTransferCleanupStore } from "../../adapters/sqlite/runner-store/sqlite-transfer-cleanup";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../adapters/sqlite/sqlite-workspace-session-store";
import type { TransferFamily } from "../../ports/transfer-store-port";
import { openRunnerCoreLink, type RunnerCoreLink } from "../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createRunnerStoreTestPorts } from "../../test-support/runner-store-test-doubles";
import { createTestRunnerConnection } from "../../test-support/test-runner";
import { createWorktreeGates } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { relayTransferItem } from "../../interface/runner-link/server/transfer-relay";
import { openFolderPlace, settleSourceFolder } from "./transfer-folder";

const workspaceId = NO_PROJECT_WORKSPACE_ID;
const run = Effect.runPromise;
let database: SqliteTaskStoreTestHarness;
let runnerStore: Awaited<ReturnType<typeof createRunnerStoreFixture>>;
let link: RunnerCoreLink;
beforeEach(async () => {
  database = await createSqliteTaskStoreHarness({ workspaceId });
  runnerStore = await createRunnerStoreFixture();
  link = await openRunnerCoreLink({
    paths: createMachinePaths(runnerStore.configRoot),
    store: createRunnerStoreTestPorts({ transfers: createTransferCleanupStore(runnerStore.store) }),
  });
});
afterEach(async () => {
  link.close();
  await runnerStore.cleanup();
  await database.cleanup();
});

/** A committed move of `session-1` whose source folder a second session also uses. */
const settleSharedFolder = async (archivedAt: number | null) => {
  const store = createSqliteWorkspaceSessionStore(database);
  const { workingDirectory } = await run(
    link.runner.invoke("sessionFolders.create", { folderName: "shared" }),
  );
  await writeFile(join(workingDirectory, "notes.md"), "kept");
  const sourceTarget = {
    kind: "session_folder",
    workingDirectory,
    folderState: "present",
  } as const;
  const move: TransferMove & { kind: "workspace_session" } = {
    kind: "workspace_session",
    workspaceId,
    sessionId: "session-1",
    moveId: crypto.randomUUID(),
    sourceRunnerId: TEST_RUNNER_ID,
    targetRunnerId: crypto.randomUUID(),
    decision: "committed",
    phase: "moving",
    active: [],
    held: [],
    problem: null,
    cleanup: [],
  };
  await run(
    link.runner.invoke("transfer.captureFolder", {
      workspaceId,
      kind: move.kind,
      sessionId: move.sessionId,
      moveId: move.moveId,
      side: "source",
      sourceTarget,
      sessions: [],
      keepsFolder: false,
    }),
  );
  await run(
    store.create({
      workspaceId,
      session: {
        id: "fork",
        runnerId: TEST_RUNNER_ID,
        runtimeKind: "opencode",
        runtimeProfileId: "opencode",
        externalSessionId: null,
        executionTarget: sourceTarget,
        roleSnapshot: null,
        selectedModel: null,
        generatedTitle: null,
        manualTitle: "The fork",
        targetBranch: null,
        createdAt: 0,
        updatedAt: 0,
        archivedAt: null,
      },
    }),
  );
  if (archivedAt !== null)
    await run(
      store.archive({ workspaceId, sessionId: "fork", executionTarget: sourceTarget, archivedAt }),
    );
  const connection = createTestRunnerConnection();
  const reply = await run(
    Effect.scoped(
      settleSourceFolder(
        {
          worktreeGates: createWorktreeGates(),
          ownerReads: { store },
          workspaceSessions: { store },
        },
        { ...connection, link: { ...connection.link, ...link } },
        move,
        workingDirectory,
      ),
    ),
  );
  expect(reply).toEqual({ remaining: [] });
  const fork = await run(store.get({ workspaceId, sessionId: "fork" }));
  return { exists: existsSync(workingDirectory), fork };
};

test("a move keeps its source folder while another active session uses it", async () => {
  expect(await settleSharedFolder(null)).toMatchObject({
    exists: true,
    fork: { executionTarget: { folderState: "present" } },
  });
});

test("a move deletes its source folder, and an archived session of the folder shows it", async () => {
  expect(await settleSharedFolder(5)).toMatchObject({
    exists: false,
    fork: { executionTarget: { folderState: "removed" } },
  });
});

test("the review of a folder move names both folders, and its copy fills the reviewed folder", async () => {
  const targetStore = await createRunnerStoreFixture();
  const targetLink = await openRunnerCoreLink({
    paths: createMachinePaths(targetStore.configRoot),
    store: createRunnerStoreTestPorts({ transfers: createTransferCleanupStore(targetStore.store) }),
  });
  try {
    const { workingDirectory } = await run(
      link.runner.invoke("sessionFolders.create", { folderName: "session-1" }),
    );
    await writeFile(join(workingDirectory, "notes.md"), "moved");
    const owner = { kind: "workspace_session", workspaceId, sessionId: "session-1" } as const;
    const sourceTarget = {
      kind: "session_folder",
      workingDirectory,
      folderState: "present",
    } as const;
    const connect = (machine: RunnerCoreLink, runnerId?: string) => {
      const connection = createTestRunnerConnection(runnerId);
      return { ...connection, link: { ...connection.link, ...machine } };
    };
    const source = connect(link);
    const target = connect(targetLink, crypto.randomUUID());
    const family: TransferFamily = {
      owner,
      ids: [owner.sessionId],
      runnerId: TEST_RUNNER_ID,
      title: "Notes",
      sourceTarget,
      comparison: null,
      origin: null,
      members: [],
      handoffProfiles: [],
      queue: { revision: "", files: [] },
    };
    const review: TransferReview = {
      owner,
      title: family.title,
      sourceRunnerId: TEST_RUNNER_ID,
      worktree: null,
      members: [],
      models: [],
      terminals: [],
      targets: [],
      choices: [],
      blockers: [],
      warnings: [],
      reviewKey: null,
    };
    const place = await run(
      openFolderPlace(
        {
          reviewKey: (facts) => createHash("sha256").update(facts).digest("hex"),
          ownerReads: { store: createSqliteWorkspaceSessionStore(database) },
          relay: relayTransferItem,
        },
        { family, source, target, targetLabel: "Target" },
      ),
    );
    const inspection = await run(
      link.runner.invoke("transfer.inspect", {
        ...owner,
        side: "source",
        branch: null,
        sessions: [],
        profileIds: [],
        sourceTarget,
      }),
    );
    const { copy } = await run(place.review({ review, inspection, prepared: undefined }));
    expect(review.blockers).toEqual([]);
    expect(review.folder?.sourceDirectory).toBe(workingDirectory);
    const destination = review.folder!.targetDirectory;
    expect(existsSync(destination)).toBe(false);

    await run(copy({ source, target, moveId: crypto.randomUUID() }));

    expect(await readFile(join(destination, "notes.md"), "utf8")).toBe("moved");
    expect(existsSync(workingDirectory)).toBe(true);
  } finally {
    targetLink.close();
    await targetStore.cleanup();
  }
});
