import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { expect, test } from "bun:test";
import { notificationRouteSessionIdentity } from "./notification-route-state";

const session = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  workingDirectory: "/repo/worktree",
  externalSessionId: "same-native-id",
} as const;
const state = {
  notificationTarget: {
    type: "agent_session" as const,
    workspaceId: "workspace-1",
    taskId: "task",
    session,
  },
};

test("reads the full identity only for the matching workspace, task, and URL session", () => {
  expect(
    notificationRouteSessionIdentity(
      state.notificationTarget,
      "workspace-1",
      "task",
      "same-native-id",
    ),
  ).toEqual(session);
  expect(
    notificationRouteSessionIdentity(
      state.notificationTarget,
      "workspace-other",
      "task",
      "same-native-id",
    ),
  ).toBeNull();
  expect(
    notificationRouteSessionIdentity(
      state.notificationTarget,
      "workspace-1",
      "other",
      "same-native-id",
    ),
  ).toBeNull();
  expect(
    notificationRouteSessionIdentity(state.notificationTarget, "workspace-1", "task", "other"),
  ).toBeNull();
});
