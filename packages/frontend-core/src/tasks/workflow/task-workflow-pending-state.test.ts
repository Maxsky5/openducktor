import { describe, expect, test } from "bun:test";
import { buildWorkflowPendingState, getApprovingTaskId } from "./task-workflow-pending-state";

const approval = {
  taskId: "TASK-1",
  stage: "approval" as const,
  isSubmitting: false,
  isLoading: false,
};
const completion = {
  taskId: "TASK-2",
  stage: "complete_direct_merge" as const,
  isSubmitting: false,
};

describe("getApprovingTaskId", () => {
  test("names the task while its approval loads or submits", () => {
    expect(getApprovingTaskId(null)).toBeNull();
    expect(getApprovingTaskId(approval)).toBeNull();
    expect(getApprovingTaskId({ ...approval, isLoading: true })).toBe("TASK-1");
    expect(getApprovingTaskId({ ...approval, isSubmitting: true })).toBe("TASK-1");
    expect(getApprovingTaskId(completion)).toBeNull();
    expect(getApprovingTaskId({ ...completion, isSubmitting: true })).toBe("TASK-2");
  });
});

describe("buildWorkflowPendingState", () => {
  test("names only the tasks whose actions submit", () => {
    expect(
      buildWorkflowPendingState({
        isSessionStarting: true,
        taskApprovalModal: { ...approval, isSubmitting: true },
        humanReviewFeedbackModal: { taskId: "TASK-3", isSubmitting: true },
      }),
    ).toEqual({
      isSessionStarting: true,
      approvingTaskId: "TASK-1",
      requestingChangesTaskId: "TASK-3",
    });
    expect(
      buildWorkflowPendingState({
        isSessionStarting: false,
        taskApprovalModal: null,
        humanReviewFeedbackModal: null,
      }),
    ).toEqual({
      isSessionStarting: false,
      approvingTaskId: null,
      requestingChangesTaskId: null,
    });
  });
});
