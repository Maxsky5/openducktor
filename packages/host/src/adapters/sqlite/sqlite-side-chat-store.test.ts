import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SideChat, WorkspaceSession, WorkspaceRef } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { Effect, Result } from "effect";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract.test-support";
import { createSqliteRuntimeHandoffStore } from "./sqlite-runtime-handoffs";
import { createSqliteSideChatStore } from "./sqlite-side-chat-store";
import { createSqliteTaskRepository } from "./sqlite-task-repository";
import {
  createSqliteTaskStoreHarness,
  insertRawTask,
  type SqliteTaskStoreTestHarness,
} from "./sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "./sqlite-workspace-session-store";

const run = Effect.runPromise;
const otherRunnerId = "00000000-0000-4000-8000-000000000002";
describe("saved side chats", () => {
  let h: SqliteTaskStoreTestHarness;
  beforeEach(async () => {
    h = await createSqliteTaskStoreHarness();
  });
  afterEach(async () => {
    await h.cleanup();
  });

  const setup = () => {
    const events: (SideChat | null)[] = [];
    const publishSideChat = (_scope: WorkspaceRef, _id: string, record: SideChat | null) => {
      events.push(record);
    };
    return {
      events,
      scope: h.scope,
      ownershipScope: { catalogRevision: 0, workspaces: [h.scope] },
      side: createSqliteSideChatStore(h.contextProvider, publishSideChat),
      chats: createSqliteWorkspaceSessionStore({ ...h, publishSideChat }),
      tasks: createSqliteTaskRepository({ ...h, publishSideChat }),
      handoffs: createSqliteRuntimeHandoffStore(h.contextProvider),
    };
  };

  test("keeps a unique launch receipt per parent and restores a nested workspace session with the same permissions", async () => {
    const { scope, chats, side, ownershipScope, handoffs } = setup();
    const parent = { ...scope, kind: "workspace_session" as const, sessionId: "parent" };
    const original: WorkspaceSession = {
      id: "parent",
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "codex",
      externalSessionId: "parent-native",
      roleSnapshot: null,
      executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
      selectedModel: null,
      targetBranch: null,
      manualTitle: "Parent",
      generatedTitle: null,
      archivedAt: null,
      createdAt: 1,
      updatedAt: 2,
    };
    await run(chats.create({ ...scope, ownershipScope, session: original }));
    const launch = (id: string, owner = parent) => ({
      id,
      ownershipScope,
      parent: owner,
      child: { ...parent, sessionId: id },
      session: { ...original, id, externalSessionId: id + "-native", manualTitle: "Review" },
      subagent: {
        title: "Review",
        delegation: {
          clientRequestId: "request",
          firstRunId: id + "-run",
          requestFingerprint: "e".repeat(64),
          binding: {
            rolePolicy: { tools: [], readOnly: true },
            native: [{ kind: "claude" as const, policy: {} }],
            mcpTools: [],
          },
        },
      },
    });
    const first = launch("first");
    await run(side.create(first));
    await expect(run(side.create(launch("duplicate")))).rejects.toThrow();
    await run(side.create(launch("second", first.child)));
    expect(await run(side.list(scope))).toEqual([]);
    expect(await run(chats.listIds(scope))).toEqual(["parent"]);
    expect(await run(side.findLaunch(parent, "request"))).toMatchObject({
      link: { title: "Review", subagentId: "first" },
      delegation: first.subagent.delegation,
    });
    const roots = () => run(chats.listLiveSessionRoots({ workspaces: [scope] }));
    expect(
      (await roots()).find((item) => item.externalSessionId === "second-native")?.sessionScope
        .subagent?.binding,
    ).toEqual(first.subagent.delegation.binding);
    expect(
      (await run(chats.listRuntimeOwners(scope))).filter((owner) => owner.delegated),
    ).toHaveLength(2);
    expect(await run(chats.listSideChatIds(parent))).toEqual(["first", "second"]);
    await run(side.accept({ ...scope, id: first.id, firstMessageId: "original" }));
    const previous = first.subagent.delegation.binding;
    const binding = {
      ...previous,
      native: [...previous.native, { kind: "opencode" as const, policy: [] }],
    };
    const commit = {
      chat: first.child,
      acceptedAt: 3,
      model: { runtimeKind: "opencode" as const, providerId: "p", modelId: "m" },
      contextPrefix: null,
      link: {
        runnerId: TEST_RUNNER_ID,
        from: {
          runtimeKind: "codex" as const,
          externalSessionId: "first-native",
          workingDirectory: "/repo",
        },
        to: {
          runtimeKind: "opencode" as const,
          externalSessionId: "next",
          workingDirectory: "/repo",
        },
        firstMessageId: "handoff",
        partialHistory: false,
      },
    };
    await expect(run(handoffs.commit(commit))).rejects.toThrow("permissions");
    await run(handoffs.commit({ ...commit, subagent: { subagentId: first.id, binding } }));
    expect(
      (await roots()).find((item) => item.externalSessionId === "next")?.sessionScope.subagent
        ?.binding,
    ).toEqual(binding);
    expect(await run(side.findLaunch(parent, "request"))).toMatchObject({
      delegation: { ...first.subagent.delegation, binding },
      firstMessageId: "original",
    });
    await run(chats.archive({ ...parent, archivedAt: 4 }));
    expect(await roots()).toEqual([]);
    expect((await run(side.listSubagents(scope))).every((entry) => entry.readOnly)).toBe(true);
    await run(chats.restore({ ...parent, executionTarget: original.executionTarget }));
    expect(await roots()).toHaveLength(3);
  });

  test("workspace ownership survives staging, a copy receipt, archive and restore", async () => {
    const { events, scope, side, chats, ownershipScope, handoffs } = setup();
    const parent = { ...scope, kind: "workspace_session" as const, sessionId: "parent" };
    const child = { ...parent, sessionId: "child" };
    const ref = { ...scope, id: "side" };
    const session: WorkspaceSession = {
      id: "parent",
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "codex",
      externalSessionId: "parent-native",
      roleSnapshot: null,
      executionTarget: {
        kind: "local_worktree",
        workingDirectory: "/repo/work",
        branchName: "fix",
        worktreeState: "present",
      },
      selectedModel: null,
      targetBranch: null,
      manualTitle: null,
      generatedTitle: "Parent",
      archivedAt: null,
      createdAt: 1,
      updatedAt: 2,
    };
    await run(chats.create({ ...scope, ownershipScope, session }));
    const source = {
      runtimeKind: "codex" as const,
      externalSessionId: "parent-native",
      workingDirectory: "/repo/work",
    };
    const member = { ...source, externalSessionId: "child-native" };
    const input = {
      parent,
      child,
      id: ref.id,
      ownershipScope,
      session: {
        ...session,
        id: child.sessionId,
        externalSessionId: member.externalSessionId,
        generatedTitle: "Side chat",
      },
      copy: {
        partialHistory: false,
        context: { source, throughMessageId: "m", visibleBytes: 12, digest: "abc" },
      },
    };
    await expect(
      run(side.create({ ...input, session: { ...input.session, runnerId: otherRunnerId } })),
    ).rejects.toThrow("Reopen the active parent");
    side.stage(ref.id);
    expect(await run(side.create(input))).toMatchObject({ used: false, readOnly: false });
    expect(await run(side.list(scope))).toEqual([]);
    expect(await run(chats.listIds(scope))).toEqual([parent.sessionId]);
    expect((await run(chats.listActive(scope))).map((item) => item.id)).toEqual([parent.sessionId]);
    expect(await run(chats.listSideChatIds(parent))).toEqual([child.sessionId]);
    expect(
      (await run(side.findBySession({ ...scope, runnerId: TEST_RUNNER_ID, ...member })))?.copy,
    ).toEqual(input.copy);
    expect(
      await run(side.findBySession({ ...scope, runnerId: otherRunnerId, ...member })),
    ).toBeNull();
    const prefix = { version: 1 as const, utf8Bytes: 123, digest: "a".repeat(64) };
    expect(
      await run(
        side.accept({
          ...ref,
          firstMessageId: "first",
          copy: { partialHistory: true, context: { member, prefix } },
        }),
      ),
    ).toBe(true);
    expect(await run(side.accept({ ...ref, firstMessageId: "second" }))).toBe(false);
    expect(events).toHaveLength(1);
    expect(await run(side.list(scope, { chats: false, taskIds: ["task"] }))).toEqual([]);
    expect(await run(side.list(scope, { chats: true, taskIds: [] }))).toHaveLength(1);
    expect(
      await run(
        handoffs.prefix({ ...scope, ...member, runnerId: otherRunnerId, candidate: prefix }),
      ),
    ).toBeNull();
    expect(await run(handoffs.prefix({ runnerId: TEST_RUNNER_ID, ...scope, ...member }))).toEqual({
      firstMessageId: "first",
      receipt: prefix,
    });
    expect(
      await run(
        handoffs.prefix({
          runnerId: TEST_RUNNER_ID,
          ...scope,
          ...member,
          externalSessionId: "other",
          candidate: prefix,
        }),
      ),
    ).toEqual({ firstMessageId: "first", receipt: prefix });
    expect(await run(Effect.result(side.discard(ref)))).toMatchObject({ _tag: "Failure" });
    expect(await run(Effect.result(chats.archive({ ...child, archivedAt: 4 })))).toMatchObject({
      _tag: "Failure",
    });
    await run(
      chats.archive({
        ...parent,
        archivedAt: 4,
        executionTarget: {
          kind: "local_worktree",
          workingDirectory: "/repo/work",
          worktreeState: "removed",
          branchName: "fix",
        },
      }),
    );
    expect((await run(chats.listArchived(scope))).map((item) => item.id)).toEqual([
      parent.sessionId,
    ]);
    expect(events.at(-1)).toMatchObject({
      readOnly: true,
      record: { archivedAt: 4, executionTarget: { worktreeState: "removed" } },
    });
    await expect(
      run(side.setTitle({ ...ref, action: "rename", title: "Archived" })),
    ).rejects.toThrow("editable");
    await run(chats.restore({ ...parent, executionTarget: session.executionTarget }));
    expect(await run(side.list(scope))).toMatchObject([
      {
        used: true,
        readOnly: false,
        copy: { partialHistory: true },
        record: { executionTarget: { worktreeState: "present" } },
      },
    ]);
    expect(events.at(-1)).toMatchObject({ readOnly: false });
  });

  test("task children do not consume retention slots and follow the role through a handoff and reset", async () => {
    const { scope, side, tasks, events, ownershipScope, handoffs } = setup();
    await run(tasks.diagnoseRepoStore(scope));
    const taskId = "task";
    const records = Array.from({ length: 100 }, (_, i) =>
      createAgentSessionRecord({ externalSessionId: "root-" + i }),
    );
    const first = records[99]!;
    insertRawTask({
      databasePath: h.databasePath,
      taskId,
      agentSessionsJson: JSON.stringify(records),
    });
    const parent = { ...scope, kind: "task_session" as const, taskId, role: first.role, first };
    const session = { ...first, externalSessionId: "side-native" };
    const child = { ...parent, first: session };
    const input = { id: "side", parent, child, session, ownershipScope };
    side.stage(input.id);
    await run(side.create(input));
    await run(
      tasks.recordAgentSessionActivity({ ...scope, identity: session, occurredAt: Date.now() }),
    );
    expect(events).toHaveLength(0);
    side.unstage(input.id);
    const roots = () => run(tasks.getTaskMetadata({ ...scope, taskId, rootsOnly: true }));
    expect((await roots()).agentSessions).toHaveLength(100);
    expect((await run(tasks.getTaskMetadata(parent))).agentSessions).toHaveLength(101);
    await run(
      tasks.upsertAgentSession({
        ...parent,
        ownershipScope,
        session: { ...first, externalSessionId: "new", startedAt: "2026-06-11T00:00:00Z" },
      }),
    );
    expect((await roots()).agentSessions).toContainEqual(first);
    const to = {
      runtimeKind: "claude" as const,
      externalSessionId: "destination",
      workingDirectory: first.workingDirectory,
    };
    const model = { runtimeKind: "claude" as const, providerId: "claude", modelId: "opus" };
    await run(
      handoffs.commit({
        chat: child,
        model,
        acceptedAt: Date.now(),
        contextPrefix: null,
        link: {
          runnerId: TEST_RUNNER_ID,
          from: session,
          to,
          partialHistory: false,
          firstMessageId: "accepted",
        },
      }),
    );
    const title = "Project review findings";
    await run(side.setTitle({ ...scope, id: input.id, title, action: "rename" }));
    const stale = { ...scope, id: input.id, expectedTitle: "Side chat", title: "Late answer" };
    await run(side.setTitle({ ...stale, action: "automatic" }));
    await expect(run(side.setTitle({ ...stale, action: "regenerate" }))).rejects.toThrow(
      "name changed",
    );
    expect(events.at(-1)).toMatchObject({ id: input.id, title });
    expect(await run(side.list(scope))).toMatchObject([
      {
        used: true,
        title,
        records: [{ externalSessionId: "side-native" }, { externalSessionId: "destination" }],
      },
    ]);
    expect(await run(side.list(scope, { chats: true, taskIds: ["other"] }))).toEqual([]);
    expect(await run(side.list(scope, { chats: false, taskIds: [taskId] }))).toHaveLength(1);
    expect(
      (await run(side.findBySession({ ...scope, runnerId: TEST_RUNNER_ID, ...to })))
        ?.firstMessageId,
    ).toBe("accepted");
    expect(await run(side.findBySession({ ...scope, runnerId: otherRunnerId, ...to }))).toBeNull();
    const [listed] = await run(
      tasks.listAgentSessionsForTasks({ ...scope, taskIds: [taskId], rootsOnly: true }),
    );
    expect(listed?.agentSessions).toEqual((await roots()).agentSessions);
    expect(
      listed?.agentSessions.some((item) => item.externalSessionId === to.externalSessionId),
    ).toBe(false);
    let occurredAt = Date.now();
    for (const status of ["closed", "open"]) {
      await run(
        tasks.transitionTask({
          ...scope,
          taskId,
          decide: () => Result.succeed({ status, workflowId: "openducktor-spec-plan-build" }),
        }),
      );
      expect(events.at(-1)).toMatchObject({ id: input.id, readOnly: status === "closed" });
      if (status === "closed")
        await expect(
          run(side.setTitle({ ...scope, id: input.id, action: "rename", title: "Closed" })),
        ).rejects.toThrow("editable");
      occurredAt += 1;
      await run(
        tasks.recordAgentSessionActivity({
          ...scope,
          identity: { ...to, runnerId: TEST_RUNNER_ID },
          occurredAt,
        }),
      );
      expect(events.at(-1)).toMatchObject({
        title,
        readOnly: status === "closed",
        records: [{ handoff: { links: [{ to }] } }, { lastActivityAt: occurredAt }],
      });
      expect(events.at(-1)).toEqual(await run(side.get({ ...scope, id: input.id })));
    }
    await run(tasks.clearAgentSessionsByRoles({ ...parent, roles: ["qa"] }));
    expect(await run(side.list(scope))).toHaveLength(1);
    await run(tasks.clearAgentSessionsByRoles({ ...parent, roles: [first.role] }));
    expect(events.at(-1)).toBeNull();
    expect(await run(side.list(scope))).toHaveLength(0);
  });

  test("invalid links roll back new owners and discard removes only an unused child", async () => {
    const { scope, side, tasks, ownershipScope } = setup();
    await run(tasks.diagnoseRepoStore(scope));
    const first = createAgentSessionRecord();
    const taskId = "task";
    insertRawTask({
      databasePath: h.databasePath,
      taskId,
      agentSessionsJson: JSON.stringify([first]),
    });
    const parent = { ...scope, kind: "task_session" as const, taskId, role: first.role, first };
    const session = { ...first, externalSessionId: "side" };
    const child = { ...parent, first: session };
    const input = { id: "one", parent, child, session, ownershipScope };
    await run(side.create(input));
    const another = { ...first, externalSessionId: "another" };
    const duplicate = { ...input, child: { ...parent, first: another }, session: another };
    expect((await run(Effect.result(side.create(duplicate))))._tag).toBe("Failure");
    expect(
      (await run(Effect.result(side.create({ ...duplicate, id: "two", parent: child }))))._tag,
    ).toBe("Failure");
    expect(
      (
        await run(
          Effect.result(
            side.create({ ...duplicate, id: "two", parent: { ...parent, workspaceId: "other" } }),
          ),
        )
      )._tag,
    ).toBe("Failure");
    await run(side.discard({ ...scope, id: input.id }));
    expect((await run(tasks.getTaskMetadata(parent))).agentSessions).toEqual([first]);
    await run(side.create(input));
    await run(side.accept({ ...scope, id: input.id, firstMessageId: "accepted" }));
    await run(tasks.deleteTask({ ...scope, taskId }));
    expect(await run(side.list(scope))).toEqual([]);
  });
});
