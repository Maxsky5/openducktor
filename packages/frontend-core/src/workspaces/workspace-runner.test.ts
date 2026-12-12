import { describe, expect, test } from "bun:test";
import { TEST_RUNNER_ID, testWorkspaceRecordCheckout } from "../test-support/runner-fixture";
import { taskRunnerId } from "./workspace-runner";

describe("taskRunnerId", () => {
  test("a task runs on its own runner, else on the runner of the workspace checkout", () => {
    const otherRunnerId = "00000000-0000-4000-8000-000000000002";
    const workspace = { checkout: testWorkspaceRecordCheckout("/repos/alpha") };

    expect(taskRunnerId({ runnerId: otherRunnerId }, workspace)).toBe(otherRunnerId);
    expect(taskRunnerId({ runnerId: null }, workspace)).toBe(TEST_RUNNER_ID);
    expect(taskRunnerId(null, { checkout: null })).toBeNull();
  });
});
