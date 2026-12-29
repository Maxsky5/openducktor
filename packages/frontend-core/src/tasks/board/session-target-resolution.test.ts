import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import { agentSessionRecordFixture } from "../../test-support/agent-session-record-fixture";
import type { KanbanTaskSession } from "./kanban-task-activity";
import {
  resolveHistoricalSessionRoles,
  resolvePreferredActiveSession,
  resolveSessionTargetOptions,
} from "./session-target-resolution";

const activeSession = (
  externalSessionId: string,
  overrides: Partial<KanbanTaskSession>,
): KanbanTaskSession => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
  role: "build",
  activityState: "running",
  ...overrides,
});

describe("session-target-resolution", () => {
  test("returns historical roles in reverse-chronological unique order", () => {
    const historicalSessions = [
      agentSessionRecordFixture("external-build-newer", {
        startedAt: "2026-03-21T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/build",
      }),
      agentSessionRecordFixture("external-spec", {
        role: "spec",
        startedAt: "2026-03-20T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/spec",
      }),
      agentSessionRecordFixture("external-build-older", {
        startedAt: "2026-03-19T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/build-older",
      }),
    ];

    expect(resolveHistoricalSessionRoles(historicalSessions)).toEqual(["build", "spec"]);
  });

  test("prefers newest active session when activity states are equally ranked", () => {
    const sessions = [
      activeSession("build-older", {
        startedAt: "2026-03-20T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/build-older",
      }),
      activeSession("build-newer", {
        startedAt: "2026-03-21T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/build-newer",
      }),
    ];

    expect(resolvePreferredActiveSession(sessions, "build")?.externalSessionId).toBe("build-newer");
  });

  test("prefers waiting-input session over running/starting sessions", () => {
    const sessions = [
      activeSession("build-running", {
        startedAt: "2026-03-21T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/build-running",
      }),
      activeSession("build-starting", {
        startedAt: "2026-03-22T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/build-starting",
        activityState: "starting",
      }),
      activeSession("build-waiting", {
        startedAt: "2026-03-20T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/build-waiting",
        activityState: "waiting_input",
      }),
    ];

    expect(resolvePreferredActiveSession(sessions, "build")?.externalSessionId).toBe(
      "build-waiting",
    );
  });

  test("resolves parity options used by card and details actions", () => {
    const historicalSessions = [
      agentSessionRecordFixture("external-spec-history", {
        role: "spec",
        startedAt: "2026-03-20T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/spec",
      }),
    ];
    const sessions = [
      activeSession("spec-active", {
        role: "spec",
        startedAt: "2026-03-21T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/spec-active",
      }),
    ];

    const options = resolveSessionTargetOptions(historicalSessions, sessions, "spec");

    expect(options?.session).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "spec-active",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/spec-active",
    });
  });

  test("keeps session target options identity-distinct when external ids repeat", () => {
    const sessions = [
      activeSession("spec-shared", {
        role: "spec",
        startedAt: "2026-03-21T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/shared-a",
      }),
      activeSession("spec-shared", {
        role: "spec",
        startedAt: "2026-03-21T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/shared-b",
      }),
    ];

    expect(resolveSessionTargetOptions([], sessions, "spec")?.session).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "spec-shared",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/shared-b",
    });
  });

  test("falls back to historical options when no active session exists", () => {
    const historicalSessions = [
      agentSessionRecordFixture("external-qa-history", {
        role: "qa",
        startedAt: "2026-03-18T10:00:00.000Z",
        workingDirectory: "/repo/worktrees/qa",
      }),
    ];

    expect(resolveSessionTargetOptions(historicalSessions, [], "qa")?.session).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "external-qa-history",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/qa",
    });
  });
});
