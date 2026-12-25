import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import type { AutopilotFailedOutcome } from "@openducktor/frontend-core/autopilot/autopilot-recovery";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createHeldOutcomeRecoveries, heldOutcomeRecoveriesOf } from "./held-outcome-recoveries";

const failed = ({
  outcomeId = "outcome-1",
  taskId = "TASK-1",
  recoverable = true,
}: { outcomeId?: string; taskId?: string; recoverable?: boolean } = {}): AutopilotFailedOutcome => {
  const outcome: AutopilotFailedOutcome = {
    kind: "failed",
    outcomeId,
    workspaceId: "ws-1",
    task: { id: taskId, title: "Export" },
    workflowId: "openducktor-spec-plan-build",
    eventId: "taskRejectedByQa",
    actionId: "startReviewQaFeedbacks",
    actionLabel: "Start Builder QA feedback",
    occurredAt: "2026-10-10T00:00:00.000Z",
    message: "The first message did not reach the session.",
  };
  if (recoverable) {
    outcome.launch = {
      workspaceId: "ws-1",
      taskId,
      role: "build",
      status: "failed",
      session: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "s-1",
        runtimeKind: "opencode",
        workingDirectory: "/wt/task-1",
        startedAt: "2026-10-10T00:00:00.000Z",
        status: "idle",
      },
      unsentInstruction: [{ kind: "text", text: "Start the build." }],
    };
  }
  return outcome;
};

describe("held outcome recoveries", () => {
  test("keeps one recovery for each failed launch with an unsent first message", () => {
    const recoveries = createHeldOutcomeRecoveries();
    const outcome = failed();
    const first = recoveries.recoveryOf(outcome);
    expect(first?.session.externalSessionId).toBe("s-1");
    expect(recoveries.recoveryOf(outcome)).toBe(first);
    expect(
      recoveries.recoveryOf(failed({ outcomeId: "outcome-2", recoverable: false })),
    ).toBeNull();
  });

  test("keeps the recoveries of a connection apart from other connections", () => {
    const connection = createTestClientConnection({});
    expect(heldOutcomeRecoveriesOf(connection)).toBe(heldOutcomeRecoveriesOf(connection));
    expect(heldOutcomeRecoveriesOf(createTestClientConnection({}))).not.toBe(
      heldOutcomeRecoveriesOf(connection),
    );
  });
});
