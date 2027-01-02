import { BUILTIN_TASK_ASSIGNMENT } from "../../application/tasks/task-workflows";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract-fixtures";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  type AgentSessionHistoryMessage,
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  NO_PROJECT_WORKSPACE_ID,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { type WorkspaceDatabaseScope } from "./sqlite-task-repository-context";
import {
  createSqliteTaskStoreHarness,
  insertRawTask,
  type SqliteTaskStoreTestHarness,
  createTestHostDatabaseManager,
  execLegacyMigration,
} from "./sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "./sqlite-workspace-session-store";
import { createSqliteRuntimeHandoffStore } from "./sqlite-runtime-handoffs";
import { createWorkspaceAdmissionService } from "../../application/workspaces/workspace-admission-service";
import {
  prepareRuntimeHandoffHistory,
  projectSavedHandoffHistory,
} from "../../application/agent-sessions/runtime-handoff-history";
import { createTransferStore } from "./sqlite-transfers";
import type { TransferMove, TransferReview } from "@openducktor/contracts";
import { runners, workspaces } from "./sqlite-host-settings-schema";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const makeSession = (id = "one", updatedAt = 1): WorkspaceSession => ({
  id,
  runtimeKind: "codex",
  runtimeProfileId: "codex",
  runnerId: TEST_RUNNER_ID,
  externalSessionId: `runtime-${id}`,
  executionTarget: {
    kind: "local_worktree",
    workingDirectory: `/repo/${id}`,
    branchName: `feature/${id}`,
    worktreeState: "present",
  },
  roleSnapshot: { id: "reviewer", name: "Reviewer", systemPrompt: "Review this code." },
  selectedModel: {
    runtimeKind: "codex",
    runtimeProfileId: "codex",
    providerId: "openai",
    modelId: "model",
    variant: "high",
  },
  generatedTitle: null,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1,
  updatedAt,
  archivedAt: null,
});

