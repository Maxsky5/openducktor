import { describe, expect, test } from "bun:test";
import { createSettingsSnapshotFixture } from "../../../test-support/shared-test-fixtures";
import {
  resolveAgentSessionRuntimePolicyFromSnapshot,
  resolveRuntimeSessionContextRef,
} from "./session-runtime-policy";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

describe("session runtime policy", () => {
  test("uses the Codex default policy for repository scope", () => {
    const defaults = createSettingsSnapshotFixture();
    const snapshot = createSettingsSnapshotFixture({
      agentRuntimes: {
        ...defaults.agentRuntimes,
        codex: {
          ...defaults.agentRuntimes.codex,
          enabled: true,
          defaults: {
            sandboxMode: "workspace-write",
            approvalPolicy: "on-request",
            approvalsReviewer: "auto_review",
            commandNetworkAccess: true,
          },
          roleOverrides: {
            build: { sandboxMode: "danger-full-access" },
          },
        },
      },
    });

    expect(
      resolveAgentSessionRuntimePolicyFromSnapshot({
        runtimeKind: "codex",
        sessionScope: { kind: "repository", workspaceId: "workspace-1" },
        snapshot,
      }),
    ).toEqual({
      kind: "codex",
      policy: {
        sandboxMode: "workspace-write",
        approvalPolicy: "on-request",
        approvalsReviewer: "auto_review",
        approvalsReviewerApplies: true,
        commandNetworkAccess: true,
      },
    });
  });

  test("gives an Antigravity session a policy without settings", () => {
    expect(
      resolveAgentSessionRuntimePolicyFromSnapshot({
        runtimeKind: "antigravity",
        sessionScope: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "qa",
        },
        snapshot: createSettingsSnapshotFixture(),
      }),
    ).toEqual({ kind: "antigravity" });
  });

  test("does not infer repository scope for an unbound session", async () => {
    const ref = await resolveRuntimeSessionContextRef(
      "/repo",
      {
        identity: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "unbound-session",
          runtimeKind: "opencode",
          workingDirectory: "/repo",
        },
        sessionAssociation: { kind: "unbound" },
        selectedModel: null,
      },
      async () => createSettingsSnapshotFixture(),
    );

    expect(ref).not.toHaveProperty("sessionScope");
  });

  test("forwards repository scope from the session association", async () => {
    const ref = await resolveRuntimeSessionContextRef(
      "/repo",
      {
        identity: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "repository-session",
          runtimeKind: "opencode",
          workingDirectory: "/repo",
        },
        sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
        selectedModel: null,
      },
      async () => createSettingsSnapshotFixture(),
    );

    expect(ref.sessionScope).toEqual({ kind: "repository", workspaceId: "workspace-1" });
  });

  test("forwards workflow scope from the session association", async () => {
    const ref = await resolveRuntimeSessionContextRef(
      "/repo",
      {
        identity: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "workflow-session",
          runtimeKind: "opencode",
          workingDirectory: "/repo",
        },
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
        selectedModel: null,
      },
      async () => createSettingsSnapshotFixture(),
    );

    expect(ref.sessionScope).toEqual({
      kind: "workflow",
      workspaceId: "workspace-1",
      taskId: "task-1",
      role: "build",
    });
  });
});
