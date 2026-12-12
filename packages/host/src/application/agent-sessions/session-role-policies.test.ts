import { describe, expect, test } from "bun:test";
import type { TaskWorkflow } from "@openducktor/workflows";
import { createReviewTaskWorkflow } from "@openducktor/workflows/test-support";
import { Effect } from "effect";
import type { AgentSessionControlSummary } from "@openducktor/contracts";
import { workflowRolePolicyOf } from "./session-role-policies";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSessionRolePolicies } from "../../test-support/session-role-policies";

const original = createReviewTaskWorkflow();
const editor = original.roles.find(({ id }) => id === "editor")!;
/** The review workflow after a role save gives the editor write access. */
const changed: TaskWorkflow = {
  ...original,
  role: (role) =>
    role === "editor" ? { ...editor, workspaceAccess: "write" } : original.role(role),
};
const session = (externalSessionId: string | null, workspaceId = "repo") => ({
  workspaceId,
  taskId: "task-1",
  role: "editor",
  externalSessionId,
});

const startedSession = (externalSessionId: string): AgentSessionControlSummary => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
  title: "Editor session",
  startedAt: "2026-11-12T10:00:00.000Z",
  status: "idle",
});

describe("session role policies", () => {
  test("keeps the read policy of a session in its own workspace", () => {
    const policies = createSessionRolePolicies();
    policies.prime(session("session-1", "workspace-a"), original);
    policies.prime(session("session-1", "workspace-b"), changed);

    expect(policies.resolve(session("session-1", "workspace-a"))).toMatchObject({
      readOnly: true,
    });
    expect(policies.resolve(session("session-1", "workspace-b"))).toMatchObject({
      readOnly: false,
    });
  });

  test("rejects a role that the workflow of the task does not declare", () => {
    const policies = createSessionRolePolicies();
    const build = { ...session("session-1"), role: "build" };
    policies.prime(build, original);

    expect(() => policies.resolve(build)).toThrow("build");
  });

  test("rejects a session whose task the server could not read", () => {
    const policies = createSessionRolePolicies();
    policies.prime(session("session-1"), undefined);

    expect(() => policies.resolve(session("session-1"))).toThrow(
      "Task task-1 was not found. Reload the task, then retry.",
    );
  });

  test("rejects a session that has no read policy", () => {
    const policies = createSessionRolePolicies();

    expect(() => policies.resolve(session("session-1"))).toThrow("Reload the task, then retry.");
  });

  test("rejects a new session that has no prepared start", () => {
    const policies = createSessionRolePolicies();

    expect(() => policies.resolve(session(null))).toThrow("Start the session from the task again.");
  });

  test("keeps equal task IDs of two workspaces apart", async () => {
    const policies = createSessionRolePolicies();
    const startIn = (workspaceId: string, workflow: TaskWorkflow) =>
      policies.bind(
        session(null, workspaceId),
        workflowRolePolicyOf(workflow, "editor"),
        Effect.sync(() => {
          // The runtime reads the policy before the new session has an identity.
          expect(policies.resolve(session(null, workspaceId))).toEqual(
            workflowRolePolicyOf(workflow, "editor"),
          );
          return startedSession("session-1");
        }),
      );

    await Effect.runPromise(startIn("workspace-a", original));
    await Effect.runPromise(startIn("workspace-b", changed));

    expect(policies.resolve(session("session-1", "workspace-a"))).toMatchObject({
      readOnly: true,
    });
    expect(policies.resolve(session("session-1", "workspace-b"))).toMatchObject({
      readOnly: false,
    });
    expect(() => policies.resolve(session(null, "workspace-a"))).toThrow(
      "Start the session from the task again.",
    );
  });

  test("gives a resumed session the current policy and restores it when the resume fails", async () => {
    const policies = createSessionRolePolicies();
    policies.prime(session("session-1"), original);
    expect(policies.resolve(session("session-1"))).toMatchObject({ readOnly: true });

    const failed = await Effect.runPromiseExit(
      policies.bind(
        session("session-1"),
        workflowRolePolicyOf(changed, "editor"),
        Effect.suspend(() => {
          expect(policies.resolve(session("session-1"))).toMatchObject({ readOnly: false });
          return Effect.fail("resume failed");
        }),
      ),
    );
    expect(failed._tag).toBe("Failure");
    expect(policies.resolve(session("session-1"))).toMatchObject({ readOnly: true });

    await Effect.runPromise(
      policies.bind(
        session("session-1"),
        workflowRolePolicyOf(changed, "editor"),
        Effect.succeed(startedSession("session-1")),
      ),
    );
    expect(policies.resolve(session("session-1"))).toMatchObject({ readOnly: false });
  });
});
