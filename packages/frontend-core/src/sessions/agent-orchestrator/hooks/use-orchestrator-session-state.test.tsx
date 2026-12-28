import { createTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import "../../../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { getSessionHistoryFreshnessTracker } from "../../../queries/agent-session-history-freshness-tracker";
import { createHookHarness as createSharedHookHarness } from "../../../test-support/react-hook-harness";
import { useOrchestratorSessionState } from "./use-orchestrator-session-state";

const taskFixture = createTaskCardFixture();

type HookArgs = Omit<Parameters<typeof useOrchestratorSessionState>[0], "historyFreshness">;

const createHookHarness = (initialArgs: HookArgs) => {
  const historyFreshness = getSessionHistoryFreshnessTracker(new QueryClient());
  return createSharedHookHarness(
    (args: HookArgs) => useOrchestratorSessionState({ ...args, historyFreshness }),
    initialArgs,
  );
};

describe("agent-orchestrator/hooks/use-orchestrator-session-state", () => {
  test("keeps task refs synchronized with latest hook inputs", async () => {
    const nextTask = createTaskCardFixture({ id: "task-2", title: "Task 2" });
    const harness = createHookHarness({
      workspaceId: "repo-a",
      tasks: [taskFixture],
    });

    try {
      await harness.mount();

      expect(harness.getLatest().taskRef.current).toEqual([taskFixture]);
      await harness.update({
        workspaceId: "repo-a",
        tasks: [nextTask],
      });

      expect(harness.getLatest().taskRef.current).toEqual([nextTask]);
    } finally {
      await harness.unmount();
    }
  });

  test("invalidates controller work and clears turn state on unmount", async () => {
    const harness = createHookHarness({
      workspaceId: "repo-a",
      tasks: [taskFixture],
    });

    try {
      await harness.mount();

      const hook = harness.getLatest();
      const { timing } = hook.sessionTurnState;
      timing.recordTurnUserMessageTimestamp("session-1", 111);
      expect(timing.readTurnUserMessageStartedAtMs("session-1")).toBe(111);

      const before = hook.repoEpochRef.current;
      await harness.unmount();
      expect(hook.repoEpochRef.current).toBeGreaterThan(before);
      expect(hook.currentWorkspaceIdRef.current).toBeNull();
      expect(timing.readTurnUserMessageStartedAtMs("session-1")).toBeUndefined();
    } finally {
      await harness.unmount();
    }
  });
});
