import { describe, expect, test } from "bun:test";
import { CodexSubagentLinkState } from "./codex-subagent-link-state";

describe("CodexSubagentLinkState", () => {
  test("clears the previous reply when a child restarts and finishes without a reply", () => {
    const subagents = new CodexSubagentLinkState();
    const child = { parentThreadId: "parent", childThreadId: "child" };
    const first = subagents.upsertLink({
      ...child,
      itemId: "wait-1",
      status: "completed",
      responsePreview: "First answer",
      endedAtMs: 100,
    });
    const restarted = subagents.upsertLink({
      ...child,
      itemId: "resume",
      status: "running",
      allowStatusRestart: true,
      startedAtMs: 200,
    });
    const completed = subagents.upsertLink({
      ...child,
      itemId: "wait-2",
      status: "completed",
      endedAtMs: 300,
    });

    expect(first.responsePreview).toBe("First answer");
    expect(restarted.responsePreview).toBeUndefined();
    expect(completed.responsePreview).toBeUndefined();
  });

  test("restarts a terminal child only for an explicit new activity transition", () => {
    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-1",
      status: "error",
      error: "First turn failed",
      endedAtMs: 100,
    });

    const staleRunning = subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "stale-snapshot",
      status: "running",
    });
    const restarted = subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "followup-1",
      status: "running",
      allowStatusRestart: true,
      startedAtMs: 200,
    });

    expect(staleRunning).toMatchObject({ status: "error", error: "First turn failed" });
    expect(restarted.status).toBe("running");
    expect(restarted).not.toHaveProperty("error");
  });

  test("restarts a child completed by a snapshot only for newer activity", () => {
    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-1",
      status: "running",
      startedAtMs: 200,
    });
    subagents.recordThread(
      {
        id: "child-thread",
        cwd: "/repo",
        startedAt: "1970-01-01T00:00:00.200Z",
        updatedAtMs: 250,
        title: "Child thread",
        parentThreadId: "parent-thread",
        status: { classification: "idle" },
        agentNickname: null,
        agentRole: null,
        subAgentSource: null,
      },
      "runtime-1",
    );

    const staleRestart = subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "stale-resume",
      status: "running",
      allowStatusRestart: true,
      startedAtMs: 100,
    });
    const restarted = subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "new-resume",
      status: "running",
      allowStatusRestart: true,
      startedAtMs: 300,
    });

    expect(staleRestart).toMatchObject({ status: "completed", startedAtMs: 200 });
    expect(restarted).toMatchObject({ status: "running", startedAtMs: 300 });
  });

  test("keeps an inventory-completed child terminal for delayed restart evidence", () => {
    const subagents = new CodexSubagentLinkState();
    subagents.recordThread(
      {
        id: "child-thread",
        cwd: "/repo",
        startedAt: "1970-01-01T00:00:00.100Z",
        updatedAtMs: 200,
        title: "Child thread",
        parentThreadId: "parent-thread",
        status: { classification: "idle" },
        agentNickname: null,
        agentRole: null,
        subAgentSource: null,
      },
      "runtime-1",
    );

    const delayedRestart = subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "delayed-restart",
      status: "running",
      allowStatusRestart: true,
      startedAtMs: 150,
    });

    expect(delayedRestart).toMatchObject({ status: "completed", endedAtMs: 200 });
  });

  test("lets newer active inventory reopen an inventory-completed child", () => {
    const subagents = new CodexSubagentLinkState();
    const thread = {
      id: "child-thread",
      cwd: "/repo",
      startedAt: "1970-01-01T00:00:00.100Z",
      title: "Child thread",
      parentThreadId: "parent-thread",
      agentNickname: null,
      agentRole: null,
      subAgentSource: null,
    };
    subagents.recordThread(
      {
        ...thread,
        updatedAtMs: 200,
        status: { classification: "idle" },
      },
      "runtime-1",
    );

    subagents.recordThread(
      {
        ...thread,
        updatedAtMs: 300,
        status: { classification: "running" },
      },
      "runtime-1",
    );

    expect(subagents.statusForChild("child-thread", "runtime-1")).toBe("running");
  });

  test("does not restart untimed failed or cancelled children", () => {
    for (const status of ["error", "cancelled"] as const) {
      const subagents = new CodexSubagentLinkState();
      const initialLink = {
        runtimeId: "runtime-1",
        parentThreadId: "parent-thread",
        childThreadId: "child-thread",
        itemId: "spawn-1",
        status,
      };

      if (status === "error") {
        initialLink.error = "First turn failed";
      }

      subagents.upsertLink(initialLink);

      const staleRunning = subagents.upsertLink({
        runtimeId: "runtime-1",
        parentThreadId: "parent-thread",
        childThreadId: "child-thread",
        itemId: "resume-1",
        status: "running",
        allowStatusRestart: true,
        startedAtMs: 200,
      });

      expect(staleRunning.status).toBe(status);
      if (status === "error") {
        expect(staleRunning.error).toBe("First turn failed");
      }
    }
  });

  test("does not restart failed or cancelled children without a known end", () => {
    for (const status of ["error", "cancelled"] as const) {
      const subagents = new CodexSubagentLinkState();
      subagents.upsertLink({
        runtimeId: "runtime-1",
        parentThreadId: "parent-thread",
        childThreadId: "child-thread",
        itemId: "spawn-1",
        status,
        startedAtMs: 100,
      });

      const staleRunning = subagents.upsertLink({
        runtimeId: "runtime-1",
        parentThreadId: "parent-thread",
        childThreadId: "child-thread",
        itemId: "resume-1",
        status: "running",
        allowStatusRestart: true,
        startedAtMs: 200,
      });

      expect(staleRunning.status).toBe(status);
    }
  });

  test("walks only the requested runtime's routed descendant subtree", () => {
    const subagents = new CodexSubagentLinkState();
    for (const [runtimeId, parentThreadId, childThreadId] of [
      ["runtime-1", "parent-thread", "child-thread"],
      ["runtime-1", "child-thread", "grandchild-thread"],
      ["runtime-1", "unrelated-parent", "unrelated-child"],
      ["runtime-2", "parent-thread", "child-thread"],
      ["runtime-2", "child-thread", "grandchild-thread"],
    ] as const) {
      subagents.upsertLink({
        runtimeId,
        parentThreadId,
        childThreadId,
        itemId: `spawn-${childThreadId}`,
        status: "running",
      });
    }

    const descendants = subagents.descendantRoutesForParent(
      "parent-thread",
      "runtime-1",
      () => true,
    );

    expect(descendants.map((route) => route.childExternalSessionId)).toEqual([
      "child-thread",
      "grandchild-thread",
    ]);
  });

  test("stops descendant traversal at a retained child boundary", () => {
    const subagents = new CodexSubagentLinkState();
    for (const [parentThreadId, childThreadId] of [
      ["parent-thread", "retained-child"],
      ["retained-child", "owned-grandchild"],
    ] as const) {
      subagents.upsertLink({
        runtimeId: "runtime-1",
        parentThreadId,
        childThreadId,
        itemId: `spawn-${childThreadId}`,
        status: "running",
      });
    }

    const descendants = subagents.descendantRoutesForParent(
      "parent-thread",
      "runtime-1",
      (route) => route.childExternalSessionId !== "retained-child",
    );

    expect(descendants).toEqual([]);
  });

  test("terminates descendant traversal when routed links form a cycle", () => {
    const subagents = new CodexSubagentLinkState();
    for (const [parentThreadId, childThreadId] of [
      ["parent-thread", "child-thread"],
      ["child-thread", "parent-thread"],
    ] as const) {
      subagents.upsertLink({
        runtimeId: "runtime-1",
        parentThreadId,
        childThreadId,
        itemId: `spawn-${childThreadId}`,
        status: "running",
      });
    }

    const descendants = subagents.descendantRoutesForParent(
      "parent-thread",
      "runtime-1",
      () => true,
    );

    expect(descendants.map((route) => route.childExternalSessionId)).toEqual(["child-thread"]);
  });

  test("clears links for one runtime without deleting matching thread ids in another runtime", () => {
    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-1",
      status: "running",
    });
    subagents.upsertLink({
      runtimeId: "runtime-2",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-2",
      status: "running",
    });

    subagents.clearSession("parent-thread", "runtime-1");

    expect(subagents.routeForChild("child-thread", "runtime-1")).toBeNull();
    expect(subagents.routeForChild("child-thread", "runtime-2")).toMatchObject({
      parentExternalSessionId: "parent-thread",
      childExternalSessionId: "child-thread",
      runtimeId: "runtime-2",
    });
  });

  test("clears provisional links without deleting the same correlation in another runtime", () => {
    const subagents = new CodexSubagentLinkState();
    for (const runtimeId of ["runtime-1", "runtime-2"]) {
      subagents.upsertLink({
        runtimeId,
        parentThreadId: "parent-thread",
        itemId: "spawn-1",
        status: "running",
      });
    }

    subagents.clearSession("parent-thread", "runtime-1");

    expect(
      subagents.failUnlinkedSpawnsForParent("parent-thread", "runtime-2", "Spawn failed"),
    ).toHaveLength(1);
  });

  test("clears a displaced provisional correlation before its item id is reused", () => {
    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      itemId: "spawn-1",
      status: "pending",
    });
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-1",
      status: "running",
    });
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      itemId: "spawn-2",
      status: "running",
      prompt: "stale prompt",
    });
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-2",
      status: "running",
    });

    subagents.clearSession("parent-thread", "runtime-1");

    const indexes = subagents satisfies {
      linksByCorrelationKey: Map<string, unknown>;
      linksByParentKey: Map<string, unknown>;
      linksByChildThreadId: Map<string, unknown>;
      provisionalByParentKey: Map<string, unknown>;
    };
    const clearedIndexSizes = {
      correlations: indexes.linksByCorrelationKey.size,
      parents: indexes.linksByParentKey.size,
      children: indexes.linksByChildThreadId.size,
      provisionals: indexes.provisionalByParentKey.size,
    };
    const reused = subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      itemId: "spawn-2",
      status: "pending",
    });

    expect(reused.status).toBe("pending");
    expect(reused).not.toHaveProperty("prompt");
    expect(clearedIndexSizes).toEqual({
      correlations: 0,
      parents: 0,
      children: 0,
      provisionals: 0,
    });
  });

  test("ignores an explicit restart older than the terminal lifecycle", () => {
    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-1",
      status: "error",
      error: "Finished",
      endedAtMs: 200,
    });

    const staleRestart = subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "resume-1",
      status: "running",
      allowStatusRestart: true,
      startedAtMs: 100,
    });

    expect(staleRestart).toMatchObject({ status: "error", error: "Finished", endedAtMs: 200 });
  });

  test("keeps the first start and end of a run until an explicit restart", () => {
    const subagents = new CodexSubagentLinkState();
    const child = {
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
    };
    const snapshot = (classification: "active" | "idle", updatedAtMs: number) =>
      subagents.recordThread(
        {
          id: "child-thread",
          cwd: "/repo",
          startedAt: "1970-01-01T00:00:00.100Z",
          updatedAtMs,
          title: "Child thread",
          parentThreadId: "parent-thread",
          status: { classification },
          agentNickname: null,
          agentRole: null,
          subAgentSource: null,
        },
        "runtime-1",
      );

    subagents.upsertLink({ ...child, itemId: "spawn", status: "running", startedAtMs: 100 });
    const firstWait = subagents.upsertLink({
      ...child,
      itemId: "wait-1",
      status: "running",
      startedAtMs: 300,
    });
    snapshot("active", 350);
    const secondWait = subagents.upsertLink({
      ...child,
      itemId: "wait-2",
      status: "completed",
      startedAtMs: 400,
      endedAtMs: 500,
    });
    const lateEnd = subagents.upsertLink({
      ...child,
      itemId: "wait-1",
      status: "completed",
      startedAtMs: 300,
      endedAtMs: 320,
    });
    const closed = subagents.upsertLink({
      ...child,
      itemId: "close",
      status: "completed",
      startedAtMs: 550,
      endedAtMs: 560,
    });
    const restarted = subagents.upsertLink({
      ...child,
      itemId: "resume",
      status: "running",
      allowStatusRestart: true,
      startedAtMs: 600,
    });
    snapshot("active", 650);

    expect(firstWait).toMatchObject({ status: "running", startedAtMs: 100 });
    expect(secondWait).toMatchObject({ status: "completed", startedAtMs: 100, endedAtMs: 500 });
    expect(lateEnd).toMatchObject({ startedAtMs: 100, endedAtMs: 500 });
    expect(closed).toMatchObject({ startedAtMs: 100, endedAtMs: 500 });
    expect(restarted).toMatchObject({ status: "running", startedAtMs: 600 });
    expect(restarted).not.toHaveProperty("endedAtMs");
    expect(
      subagents.upsertLink({ ...child, itemId: "wait-3", status: "running", startedAtMs: 700 }),
    ).toMatchObject({ startedAtMs: 600 });
  });

  test.each([
    {
      name: "the spawn prompt before the task name and the thread name",
      names: {
        spawnPrompt: "  Review\n the adapter ",
        taskName: "review_code",
        threadName: "Thread",
      },
      expected: { description: "Review the adapter" },
    },
    {
      name: "the task name before the thread name",
      names: { taskName: "review_code", threadName: "Thread" },
      expected: { description: "review_code" },
    },
    {
      name: "the thread name",
      names: { threadName: "Thread" },
      expected: { description: "Thread" },
    },
    {
      name: "the nickname with the role",
      names: { agentNickname: "Raman", agentRole: "explorer" },
      expected: { agent: "Raman (explorer)" },
    },
    { name: "the nickname", names: { agentNickname: "Raman" }, expected: { agent: "Raman" } },
    { name: "the role", names: { agentRole: "explorer" }, expected: { agent: "explorer" } },
  ])("names a subagent from $name", ({ names, expected }) => {
    const part = new CodexSubagentLinkState().upsertLink({
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn",
      status: "running",
      names,
    });

    expect(part.description).toBe(expected.description);
    expect(part.agent).toBe(expected.agent);
  });

  test("cuts a long description and keeps the name sources across later updates", () => {
    const subagents = new CodexSubagentLinkState();
    const child = { parentThreadId: "parent-thread", childThreadId: "child-thread" };
    subagents.upsertLink({
      ...child,
      itemId: "started",
      status: "running",
      names: { spawnPrompt: "x".repeat(200), agentNickname: "Raman", agentRole: "explorer" },
    });
    const later = subagents.upsertLink({
      ...child,
      itemId: "completed",
      status: "completed",
      names: { taskName: "review_code", agentRole: "explorer" },
    });

    expect(later.description).toBe(`${"x".repeat(137)}...`);
    expect(later.agent).toBe("Raman (explorer)");
  });

  test("names a snapshot child from its agent path and profile, never its title", () => {
    const subagents = new CodexSubagentLinkState();
    const snapshot = {
      id: "child-thread",
      cwd: "/repo",
      startedAt: "1970-01-01T00:00:00.100Z",
      updatedAtMs: 200,
      title: "A preview of the child thread",
      parentThreadId: "parent-thread",
      status: { classification: "active" as const },
      agentNickname: null,
      agentRole: null,
      subAgentSource: {
        parentThreadId: "parent-thread",
        depth: 1,
        agentPath: "/root/review_code",
        agentNickname: "Dalton",
        agentRole: "explorer",
      },
    };
    subagents.recordThread(snapshot);
    const roleOnly = subagents.upsertLink({
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "completed",
      status: "completed",
      names: { agentRole: "explorer" },
    });

    expect(roleOnly).toMatchObject({ description: "review_code", agent: "Dalton (explorer)" });
  });

  test("fails only active provisional spawns in the requested parent runtime", () => {
    const subagents = new CodexSubagentLinkState();
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      itemId: "orphaned-spawn",
      status: "running",
      prompt: "Explore the repository",
    });
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      childThreadId: "linked-child",
      itemId: "linked-spawn",
      status: "running",
    });
    subagents.upsertLink({
      runtimeId: "runtime-2",
      parentThreadId: "parent-thread",
      itemId: "other-runtime-spawn",
      status: "running",
    });
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      itemId: "already-failed-spawn",
      status: "error",
      error: "Codex reported the failure.",
    });
    subagents.upsertLink({
      runtimeId: "runtime-1",
      parentThreadId: "parent-thread",
      itemId: "completed-without-child",
      status: "completed",
    });

    const failed = subagents.failUnlinkedSpawnsForParent(
      "parent-thread",
      "runtime-1",
      "Codex ended this subagent spawn without creating a session.",
    );

    expect(failed).toEqual([
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:orphaned-spawn",
        status: "error",
        error: "Codex ended this subagent spawn without creating a session.",
        prompt: "Explore the repository",
      }),
      expect.objectContaining({
        correlationKey: "codex-subagent:parent-thread:completed-without-child",
        status: "error",
        error: "Codex ended this subagent spawn without creating a session.",
      }),
    ]);
    expect(subagents.statusForChild("linked-child", "runtime-1")).toBe("running");
    expect(
      subagents.failUnlinkedSpawnsForParent("parent-thread", "runtime-2", "Other failure"),
    ).toHaveLength(1);
  });
});
