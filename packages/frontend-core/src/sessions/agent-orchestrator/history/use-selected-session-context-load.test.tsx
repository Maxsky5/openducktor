import "../../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { PropsWithChildren } from "react";
import { AgentOperationsContext } from "../../session-contexts";
import { createHookHarness } from "../../../test-support/react-hook-harness";
import type { AgentSessionContextLoadTarget } from "../../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../../types/session-slices";
import { useSelectedSessionContextLoad } from "./use-selected-session-context-load";
import { createAgentOperationsFixture } from "../../../test-support/agent-operations-fixture";
import { createAgentSessionFixture } from "../../../test-support/shared-test-fixtures";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const workflowScope = {
  kind: "workflow",
  workspaceId: "workspace-1",
  taskId: "task-1",
  role: "build",
} as const;

const session = (externalSessionId: string) =>
  createAgentSessionFixture({
    externalSessionId,
    sessionAssociation: workflowScope,
    runtimeKind: "codex",
    workingDirectory: "/repo/worktree",
  });

const createWrapper =
  (operations: AgentOperationsContextValue) =>
  ({ children }: PropsWithChildren) => (
    <AgentOperationsContext.Provider value={operations}>{children}</AgentOperationsContext.Provider>
  );

describe("useSelectedSessionContextLoad", () => {
  const repositoryScope = { kind: "repository", workspaceId: "workspace-1" } as const;
  test.each([
    {
      name: "with its workflow scope",
      sessionAssociation: workflowScope,
      expected: { sessionScope: workflowScope },
    },
    {
      name: "without a scope for a runtime-only child session",
      sessionAssociation: { kind: "unbound" } as const,
      expected: {},
    },
    {
      name: "with the repository scope of a live repository session",
      sessionAssociation: repositoryScope,
      expected: { sessionScope: repositoryScope },
    },
  ])("loads the missing context $name", async ({ sessionAssociation, expected }) => {
    const loadAgentSessionContext = mock(
      async (_target: AgentSessionContextLoadTarget) => undefined,
    );
    const harness = createHookHarness(
      useSelectedSessionContextLoad,
      {
        session: { ...session("thread-1"), sessionAssociation },
        runtimeReadinessState: "ready" as const,
      },
      { wrapper: createWrapper(createAgentOperationsFixture({ loadAgentSessionContext })) },
    );

    try {
      await harness.mount();
      await harness.waitFor(() => loadAgentSessionContext.mock.calls.length === 1);
      expect(loadAgentSessionContext.mock.calls[0]?.[0]).toEqual({
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "thread-1",
        runtimeKind: "codex",
        workingDirectory: "/repo/worktree",
        ...expected,
      });
    } finally {
      await harness.unmount();
    }
  });

  test.each([true, false])(
    "loads missing Codex model with retained usage: model present %s",
    async (hasModel) => {
      const loadAgentSessionContext = mock(async () => undefined);
      const operations = createAgentOperationsFixture({ loadAgentSessionContext });
      const wrapper = createWrapper(operations);
      const harness = createHookHarness(
        useSelectedSessionContextLoad,
        {
          session: {
            ...session("thread-1"),
            contextUsage: { totalTokens: 100 },
            selectedModel: hasModel
              ? { runtimeKind: "codex", providerId: "codex", modelId: "gpt-5.4", variant: "high" }
              : null,
          },
          runtimeReadinessState: "ready" as const,
        },
        { wrapper },
      );

      try {
        await harness.mount();
        expect(loadAgentSessionContext).toHaveBeenCalledTimes(hasModel ? 0 : 1);
      } finally {
        await harness.unmount();
      }
    },
  );

  test("returns an actionable error when selected-session context recovery fails", async () => {
    const loadAgentSessionContext = mock(async () => {
      throw new Error("thread resume failed");
    });
    const operations = createAgentOperationsFixture({ loadAgentSessionContext });
    const wrapper = createWrapper(operations);
    const harness = createHookHarness(
      useSelectedSessionContextLoad,
      { session: session("thread-1"), runtimeReadinessState: "ready" as const },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((error) => error !== null);
      expect(harness.getLatest()).toBe(
        'Failed to load context usage for session "thread-1": thread resume failed',
      );
    } finally {
      await harness.unmount();
    }
  });
});
