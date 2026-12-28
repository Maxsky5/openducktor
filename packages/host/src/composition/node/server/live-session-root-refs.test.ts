import { BUILTIN_TASK_ASSIGNMENT } from "../../../application/tasks/task-workflows";
import { expect, test } from "bun:test";
import { type WorkspaceSession } from "@openducktor/contracts";
import { Effect, Result } from "effect";
import { workspaceSessionOwnership } from "../../../test-support/workspace-session-ownership";
import { createOpenSessionWorkspaceReader } from "../../../application/workspaces/workspace-session-runtime-owners";
import { createSqliteTaskStoreHarness } from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../../adapters/sqlite/sqlite-workspace-session-store";
import { createAgentSessionRecord } from "../../../ports/task-store-port-contract.test-support";
import { createLiveSessionRootRefsReader } from "./live-session-root-refs";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";

test("reload roots recover workflow roles and repository scope from persisted owners", async () => {
  const harness = await createSqliteTaskStoreHarness();
  try {
    const { repoPath } = harness;
    const store = createSqliteWorkspaceSessionStore(harness);
    const config = repoConfigFixture({
      workspaceId: "fairnest",
      workspaceName: "Fairnest",
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
    });
    const task = await Effect.runPromise(
      harness.store.createTask({
        ...harness.scope,
        status: "open",
        workflow: BUILTIN_TASK_ASSIGNMENT,
        task: { title: "Permissions", issueType: "task", priority: 2 },
      }),
    );
    const workflowSessions = (["spec", "planner", "build", "qa"] as const).map((role) =>
      createAgentSessionRecord({
        role,
        runtimeKind: (
          { spec: "opencode", planner: "codex", build: "claude", qa: "opencode" } as const
        )[role],
        externalSessionId: `workflow-${role}`,
        workingDirectory: `${repoPath}/${role}`,
      }),
    );
    for (const session of workflowSessions)
      await Effect.runPromise(
        harness.store.upsertAgentSession({
          workspaceId: harness.workspaceId,
          ownershipScope: workspaceSessionOwnership({ workspaceId: harness.workspaceId }),
          taskId: task.id,
          session,
        }),
      );
    const closed = await Effect.runPromise(
      harness.store.createTask({
        ...harness.scope,
        status: "open",
        workflow: BUILTIN_TASK_ASSIGNMENT,
        task: { title: "Closed history", issueType: "task", priority: 2 },
      }),
    );
    const historicalSession = createAgentSessionRecord({
      externalSessionId: "closed-build",
      workingDirectory: `${repoPath}/removed-worktree`,
    });
    await Effect.runPromise(
      harness.store.upsertAgentSession({
        workspaceId: harness.workspaceId,
        ownershipScope: workspaceSessionOwnership({ workspaceId: harness.workspaceId }),
        taskId: closed.id,
        session: historicalSession,
      }),
    );
    await Effect.runPromise(
      harness.store.transitionTask({
        ...harness.scope,
        taskId: closed.id,
        decide: () =>
          Result.succeed({ status: "closed", workflowId: "openducktor-spec-plan-build" }),
      }),
    );
    const history = await Effect.runPromise(
      harness.store.getTaskMetadata({ ...harness.scope, taskId: closed.id }),
    );
    const chat: WorkspaceSession = {
      id: "repository-chat",
      runtimeKind: "opencode",
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "repository-native",
      executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
      roleSnapshot: null,
      selectedModel: null,
      generatedTitle: null,
      manualTitle: null,
      targetBranch: null,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
    };
    for (const session of [chat, { ...chat, id: "draft", externalSessionId: null }])
      await Effect.runPromise(
        store.create({
          workspaceId: config.workspaceId,
          ownershipScope: workspaceSessionOwnership(config),
          session,
        }),
      );
    const scope = { runnerId: TEST_RUNNER_ID, workspaceId: harness.workspaceId };
    const workspace = { ...config, closed: false };
    const bindings = [scope];
    const readRoots = createLiveSessionRootRefsReader({
      store,
      readOpenWorkspace: createOpenSessionWorkspaceReader(
        {
          readWorkspaceCatalogSnapshot: () =>
            Effect.succeed({
              catalogRevision: 0,
              workspaces: [workspace],
              workspaceOrder: [scope.workspaceId],
              activeWorkspace: scope.workspaceId,
            }),
        },
        { listBindings: () => Effect.succeed(bindings) },
      ),
    });
    const roots = await Effect.runPromise(readRoots(scope));
    expect(roots).toEqual([
      {
        ...scope,
        runtimeKind: "opencode",
        runtimeProfileId: "opencode",
        externalSessionId: "repository-native",
        workingDirectory: repoPath,
        sessionScope: { kind: "repository", workspaceId: harness.workspaceId },
      },
      ...workflowSessions.map((session) => ({
        ...scope,
        runtimeKind: session.runtimeKind,
        runtimeProfileId: session.runtimeKind,
        externalSessionId: session.externalSessionId,
        workingDirectory: session.workingDirectory,
        sessionScope: {
          kind: "workflow" as const,
          workspaceId: harness.workspaceId,
          taskId: task.id,
          role: session.role,
        },
      })),
    ]);
    expect(
      await Effect.runPromise(
        harness.store.getTaskMetadata({ ...harness.scope, taskId: closed.id }),
      ),
    ).toEqual(history);
    await Effect.runPromise(
      harness.store.transitionTask({
        ...harness.scope,
        taskId: closed.id,
        decide: () => Result.succeed({ status: "open", workflowId: "openducktor-spec-plan-build" }),
      }),
    );
    expect(await Effect.runPromise(readRoots(scope))).toContainEqual({
      ...scope,
      runtimeKind: historicalSession.runtimeKind,
      runtimeProfileId: historicalSession.runtimeKind,
      externalSessionId: historicalSession.externalSessionId,
      workingDirectory: historicalSession.workingDirectory,
      sessionScope: {
        kind: "workflow",
        workspaceId: harness.workspaceId,
        taskId: closed.id,
        role: historicalSession.role,
      },
    });
    workspace.closed = true;
    expect(await Effect.runPromise(readRoots(scope))).toEqual([]);
    workspace.closed = false;
    bindings.pop();
    expect(await Effect.runPromise(readRoots(scope))).toEqual([]);
  } finally {
    await harness.cleanup();
  }
});