describe("SQLite Workspace Session store", () => {
  let harness: SqliteTaskStoreTestHarness;
  beforeEach(async () => {
    harness = await createSqliteTaskStoreHarness();
  });
  afterEach(async () => {
    await harness.cleanup();
  });
  const scope = () => {
    const ref = harness.scope;
    return { ...ref, ownershipScope: { catalogRevision: 0, workspaces: [ref] } };
  };
  const ref = (sessionId = "one") => ({ ...scope(), sessionId });
  const store = () => createSqliteWorkspaceSessionStore(harness);

  test("reads No project as empty before its first use, and still refuses an unknown workspace", async () => {
    const repository = store();
    const unused = { workspaceId: NO_PROJECT_WORKSPACE_ID };
    expect(await Effect.runPromise(repository.listActive(unused))).toEqual([]);
    const missing = await Effect.runPromise(
      Effect.flip(repository.get({ ...unused, sessionId: "one" })),
    );
    expect(missing._tag).toBe("HostResourceError");
    await expect(
      Effect.runPromise(repository.listActive({ workspaceId: "unknown" })),
    ).rejects.toThrow("no longer registered");
  });

  test("accepts a session folder only in No project", async () => {
    const session: WorkspaceSession = {
      ...makeSession(),
      externalSessionId: null,
      executionTarget: {
        kind: "session_folder",
        workingDirectory: "/data/session-folders/one",
        folderState: "present",
      },
    };
    await expect(Effect.runPromise(store().create({ ...scope(), session }))).rejects.toThrow(
      "Only a No project session",
    );
  });

  test("changes the owner of a saved chat only in the decision transaction and keeps its settings on rollback", async () => {
    const repository = store();
    const run = Effect.runPromise;
    const transfers = createTransferStore(harness.withHostDatabase);
    const targetRunnerId = crypto.randomUUID();
    await run(
      harness.withHostDatabase("insert", (session) =>
        session.execute(
          (db) =>
            db
              .insert(runners)
              .values({ runnerId: targetRunnerId, kind: "remote", displayName: "target" }),
          "insert",
        ),
      ),
    );
    const session = { ...makeSession(), externalSessionId: null };
    await run(repository.create({ ...scope(), session }));
    const owner = {
      kind: "workspace_session" as const,
      sessionId: session.id,
      workspaceId: scope().workspaceId,
    };
    const move: TransferMove = {
      ...owner,
      sourceRunnerId: session.runnerId,
      targetRunnerId,
      moveId: crypto.randomUUID(),
      phase: "waiting",
      decision: null,
      problem: null,
      cleanup: [],
      held: [],
      active: [],
    };
    const family = await run(transfers.family(owner));
    const review: TransferReview = {
      owner,
      title: family.title,
      sourceRunnerId: session.runnerId,
      choices: [],
      targets: [],
      members: [],
      terminals: [],
      blockers: [],
      warnings: [],
      reviewKey: "approved",
      models: [],
      worktree: {
        source: "worktree",
        sourceDirectory: "/repo/one",
        sourceBranch: "feature/one",
        destinationBranch: "new",
        targetDirectory: "/other",
        removeSourceWorktree: false,
        comparison: null,
      },
    };
    await run(transfers.begin(move));
    await run(transfers.advance({ ...move, phase: "moving" }));
    const commit = () =>
      run(
        transfers.commit(move, {
          review,
          targetDirectory: "/other",
          expected: family,
          native: [],
          paths: new Map(),
        }),
      );
    await expect(commit()).rejects.toThrow("compatible model");
    expect((await run(transfers.list(owner.workspaceId)))[0]?.decision).toBeNull();
    expect((await run(repository.get(ref()))).runnerId).toBe(session.runnerId);
    review.models.push({
      memberId: family.members[0]!.memberId,
      sourceProfileId: "codex",
      targetProfileId: "other",
      current: family.members[0]!.model,
      selected: { providerId: "provider", modelId: "new" },
      problem: null,
    });
    await commit();
    expect(await run(repository.get(ref()))).toMatchObject({
      runnerId: targetRunnerId,
      runtimeProfileId: "other",
      roleSnapshot: session.roleSnapshot,
      selectedModel: { modelId: "new" },
      executionTarget: { workingDirectory: "/other", branchName: "new" },
    });
    expect((await run(transfers.family(owner))).origin).toBe("created_for_session");
    await expect(
      run(
        transfers.rollback(move, "cancelled", {
          subject: "Move",
          cause: "Cancelled",
          action: "Retry",
        }),
      ),
    ).rejects.toThrow("decided");
    for (const side of ["target", "source"] as const)
      await run(transfers.acknowledge(move, side, null));
    expect(await run(transfers.list(owner.workspaceId))).toEqual([]);
  });

  test("commits a handoff link and active binding together and rolls back a stale source", async () => {
    const repository = store();
    const session = { ...makeSession(), manualTitle: "Review the patch" };
    await Effect.runPromise(repository.create({ ...scope(), session }));
    const handoffs = createSqliteRuntimeHandoffStore(harness.contextProvider);
    const from = {
      runtimeKind: "codex" as const,
      runtimeProfileId: "codex",
      externalSessionId: "runtime-one",
      workingDirectory: session.executionTarget.workingDirectory,
    };
    const to = {
      ...from,
      runtimeKind: "claude" as const,
      runtimeProfileId: "claude",
      externalSessionId: "claude-target",
    };
    const userMessage = (messageId: string, text: string): AgentSessionHistoryMessage => ({
      role: "user",
      state: "read",
      messageId,
      timestamp: "2026-01-01T00:00:00.000Z",
      text,
      parts: [],
      displayParts: [],
    });
    const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const prepared = prepareRuntimeHandoffHistory({
      segments: [{ messages: [userMessage("first", "Review the patch.")], knownOmissions: false }],
      contextWindow: 8_000,
      usedTokens: 0,
      parts: [{ kind: "text", text: "Continue." }],
      digest,
    });
    if (!prepared?.prefix || !prepared.receipt) throw new Error("Expected imported context");
    const input = {
      chat: {
        workspaceId: harness.workspaceId,
        kind: "workspace_session" as const,
        sessionId: session.id,
      },
      link: {
        runnerId: TEST_RUNNER_ID,
        from,
        to,
        firstMessageId: "first-turn",
        partialHistory: true,
      },
      model: { runtimeKind: "claude" as const, providerId: "claude", modelId: "opus" },
      acceptedAt: 2,
      contextPrefix: prepared.receipt,
    };
    const stale = await Effect.runPromise(
      Effect.result(
        handoffs.commit({
          ...input,
          link: { ...input.link, from: { ...from, externalSessionId: "stale-source" } },
        }),
      ),
    );
    expect(stale._tag).toBe("Failure");
    expect(await Effect.runPromise(repository.get(ref()))).toEqual(session);
    expect(
      await Effect.runPromise(
        handoffs.prefix({ runnerId: TEST_RUNNER_ID, ...harness.scope, ...to }),
      ),
    ).toBeNull();

    await Effect.runPromise(handoffs.commit(input));
    const reopened = await Effect.runPromise(store().get(ref()));
    expect(reopened).toMatchObject({
      id: session.id,
      manualTitle: session.manualTitle,
      runtimeKind: "claude",
      externalSessionId: to.externalSessionId,
      selectedModel: input.model,
      handoff: { links: [input.link] },
    });
    const original = userMessage(input.link.firstMessageId, `${prepared.prefix}Continue.`);
    const destinationHistory = await Effect.runPromise(
      projectSavedHandoffHistory(
        [original],
        (candidate) =>
          handoffs.prefix({ runnerId: TEST_RUNNER_ID, ...harness.scope, ...to, candidate }),
        digest,
      ),
    );
    expect(destinationHistory).toEqual([{ ...original, text: "Continue." }]);

    const fork = { ...to, workingDirectory: "/repo/fork", externalSessionId: "fork" };
    const copied = userMessage("fork-message", `${prepared.prefix}Continue.`);
    const forged = userMessage(
      "unmatched",
      copied.text.replace("Review the patch.", "Other history."),
    );
    const history = await Effect.runPromise(
      projectSavedHandoffHistory(
        [copied, forged],
        (candidate) =>
          handoffs.prefix({ runnerId: TEST_RUNNER_ID, ...harness.scope, ...fork, candidate }),
        digest,
      ),
    );
    expect(history).toEqual([{ ...copied, text: "Continue." }, forged]);
    expect(
      await Effect.runPromise(
        repository.listRuntimeOwners({
          ...harness.scope,
          filter: { runtimeKind: from.runtimeKind, externalSessionIds: [from.externalSessionId] },
        }),
      ),
    ).toEqual([
      {
        workspaceId: harness.workspaceId,
        kind: "workspace",
        sessionId: session.id,
        runtimeKind: from.runtimeKind,
        runtimeProfileId: from.runtimeKind,
        externalSessionId: from.externalSessionId,
        archived: false,
        roleSnapshotId: "reviewer",
      },
    ]);
  });

  test("ownership reads include archived history beyond the UI limit after the workspace closes", async () => {
    const ownerRef = { workspaceId: "closed-owner" };
    const workspaceScope = {
      ...ownerRef,
      ownershipScope: { catalogRevision: 0, workspaces: [ownerRef] },
    };
    await Effect.runPromise(
      harness.contextProvider(harness.scope, "test.seedOwner", ({ session }) =>
        session.execute(
          (db) =>
            db.insert(workspaces).values({
              ...ownerRef,
              workspaceName: "Closed owner",
              branchPrefix: "odt",
              defaultTargetBranch: "main",
              closed: false,
            }),
          "test.seedOwner",
        ),
      ),
    );
    const admission = createWorkspaceAdmissionService({
      settingsConfig: {
        readWorkspaceCatalogSnapshot: () =>
          Effect.succeed({ catalogRevision: 0, workspaceOrder: [], workspaces: [] }),
      },
      workspaceSettingsService: {
        getWorkspaceCatalog: () =>
          Effect.succeed({
            catalogRevision: 0,
            openWorkspaces: [],
            closedWorkspaces: [],
            incompleteRemovals: [],
          }),
      },
    });
    const manager = createTestHostDatabaseManager(harness.configDir);
    const admit = (scope: WorkspaceDatabaseScope) =>
      admission
        .resolveTaskStoreAccess({ ...scope, access: scope.access ?? "open" })
        .pipe(Effect.map((access) => ({ ...scope, access })));
    const repository = createSqliteWorkspaceSessionStore({
      contextProvider: (scope, operation, use) =>
        admit(scope).pipe(
          Effect.flatMap((admitted) => manager.withDatabase(admitted, operation, use)),
        ),
      workspacesProvider: (scopes, operation, use) =>
        Effect.forEach(scopes, (scope) => admit(scope)).pipe(
          Effect.flatMap((admitted) => manager.readWorkspaces(admitted, operation, use)),
        ),
    });
    const ownershipRead = { workspaces: [workspaceScope] };
    try {
      const active = await Effect.runPromise(
        repository.create({
          ...workspaceScope,
          session: { ...makeSession("active"), externalSessionId: null },
        }),
      );
      const archived = Array.from({ length: 101 }, (_, index): WorkspaceSession => ({
        ...makeSession(`archived-${index}`, index + 2),
        runtimeKind: "claude",
        runtimeProfileId: "claude",
        selectedModel: null,
        archivedAt: index + 1,
      }));
      for (const session of archived)
        await Effect.runPromise(repository.create({ ...workspaceScope, session }));
      const archiveList = await Effect.runPromise(repository.listArchived(workspaceScope));
      expect(archiveList).toHaveLength(100);
      expect(archiveList.some(({ id }) => id === "archived-0")).toBe(false);
      expect(await Effect.runPromise(repository.listActive(workspaceScope))).toEqual([active]);
      const database = new Database(harness.databasePath);
      database.run("UPDATE workspaces SET closed = 1 WHERE workspace_id = ?", [
        workspaceScope.workspaceId,
      ]);
      database.close();
      await expect(Effect.runPromise(repository.listActive(workspaceScope))).rejects.toThrow(
        "Workspace is closed",
      );
      await expect(
        Effect.runPromise(
          repository.rename({
            ...workspaceScope,
            sessionId: active.id,
            manualTitle: "Not allowed",
          }),
        ),
      ).rejects.toThrow("Workspace is closed");
      expect(
        await Effect.runPromise(
          repository.listForWorktreeOwnership({ ...ownershipRead, runnerId: "other-runner" }),
        ),
      ).toEqual([]);
      expect(await Effect.runPromise(repository.listForWorktreeOwnership(ownershipRead))).toEqual(
        [...archived.toReversed(), active].map((session) => ({
          workspaceId: workspaceScope.workspaceId,
          id: session.id,
          runtimeKind: session.runtimeKind,
          externalSessionId: session.externalSessionId,
          workingDirectory: session.executionTarget.workingDirectory,
          generatedTitle: session.generatedTitle,
          manualTitle: session.manualTitle,
          archivedAt: session.archivedAt,
        })),
      );
      await Effect.runPromise(
        admission.reserveWorkspace({ ...workspaceScope, operation: "remove" }),
      );
      await expect(
        Effect.runPromise(repository.listForWorktreeOwnership(ownershipRead)),
      ).rejects.toThrow("remove operation is already in progress");
      admission.releaseReservation(workspaceScope.workspaceId);
      const removingDatabase = new Database(harness.databasePath);
      removingDatabase.run("INSERT INTO workspace_removals VALUES (?, 0, 'attachments')", [
        workspaceScope.workspaceId,
      ]);
      removingDatabase.close();
      await expect(
        Effect.runPromise(repository.listForWorktreeOwnership(ownershipRead)),
      ).rejects.toThrow("Workspace removal is incomplete");
    } finally {
      await Effect.runPromise(manager.dispose());
    }
  });

  test("checks all archived chats and closed task ownership in the import transaction", async () => {
    const repository = store();
    await Effect.runPromise(repository.listActive(scope()));
    insertRawTask({
      databasePath: harness.databasePath,
      taskId: "closed-task",
      status: "closed",
      agentSessionsJson: JSON.stringify([
        createAgentSessionRecord({ runtimeKind: "codex", externalSessionId: "task-owned" }),
      ]),
    });
    await expect(
      Effect.runPromise(
        repository.importSession({
          ...scope(),
          session: { ...makeSession(), externalSessionId: "task-owned" },
        }),
      ),
    ).rejects.toThrow("closed-task");
    for (let index = 0; index < 101; index++)
      await Effect.runPromise(
        repository.create({
          ...scope(),
          session: { ...makeSession(`archived-${index}`), archivedAt: index + 1 },
        }),
      );
    expect(await Effect.runPromise(repository.listArchived(scope()))).toHaveLength(100);
    expect(
      await Effect.runPromise(
        repository.listRuntimeOwners({
          ...scope(),
          filter: {
            runtimeKind: "codex",
            externalSessionIds: ["task-owned", "runtime-archived-0"],
          },
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "task",
          taskId: "closed-task",
          externalSessionId: "task-owned",
        }),
        expect.objectContaining({ kind: "workspace", sessionId: "archived-0", archived: true }),
      ]),
    );
    expect(
      await Effect.runPromise(
        repository.listRuntimeOwners({
          ...scope(),
          filter: {
            runtimeKind: "opencode",
            externalSessionIds: ["task-owned", "runtime-archived-0"],
          },
        }),
      ),
    ).toEqual([]);
    expect(
      await Effect.runPromise(
        repository.listRuntimeOwners({
          ...scope(),
          filter: { runtimeKind: "codex", externalSessionIds: [] },
        }),
      ),
    ).toEqual([]);
    // A runner reads only the owners whose session rows name it.
    const ownerIds = (runnerId: string) =>
      Effect.runPromise(
        repository.listRuntimeOwners({
          ...scope(),
          filter: {
            runtimeKind: "codex",
            externalSessionIds: ["task-owned", "runtime-archived-0"],
            runnerId,
          },
        }),
      ).then((owners) => owners.map(({ externalSessionId }) => externalSessionId).sort());
    expect(await ownerIds(TEST_RUNNER_ID)).toEqual(["runtime-archived-0", "task-owned"]);
    expect(await ownerIds("00000000-0000-4000-8000-000000000002")).toEqual([]);

    await expect(
      Effect.runPromise(
        repository.importSession({
          ...scope(),
          session: { ...makeSession(), externalSessionId: "runtime-archived-0" },
        }),
      ),
    ).rejects.toThrow("archived session");
  });

  test("serializes task ownership against import without leaving two owners", async () => {
    const repository = store();
    const task = await Effect.runPromise(
      harness.store.createTask({
        ...harness.scope,
        status: "open",
        workflow: BUILTIN_TASK_ASSIGNMENT,
        task: { title: "Owner", issueType: "task", priority: 2 },
      }),
    );
    const attempts = await Promise.allSettled([
      Effect.runPromise(repository.importSession({ ...scope(), session: makeSession() })),
      Effect.runPromise(
        harness.store.upsertAgentSession({
          ...harness.scope,
          ownershipScope: scope().ownershipScope,
          taskId: task.id,
          session: createAgentSessionRecord({
            runtimeKind: "codex",
            externalSessionId: "runtime-one",
          }),
        }),
      ),
    ]);
    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await Effect.runPromise(repository.listRuntimeOwners(scope()))).toHaveLength(1);
  });

  test("reads the saved role of an owner and the built-in role scope of a live root", async () => {
    const repository = store();
    const designer = {
      ...makeSession("designer"),
      roleSnapshot: {
        id: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
        name: "Workflow designer",
        systemPrompt: "Saved built-in instructions.",
      },
    };
    const plain = { ...makeSession("plain"), roleSnapshot: null };
    for (const session of [designer, makeSession(), plain])
      await Effect.runPromise(repository.create({ ...scope(), session }));
    const owners = await Effect.runPromise(repository.listRuntimeOwners(scope()));
    const roleOf = (sessionId: string) =>
      owners.find((owner) => owner.kind === "workspace" && owner.sessionId === sessionId);
    expect(roleOf("designer")).toMatchObject({ roleSnapshotId: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID });
    expect(roleOf("one")).toMatchObject({ roleSnapshotId: "reviewer" });
    expect(roleOf("plain")).toMatchObject({ roleSnapshotId: null });
    const roots = await Effect.runPromise(
      repository.listLiveSessionRoots({ workspaces: [harness.scope] }),
    );
    expect(
      roots.map(({ externalSessionId, sessionScope }) => ({ externalSessionId, sessionScope })),
    ).toEqual(
      expect.arrayContaining([
        {
          externalSessionId: "runtime-designer",
          sessionScope: {
            kind: "repository",
            workspaceId: harness.workspaceId,
            builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
          },
        },
        {
          externalSessionId: "runtime-one",
          sessionScope: { kind: "repository", workspaceId: harness.workspaceId },
        },
      ]),
    );
  });

  test("keeps identical chat identities in unrelated workspaces isolated", async () => {
    const repository = store();
    const first = scope();
    const secondRef = { workspaceId: "fairnest-other" };
    await Effect.runPromise(
      harness.contextProvider(first, "test.registerPeer", ({ session }) =>
        session.execute(
          (db) =>
            db.insert(workspaces).values({
              ...secondRef,
              workspaceName: "Other",
              branchPrefix: "odt",
              defaultTargetBranch: "main",
              closed: false,
            }),
          "test.registerPeer",
        ),
      ),
    );
    const second = {
      ...secondRef,
      ownershipScope: { catalogRevision: 0, workspaces: [secondRef] },
    };
    await Effect.runPromise(repository.create({ ...first, session: makeSession() }));
    await Effect.runPromise(repository.create({ ...second, session: makeSession() }));
    await Effect.runPromise(
      repository.rename({ ...second, sessionId: "one", manualTitle: "Second workspace" }),
    );
    expect(
      (await Effect.runPromise(repository.get({ ...first, sessionId: "one" }))).manualTitle,
    ).toBeNull();
    expect(
      (await Effect.runPromise(repository.listActive(second))).map(
        ({ manualTitle }) => manualTitle,
      ),
    ).toEqual(["Second workspace"]);
    {
      using database = new Database(harness.databasePath);
      database.exec("PRAGMA foreign_keys = ON");
      database.run("DELETE FROM workspaces WHERE workspace_id = ?", [second.workspaceId]);
    }
    expect(await Effect.runPromise(repository.listIds(first))).toEqual(["one"]);
    await expect(
      Effect.runPromise(repository.get({ ...second, sessionId: "one" })),
    ).rejects.toThrow();
  });

  test("rejects a changed ownership catalog before it saves a chat", async () => {
    const repository = store();
    await Effect.runPromise(repository.listActive(scope()));
    {
      using database = new Database(harness.databasePath);
      database.run("UPDATE host_metadata SET catalog_revision = 1 WHERE singleton_id = 1");
    }
    await expect(
      Effect.runPromise(repository.importSession({ ...scope(), session: makeSession() })),
    ).rejects.toThrow("Workspace registration changed");
    expect(await Effect.runPromise(repository.listIds(scope()))).toEqual([]);
    const input = {
      ...scope(),
      ownershipScope: { ...scope().ownershipScope, catalogRevision: 1 },
      session: makeSession(),
    };
    expect((await Effect.runPromise(repository.importSession(input))).created).toBe(true);
  });

  test("deduplicates competing imports and protects draft binding", async () => {
    const repository = store();
    const [first, second] = await Promise.all([
      Effect.runPromise(repository.importSession({ ...scope(), session: makeSession() })),
      Effect.runPromise(
        repository.importSession({
          ...scope(),
          session: { ...makeSession("two"), externalSessionId: "runtime-one" },
        }),
      ),
    ]);
    expect(first.session.id).toBe(second.session.id);
    expect(Number(first.created) + Number(second.created)).toBe(1);
    await Effect.runPromise(
      repository.create({
        ...scope(),
        session: { ...makeSession("draft"), externalSessionId: null },
      }),
    );
    await expect(
      Effect.runPromise(
        repository.bindRuntimeSession({ ...ref("draft"), externalSessionId: "runtime-one" }),
      ),
    ).rejects.toThrow("already belongs");
  });

  test("stores the linked pull request and the merge action, and restore replaces the action", async () => {
    await Effect.runPromise(store().create({ ...scope(), session: makeSession() }));
    const pullRequest = {
      providerId: "github" as const,
      number: 7,
      url: "https://github.com/openai/openducktor/pull/7",
      state: "merged" as const,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-02T00:00:00Z",
      mergedAt: "2026-12-02T00:00:00Z",
    };
    await Effect.runPromise(store().setPullRequest({ ...ref(), pullRequest }));
    await Effect.runPromise(
      store().setPullRequestMergeAction({ ...ref(), pullRequestMergeAction: "archive" }),
    );
    expect(await Effect.runPromise(store().get(ref()))).toMatchObject({
      pullRequest,
      pullRequestMergeAction: "archive",
    });

    await Effect.runPromise(store().archive({ ...ref(), archivedAt: 10 }));
    const restored = await Effect.runPromise(
      store().restore({ ...ref(), pullRequestMergeAction: "keep" }),
    );
    expect(restored).toMatchObject({ archivedAt: null, pullRequestMergeAction: "keep" });

    const reset = await Effect.runPromise(
      store().setPullRequestMergeAction({ ...ref(), pullRequestMergeAction: null }),
    );
    expect(reset.pullRequestMergeAction).toBeUndefined();
    expect((await Effect.runPromise(store().get(ref()))).pullRequest).toEqual(pullRequest);
  });

  test("stores worktree removal with the archive and clears it with restoration", async () => {
    const session = makeSession();
    await Effect.runPromise(store().create({ ...scope(), session }));
    const removed = {
      kind: "local_worktree" as const,
      workingDirectory: "/repo/one",
      branchName: "feature/one",
      worktreeState: "removed" as const,
    };
    const archived = await Effect.runPromise(
      store().archive({ ...ref(), archivedAt: 10, executionTarget: removed }),
    );
    expect(archived.executionTarget).toEqual(removed);
    expect(await Effect.runPromise(store().get(ref()))).toEqual({
      ...session,
      executionTarget: removed,
      archivedAt: 10,
    });
    expect(
      await Effect.runPromise(
        store().restore({ ...ref(), executionTarget: session.executionTarget }),
      ),
    ).toEqual(session);
  });

  test.each([false, true])(
    "persists metadata and Role snapshots across connection restarts, draft=%s",
    async (draft) => {
      const session = makeSession();
      if (draft) session.externalSessionId = null;
      await Effect.runPromise(store().create({ ...scope(), session }));
      const reopened = createTestHostDatabaseManager(harness.configDir);
      try {
        expect(
          await Effect.runPromise(
            createSqliteWorkspaceSessionStore({
              contextProvider: reopened.withDatabase,
              workspacesProvider: reopened.readWorkspaces,
            }).get(ref()),
          ),
        ).toEqual(session);
      } finally {
        await Effect.runPromise(reopened.dispose());
      }
    },
  );

  test("stores multiple drafts and binds each identity only once", async () => {
    const repository = store();
    for (const id of ["one", "two"]) {
      await Effect.runPromise(
        repository.create({ ...scope(), session: { ...makeSession(id), externalSessionId: null } }),
      );
    }
    expect(await Effect.runPromise(repository.listActive(scope()))).toHaveLength(2);
    const bound = await Effect.runPromise(
      repository.bindRuntimeSession({ ...ref(), externalSessionId: "bound-one" }),
    );
    expect(bound.externalSessionId).toBe("bound-one");
    await expect(
      Effect.runPromise(
        repository.bindRuntimeSession({ ...ref(), externalSessionId: "replacement" }),
      ),
    ).rejects.toThrow("active draft");
    await expect(
      Effect.runPromise(
        repository.bindRuntimeSession({ ...ref("two"), externalSessionId: "bound-one" }),
      ),
    ).rejects.toThrow();
    expect((await Effect.runPromise(repository.get(ref("two")))).externalSessionId).toBeNull();
    await Effect.runPromise(repository.archive({ ...ref("two"), archivedAt: 20 }));
    await expect(
      Effect.runPromise(
        repository.bindRuntimeSession({ ...ref("two"), externalSessionId: "bound-two" }),
      ),
    ).rejects.toThrow("active draft");
  });

  test("migrates existing workspace sessions without changing rows or indexes", async () => {
    using database = new Database(":memory:");
    await execLegacyMigration(database, "0002_workspace_sessions.sql");
    database.exec(
      "INSERT INTO workspace_sessions VALUES ('existing', 'codex', 'native-existing', '{}', NULL, NULL, 'Title', 'Manual', 10, 20, 30)",
    );
    const original = database.query("SELECT * FROM workspace_sessions").all();
    await execLegacyMigration(database, "0003_workspace_session_drafts.sql");
    expect(database.query("SELECT * FROM workspace_sessions").all()).toEqual(original);
    expect(
      database
        .query(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_workspace_sessions_%' ORDER BY name",
        )
        .all(),
    ).toEqual([
      { name: "idx_workspace_sessions_active_updated" },
      { name: "idx_workspace_sessions_runtime_identity" },
    ]);
    database.exec(
      "INSERT INTO workspace_sessions VALUES ('draft-one', 'codex', NULL, '{}', NULL, NULL, NULL, NULL, 10, 20, NULL), ('draft-two', 'codex', NULL, '{}', NULL, NULL, NULL, NULL, 10, 20, NULL)",
    );
    expect(
      database
        .query("SELECT id FROM workspace_sessions WHERE external_session_id IS NULL ORDER BY id")
        .all(),
    ).toEqual([{ id: "draft-one" }, { id: "draft-two" }]);
    expect(() =>
      database.exec(
        "UPDATE workspace_sessions SET external_session_id = 'native-existing' WHERE id = 'draft-one'",
      ),
    ).toThrow();
  });

  test("rejects duplicate identities, missing records, and a mismatched Workspace", async () => {
    const repository = store();
    await Effect.runPromise(repository.create({ ...scope(), session: makeSession() }));
    await expect(
      Effect.runPromise(repository.create({ ...scope(), session: makeSession() })),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(
        repository.create({ ...scope(), session: { ...makeSession(), id: "two" } }),
      ),
    ).rejects.toThrow();
    await expect(Effect.runPromise(repository.get(ref("absent")))).rejects.toThrow(
      "does not exist",
    );
    await expect(
      Effect.runPromise(repository.listActive({ ...scope(), workspaceId: "other" })),
    ).rejects.toThrow("no longer registered");
    expect(
      await Effect.runPromise(
        repository.findByRuntimeSession({
          runnerId: TEST_RUNNER_ID,
          workspaces: [harness.scope],
          runtimeKind: "codex",
          externalSessionId: "absent",
        }),
      ),
    ).toEqual([]);
    expect(
      (
        await Effect.runPromise(
          repository.findByRuntimeSession({
            runnerId: TEST_RUNNER_ID,
            workspaces: [harness.scope],
            runtimeKind: "codex",
            externalSessionId: "runtime-one",
          }),
        )
      ).map(({ workspaceId, session }) => [workspaceId, session.id]),
    ).toEqual([[harness.workspaceId, "one"]]);
  });

  test("archives and restores idempotently without changing activity or execution", async () => {
    const repository = store();
    const original = makeSession();
    await Effect.runPromise(repository.create({ ...scope(), session: original }));
    const archived = await Effect.runPromise(repository.archive({ ...ref(), archivedAt: 20 }));
    expect(archived).toEqual({ ...original, archivedAt: 20 });
    expect(await Effect.runPromise(repository.archive({ ...ref(), archivedAt: 30 }))).toEqual(
      archived,
    );
    expect(await Effect.runPromise(repository.listActive(scope()))).toEqual([]);
    expect(await Effect.runPromise(repository.listArchived(scope()))).toEqual([archived]);
    expect(await Effect.runPromise(repository.restore(ref()))).toEqual(original);
    expect(await Effect.runPromise(repository.restore(ref()))).toEqual(original);
    expect(
      (await Effect.runPromise(repository.archive({ ...ref(), archivedAt: 40 }))).archivedAt,
    ).toBe(40);
  });

  test("validates models and titles while keeping activity unchanged", async () => {
    const repository = store();
    await Effect.runPromise(repository.create({ ...scope(), session: makeSession() }));
    expect(
      (await Effect.runPromise(repository.rename({ ...ref(), manualTitle: "  My\n  session " })))
        .manualTitle,
    ).toBe("My session");
    expect(
      (await Effect.runPromise(repository.rename({ ...ref(), manualTitle: " " }))).manualTitle,
    ).toBeNull();
    await expect(
      Effect.runPromise(repository.rename({ ...ref(), manualTitle: "a".repeat(121) })),
    ).rejects.toThrow("Invalid Workspace Session");
    const importedTitle = "a".repeat(140);
    expect(
      (
        await Effect.runPromise(
          repository.setPersistedTitle({ ...ref(), manualTitle: importedTitle }),
        )
      ).manualTitle,
    ).toBe(importedTitle);
    const generatedTitle =
      "For testing, ask me any question about this workspace and show the complete session title without cutting it off early.";
    const generated = await Effect.runPromise(
      repository.setGeneratedTitle({ ...ref(), generatedTitle }),
    );
    expect(generated.updatedAt).toBe(1);
    expect((await Effect.runPromise(repository.get(ref()))).generatedTitle).toBe(generatedTitle);
    expect(
      (
        await Effect.runPromise(
          repository.setGeneratedTitle({ ...ref(), generatedTitle: "Replacement" }),
        )
      ).generatedTitle,
    ).toBe("Replacement");
    await expect(
      Effect.runPromise(repository.setGeneratedTitle({ ...ref(), generatedTitle: "" })),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(
        repository.setSelectedModel({
          ...ref(),
          selectedModel: { runtimeKind: "opencode", providerId: "openai", modelId: "model" },
        }),
      ),
    ).rejects.toThrow("Invalid Workspace Session");
    expect((await Effect.runPromise(repository.get(ref()))).selectedModel?.runtimeKind).toBe(
      "codex",
    );
  });

  test("records activity forward only and orders active sessions by activity", async () => {
    const repository = store();
    await Effect.runPromise(repository.create({ ...scope(), session: makeSession("one", 10) }));
    await Effect.runPromise(repository.create({ ...scope(), session: makeSession("two", 20) }));
    for (const occurredAt of [30, 30, 5]) {
      expect(
        (
          await Effect.runPromise(
            repository.recordActivity({ ...ref(), activity: { type: "user_message", occurredAt } }),
          )
        ).updatedAt,
      ).toBe(30);
    }
    expect(
      (await Effect.runPromise(repository.listActive(scope()))).map((session) => session.id),
    ).toEqual(["one", "two"]);
    expect(
      (
        await Effect.runPromise(
          repository.recordActivity({
            ...ref(),
            activity: { type: "assistant_response", occurredAt: 40 },
          }),
        )
      ).updatedAt,
    ).toBe(40);
  });

  test("saves accepted-message metadata together and does not write unchanged replays", async () => {
    const repository = store();
    const original = { ...makeSession(), manualTitle: "My session" };
    await Effect.runPromise(repository.create({ ...scope(), session: original }));
    const selectedModel = {
      runtimeKind: "codex" as const,
      runtimeProfileId: "codex",
      providerId: "openai",
      modelId: "chosen",
    };
    const saved = await Effect.runPromise(
      repository.recordAcceptedMessage({
        ...ref(),
        generatedTitle: "First message",
        occurredAt: 30,
        selectedModel,
      }),
    );
    expect(saved).toEqual({
      ...original,
      generatedTitle: "First message",
      updatedAt: 30,
      lastActivityAt: 30,
      selectedModel,
    });
    using database = new Database(harness.databasePath);
    database.run(
      "CREATE TRIGGER reject_metadata_write BEFORE UPDATE ON workspace_sessions BEGIN SELECT RAISE(ABORT, 'unexpected metadata write'); END",
    );
    for (const occurredAt of [30, 5]) {
      expect(
        await Effect.runPromise(
          repository.recordAcceptedMessage({
            ...ref(),
            generatedTitle: "Replay title",
            occurredAt,
          }),
        ),
      ).toEqual(saved);
    }
  });

  test.each(["model", "time", "write"] as const)(
    "keeps all fields unchanged after an accepted-message %s failure",
    async (failure) => {
      const repository = store();
      const original = makeSession();
      await Effect.runPromise(repository.create({ ...scope(), session: original }));
      using database = new Database(harness.databasePath);
      if (failure === "write")
        database.run(
          "CREATE TRIGGER reject_metadata_write BEFORE UPDATE ON workspace_sessions BEGIN SELECT RAISE(ABORT, 'metadata write failed'); END",
        );
      await expect(
        Effect.runPromise(
          repository.recordAcceptedMessage({
            ...ref(),
            generatedTitle: "First message",
            occurredAt: failure === "time" ? Number.NaN : 30,
            selectedModel: {
              runtimeKind: failure === "model" ? "opencode" : "codex",
              providerId: "openai",
              modelId: "chosen",
            },
          }),
        ),
      ).rejects.toThrow();
      expect(await Effect.runPromise(repository.get(ref()))).toEqual(original);
    },
  );

  test("keeps the first committed title when accepted-message calls overlap", async () => {
    const repository = store();
    await Effect.runPromise(repository.create({ ...scope(), session: makeSession() }));
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const paused = createSqliteWorkspaceSessionStore({
      workspacesProvider: harness.workspacesProvider,
      contextProvider: (scope, operation, use) => {
        const run = harness.contextProvider(scope, operation, use);
        if (operation !== "workspaceSessionStore.recordAcceptedMessage" || ++calls !== 1)
          return run;
        return Effect.promise(async () => {
          entered.resolve();
          await release.promise;
        }).pipe(Effect.andThen(run));
      },
    });
    const first = Effect.runPromise(
      paused.recordAcceptedMessage({ ...ref(), generatedTitle: "Delayed", occurredAt: 30 }),
    );
    try {
      await entered.promise;
      await Effect.runPromise(
        paused.recordAcceptedMessage({
          ...ref(),
          generatedTitle: "Committed first",
          occurredAt: 20,
        }),
      );
    } finally {
      release.resolve();
    }
    expect((await first).generatedTitle).toBe("Committed first");
    expect(await Effect.runPromise(repository.get(ref()))).toMatchObject({
      generatedTitle: "Committed first",
      updatedAt: 30,
    });
  });

  test("lists every chat ID while the archive display stays limited to 100", async () => {
    const repository = store();
    for (let index = 0; index < 102; index += 1) {
      await Effect.runPromise(
        repository.create({ ...scope(), session: makeSession(String(index), index) }),
      );
    }
    expect(await Effect.runPromise(repository.listActive(scope()))).toHaveLength(102);
    for (let index = 0; index < 102; index += 1) {
      await Effect.runPromise(repository.archive({ ...ref(String(index)), archivedAt: index }));
    }
    const archived = await Effect.runPromise(repository.listArchived(scope()));
    expect(archived).toHaveLength(100);
    expect(archived[0]?.id).toBe("101");
    expect(archived[99]?.id).toBe("2");
    await Effect.runPromise(
      repository.create({
        ...scope(),
        session: { ...makeSession("draft"), externalSessionId: null },
      }),
    );
    expect((await Effect.runPromise(repository.listIds(scope()))).sort()).toEqual(
      [...Array.from({ length: 102 }, (_, index) => String(index)), "draft"].sort(),
    );
  });

  test("the target branch migration keeps old records with no saved target", async () => {
    const database = new Database(":memory:");
    try {
      for (const migration of [
        "0002_workspace_sessions.sql",
        "0003_workspace_session_drafts.sql",
        "0005_session_activity.sql",
      ])
        await execLegacyMigration(database, migration);
      database.exec(
        "INSERT INTO workspace_sessions VALUES ('old', 'codex', 'native', '{}', NULL, NULL, 'Title', NULL, 10, 20, NULL, 30)",
      );
      const before = database.query("SELECT * FROM workspace_sessions").get();
      await execLegacyMigration(database, "0006_workspace_session_target_branch.sql");
      expect(database.prepare("SELECT * FROM workspace_sessions").get()).toEqual({
        ...before!,
        target_branch_json: null,
      });
    } finally {
      database.close();
    }
  });

  test("saves a target branch without changing the chat order", async () => {
    const repository = store();
    await Effect.runPromise(repository.create({ ...scope(), session: makeSession("one", 5) }));
    const saved = await Effect.runPromise(
      repository.setTargetBranch({ ...ref(), targetBranch: { remote: "origin", branch: "dev" } }),
    );
    expect(saved).toEqual({
      ...makeSession("one", 5),
      targetBranch: { remote: "origin", branch: "dev" },
    });
    expect(await Effect.runPromise(repository.get(ref()))).toEqual(saved);
  });

  test("surfaces invalid stored typed fields instead of hiding the record", async () => {
    const repository = store();
    await Effect.runPromise(repository.create({ ...scope(), session: makeSession() }));
    {
      using database = new Database(harness.databasePath);
      database.run("UPDATE workspace_sessions SET role_snapshot_name = '' WHERE id = 'one'");
    }
    await expect(Effect.runPromise(repository.listActive(scope()))).rejects.toThrow(
      "Stored workspace session one in workspace fairnest is invalid",
    );
  });

  test("persists, compacts, and clears mcpServerOverrides on runtime handoff", async () => {
    const repository = store();
    const handoffs = createSqliteRuntimeHandoffStore(harness.contextProvider);
    const session = {
      ...makeSession("mcp-1"),
      runtimeKind: "codex" as const,
      externalSessionId: "runtime-mcp-1",
      selectedModel: { runtimeKind: "codex" as const, providerId: "openai", modelId: "gpt-5" },
      mcpServerOverrides: { github: false },
    };
    const created = await Effect.runPromise(repository.create({ ...scope(), session }));
    expect(created.mcpServerOverrides).toEqual({ github: false });

    const cleared = await Effect.runPromise(
      repository.setMcpServerOverrides({ ...ref("mcp-1"), mcpServerOverrides: {} }),
    );
    expect(cleared.mcpServerOverrides).toBeUndefined();

    await Effect.runPromise(
      repository.setMcpServerOverrides({ ...ref("mcp-1"), mcpServerOverrides: { linear: true } }),
    );
    const workingDirectory = session.executionTarget.workingDirectory;
    await Effect.runPromise(
      handoffs.commit({
        chat: { ...harness.scope, kind: "workspace_session", sessionId: "mcp-1" },
        link: {
          runnerId: TEST_RUNNER_ID,
          from: { runtimeKind: "codex", externalSessionId: "runtime-mcp-1", workingDirectory },
          to: { runtimeKind: "claude", externalSessionId: "claude-handoff-1", workingDirectory },
          firstMessageId: "handoff-msg-1",
          partialHistory: false,
        },
        model: { runtimeKind: "claude", providerId: "anthropic", modelId: "claude-sonnet" },
        acceptedAt: 200,
        contextPrefix: null,
      }),
    );
    expect(
      (await Effect.runPromise(repository.get(ref("mcp-1")))).mcpServerOverrides,
    ).toBeUndefined();
  });
});
