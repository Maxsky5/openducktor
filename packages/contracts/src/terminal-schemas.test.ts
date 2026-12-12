import { describe, expect, test } from "bun:test";
import {
  TERMINAL_ID_MAX_LENGTH,
  terminalCloseRequestSchema,
  terminalCloseResponseSchema,
  terminalIdSchema,
  terminalLaunchSpecSchema,
  terminalListFilterSchema,
  terminalPreparePathInputRequestSchema,
  terminalPreparePathInputResponseSchema,
  terminalSummarySchema,
} from "./terminal-schemas";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

describe("terminal schemas", () => {
  test("bounds opaque terminal ids", () => {
    expect(terminalIdSchema.parse("a".repeat(TERMINAL_ID_MAX_LENGTH))).toHaveLength(
      TERMINAL_ID_MAX_LENGTH,
    );
    expect(() => terminalIdSchema.parse("a".repeat(TERMINAL_ID_MAX_LENGTH + 1))).toThrow();
  });

  test("requires a nonblank initial directory and explicit context", () => {
    expect(
      terminalLaunchSpecSchema.parse({ runnerId: RUNNER_ID, workingDir: "/repo", context: {} }),
    ).toEqual({
      runnerId: RUNNER_ID,
      workingDir: "/repo",
      context: {},
    });
    expect(() =>
      terminalLaunchSpecSchema.parse({ runnerId: RUNNER_ID, workingDir: " ", context: {} }),
    ).toThrow();
    expect(() =>
      terminalLaunchSpecSchema.parse({ runnerId: RUNNER_ID, workingDir: "/repo" }),
    ).toThrow();
    expect(
      terminalLaunchSpecSchema.parse({
        runnerId: RUNNER_ID,
        workingDir: "/repo/worktree",
        context: { workspaceId: "repo", taskId: "task-1" },
      }),
    ).toEqual({
      runnerId: RUNNER_ID,
      workingDir: "/repo/worktree",
      context: { workspaceId: "repo", taskId: "task-1" },
    });
    expect(() =>
      terminalLaunchSpecSchema.parse({
        runnerId: RUNNER_ID,
        workingDir: "/repo/worktree",
        context: { taskId: "task-1" },
      }),
    ).toThrow();
  });

  test("keeps all, task, and unassociated filters distinct", () => {
    expect(terminalListFilterSchema.parse({ kind: "all" })).toEqual({ kind: "all" });
    expect(terminalListFilterSchema.parse({ kind: "unassociated" })).toEqual({
      kind: "unassociated",
    });
    expect(
      terminalListFilterSchema.parse({
        kind: "task",
        workspaceId: "repo",
        taskId: "task-1",
      }),
    ).toEqual({ kind: "task", workspaceId: "repo", taskId: "task-1" });
    expect(() =>
      terminalListFilterSchema.parse({
        kind: "task",
        workspaceId: "repo",
        taskId: "",
      }),
    ).toThrow();
    expect(() => terminalListFilterSchema.parse({ kind: "task", taskId: "task-1" })).toThrow();
    expect(() =>
      terminalListFilterSchema.parse({ kind: "task", repoPath: "/repo", taskId: "task-1" }),
    ).toThrow();
    expect(() =>
      terminalLaunchSpecSchema.parse({
        runnerId: RUNNER_ID,
        workingDir: "/repo",
        context: { repoPath: "/repo", taskId: "task-1" },
      }),
    ).toThrow();
    expect(
      terminalListFilterSchema.parse({
        kind: "workspace_session",
        workspaceId: "workspace-1",
        sessionId: "session-1",
      }),
    ).toEqual({ kind: "workspace_session", workspaceId: "workspace-1", sessionId: "session-1" });
    expect(() =>
      terminalListFilterSchema.parse({ kind: "workspace_session", workspaceId: "workspace-1" }),
    ).toThrow();
  });

  test("requires the full Workspace Session terminal owner", () => {
    const context = {
      kind: "workspace_session",
      workspaceId: "workspace-1",
      sessionId: "session-1",
    };
    expect(
      terminalLaunchSpecSchema.parse({ runnerId: RUNNER_ID, workingDir: "/repo", context }).context,
    ).toEqual(context);
    expect(() =>
      terminalLaunchSpecSchema.parse({
        runnerId: RUNNER_ID,
        workingDir: "/repo",
        context: { ...context, sessionId: "" },
      }),
    ).toThrow();
  });

  test("requires explicit termination confirmation input", () => {
    expect(() =>
      terminalCloseRequestSchema.parse({ runnerId: RUNNER_ID, terminalId: "terminal-1" }),
    ).toThrow();
  });

  test("distinguishes a completed close from a required confirmation", () => {
    const closed = { closed: true, list: { hostInstanceId: "host", revision: 1, terminals: [] } };
    expect(terminalCloseResponseSchema.parse(closed)).toEqual(closed);
    expect(
      terminalCloseResponseSchema.parse({ closed: false, confirmationRequired: true }),
    ).toEqual({ closed: false, confirmationRequired: true });
  });

  test("bounds terminal path-input preparation", () => {
    expect(
      terminalPreparePathInputRequestSchema.parse({
        runnerId: RUNNER_ID,
        terminalId: "terminal-1",
        paths: ["/tmp/first image.png", "/tmp/second.png"],
      }),
    ).toEqual({
      runnerId: RUNNER_ID,
      terminalId: "terminal-1",
      paths: ["/tmp/first image.png", "/tmp/second.png"],
    });
    expect(() =>
      terminalPreparePathInputRequestSchema.parse({
        runnerId: RUNNER_ID,
        terminalId: "terminal-1",
        paths: [],
      }),
    ).toThrow();
    expect(() =>
      terminalPreparePathInputRequestSchema.parse({
        runnerId: RUNNER_ID,
        terminalId: "terminal-1",
        paths: Array.from({ length: 9 }, (_, index) => `/tmp/${index}.png`),
      }),
    ).toThrow();
    expect(terminalPreparePathInputResponseSchema.parse({ text: "'/tmp/image.png'" })).toEqual({
      text: "'/tmp/image.png'",
    });
  });

  test("rejects malformed and legacy summary state", () => {
    expect(() =>
      terminalSummarySchema.parse({
        terminalId: "terminal-1",
        hostInstanceId: "host-1",
        label: "Shell 1",
        context: {},
        initialWorkingDir: "/repo",
        createdAt: "2026-07-12T00:00:00.000Z",
        lifecycle: "running",
        exit: null,
        startedBy: "user",
      }),
    ).toThrow();
  });
});
