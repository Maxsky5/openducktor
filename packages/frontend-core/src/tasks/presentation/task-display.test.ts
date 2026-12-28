import { createTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { describe, expect, test } from "bun:test";
import { canDetectTaskPullRequest, canUnlinkTaskPullRequest } from "./task-display";

describe("canDetectTaskPullRequest", () => {
  test("returns false for in-progress tasks without completed builder workflow", () => {
    expect(canDetectTaskPullRequest(createTaskCardFixture({ status: "in_progress" }))).toBe(false);
  });

  test("returns true when the builder workflow is completed", () => {
    expect(
      canDetectTaskPullRequest(
        createTaskCardFixture({
          status: "in_progress",
          agentWorkflows: {
            spec: { required: false, canSkip: true, available: true, completed: false },
            planner: { required: false, canSkip: true, available: true, completed: false },
            build: { required: true, canSkip: false, available: true, completed: true },
            qa: { required: false, canSkip: true, available: false, completed: false },
          },
        }),
      ),
    ).toBe(true);
  });
});

describe("canUnlinkTaskPullRequest", () => {
  test("allows pull request management of an open task without a workflow event", () => {
    expect(canUnlinkTaskPullRequest(createTaskCardFixture({ status: "open" }))).toBe(true);
  });

  test("rejects pull request management of a closed task", () => {
    expect(canUnlinkTaskPullRequest(createTaskCardFixture({ status: "closed" }))).toBe(false);
  });
});
