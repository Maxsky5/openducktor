import { describe, expect, test } from "bun:test";
import { HostInvokeError } from "@openducktor/host-client";
import {
  taskAssetFailureFromError,
  taskAssetFailureRequiresLock,
  taskMutationErrorMessage,
} from "./task-asset-failure-recovery";

describe("task asset failure recovery", () => {
  test("retains structured partial-state details for task mutation recovery", () => {
    const error = new HostInvokeError("Task creation failed", {
      kind: "task_asset",
      taskAssetFailure: {
        operation: "create",
        code: "partial_state",
        taskId: "created-task",
        assetIds: ["550e8400-e29b-41d4-a716-446655440000"],
        failedPhase: "compensate_create",
        durableState: "created_partial",
        retryAllowed: false,
        message: "Refresh before continuing.",
      },
    });

    const failure = taskAssetFailureFromError(error);
    expect(failure).not.toBeNull();
    expect(taskAssetFailureRequiresLock(failure)).toBe(true);
    const message = taskMutationErrorMessage(error);
    expect(message).toContain("created-task");
    expect(message).toContain("550e8400-e29b-41d4-a716-446655440000");
    expect(message).toContain("compensate_create");
    expect(message).toContain("created_partial");
    expect(message).toContain("Retry: blocked until refresh");
  });
});
