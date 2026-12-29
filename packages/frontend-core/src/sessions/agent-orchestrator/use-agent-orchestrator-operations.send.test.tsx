import "../../test-support/dom-environment";
import { beforeEach, describe, expect, test } from "bun:test";
import type { HostClient } from "@openducktor/host-client";
import {
  acceptedUserMessageForInput,
  createAgentSessionLiveSnapshotFixture,
  createHookHarness,
  createLiveSessionStreamFixture,
  createTestDependencies,
  unavailableBuildTaskFixture,
  listHarnessSessions,
  AgentRuntimeTestAdapter,
  persistedSessionFixture,
  setupOrchestratorOperationsTestEnvironment,
  taskFixture,
} from "./use-agent-orchestrator-operations.test-helpers";

describe("use-agent-orchestrator-operations send", () => {
  let host: HostClient;

  beforeEach(() => {
    host = setupOrchestratorOperationsTestEnvironment();
  });

  test("keeps public operations stable across unchanged renders", async () => {
    const harness = createHookHarness({
      activeRepo: "/tmp/repo",
      tasks: [taskFixture],
      dependencies: createTestDependencies(host),
    });

    await harness.mount();
    try {
      const firstOperations = harness.getLatest().operations;

      await harness.updateArgs({});

      expect(harness.getLatest().operations).toBe(firstOperations);
    } finally {
      await harness.unmount();
    }
  });

  test("sends to a live session without reattaching when its role is unavailable for new sessions", async () => {
    let sendCalls = 0;

    const originalSendUserMessage = AgentRuntimeTestAdapter.prototype.sendUserMessage;

    AgentRuntimeTestAdapter.prototype.sendUserMessage = async (input) => {
      sendCalls += 1;
      return acceptedUserMessageForInput(input);
    };

    const liveStream = createLiveSessionStreamFixture([createAgentSessionLiveSnapshotFixture()]);

    const harness = createHookHarness({
      activeRepo: "/tmp/repo",
      tasks: [unavailableBuildTaskFixture],
      dependencies: createTestDependencies(
        host,
        {
          agentSessionsListForTasks: async () => [
            { taskId: "task-1", agentSessions: [{ ...persistedSessionFixture }] },
          ],
        },
        liveStream.portOverrides,
      ),
    });

    try {
      await harness.mount();

      const sessionState = await harness.waitFor(
        (state) => listHarnessSessions(state).length === 1,
      );
      const session = listHarnessSessions(sessionState)[0];
      if (!session) {
        throw new Error("Expected loaded session");
      }

      await harness.run(async () => {
        await harness
          .getLatest()
          .operations.sendAgentMessage(session, [{ kind: "text", text: "hello" }]);
      });

      expect(liveStream.getObserveCount()).toBe(1);
      expect(sendCalls).toBe(1);
    } finally {
      await harness.unmount();
      AgentRuntimeTestAdapter.prototype.sendUserMessage = originalSendUserMessage;
    }
  });
});
