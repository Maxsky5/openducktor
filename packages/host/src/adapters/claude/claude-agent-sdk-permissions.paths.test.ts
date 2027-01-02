import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@openducktor/core";
import {
  createClaudePermissionHarness,
  createClaudePermissionTestSession as createSession,
} from "./claude-agent-sdk-permissions.test-support";

const worktreeSession = (checkoutPath: string | null, workingDirectory: string) => {
  const session = createSession("build");
  session.checkoutPath = checkoutPath;
  session.input = { ...session.input, workingDirectory };
  return session;
};

describe("Claude permission path routing", () => {
  test("keeps each path of a session without a checkout", async () => {
    const { canUseTool, session } = createClaudePermissionHarness(
      worktreeSession(null, "/data/session-folders/one"),
    );
    const input = { file_path: "/data/session-folders/one/notes.md" };
    const resultPromise = canUseTool("Write", input, {
      signal: new AbortController().signal,
      toolUseID: "tool-use-1",
      requestId: "sdk-request-1",
    });
    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });
    await expect(resultPromise).resolves.toEqual({ behavior: "allow", updatedInput: input });
  });

  test("routes Windows descendant and blocked paths through the session worktree", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness(
      worktreeSession("C:\\Repo\\Fairnest", "C:\\Repo\\Fairnest-task-worktree"),
    );

    const resultPromise = canUseTool(
      "Write",
      { file_path: "c:\\repo\\fairnest\\apps\\api\\src\\auth.ts" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
        blockedPath: "c:\\repo\\fairnest\\apps\\api\\src\\auth.ts",
      },
    );

    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });

    await expect(resultPromise).resolves.toEqual({
      behavior: "allow",
      updatedInput: {
        file_path: "C:/Repo/Fairnest-task-worktree/apps/api/src/auth.ts",
      },
    });
    expect(events).toEqual([
      expect.objectContaining({
        affectedPaths: ["C:/Repo/Fairnest-task-worktree/apps/api/src/auth.ts"],
      }),
    ]);
  });

  test("routes the exact Windows repository path through the session worktree", async () => {
    const { canUseTool, session } = createClaudePermissionHarness(
      worktreeSession("C:\\Repo\\Fairnest", "C:\\Repo\\Fairnest-task-worktree"),
    );

    const resultPromise = canUseTool(
      "Write",
      { file_path: "c:\\repo\\fairnest" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );
    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });

    await expect(resultPromise).resolves.toEqual({
      behavior: "allow",
      updatedInput: { file_path: "C:\\Repo\\Fairnest-task-worktree" },
    });
  });

  test("routes mixed-separator Windows descendants without matching sibling prefixes", async () => {
    const { canUseTool, session } = createClaudePermissionHarness(
      worktreeSession("C:\\Repo\\Fairnest", "C:\\Repo\\Fairnest-task-worktree"),
    );

    const mixedResultPromise = canUseTool(
      "Write",
      { file_path: "c:/repo/fairnest\\apps/api/src/auth.ts" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );
    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });

    await expect(mixedResultPromise).resolves.toEqual({
      behavior: "allow",
      updatedInput: {
        file_path: "C:/Repo/Fairnest-task-worktree/apps/api/src/auth.ts",
      },
    });

    const siblingResultPromise = canUseTool(
      "Write",
      { file_path: "C:\\Repo\\Fairnest-copy\\apps\\api\\src\\auth.ts" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-2",
        requestId: "sdk-request-2",
      },
    );
    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });

    await expect(siblingResultPromise).resolves.toEqual({
      behavior: "allow",
      updatedInput: {
        file_path: "C:\\Repo\\Fairnest-copy\\apps\\api\\src\\auth.ts",
      },
    });
  });

  test("routes Claude file paths through the session worktree", async () => {
    const events: AgentEvent[] = [];
    const { promise: approvalPublished, resolve: notifyApproval } = Promise.withResolvers<void>();
    const { canUseTool, session } = createClaudePermissionHarness(
      worktreeSession("/repo/fairnest", "/repo/fairnest-task-worktree"),
      {
        emit: (_session, event) => {
          events.push(event);
          notifyApproval();
        },
      },
    );

    const resultPromise = canUseTool(
      "Read",
      { file_path: "/repo/fairnest/apps/api/src/lib/auth.ts" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
        blockedPath: "/repo/fairnest/apps/api/src/lib/auth.ts",
      },
    );

    await approvalPublished;
    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });
    const result = await resultPromise;
    expect(result).toEqual({
      behavior: "allow",
      updatedInput: {
        file_path: "/repo/fairnest-task-worktree/apps/api/src/lib/auth.ts",
      },
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "approval_required" }));
  });

  test("preserves paths already rooted in a nested session worktree", async () => {
    const { promise: approvalPublished, resolve: notifyApproval } = Promise.withResolvers<void>();
    const { canUseTool, session } = createClaudePermissionHarness(
      worktreeSession("/repo/fairnest", "/repo/fairnest/.worktrees/task"),
      {
        emit: () => notifyApproval(),
      },
    );
    const filePath = "/repo/fairnest/.worktrees/task/apps/api/src/lib/auth.ts";

    const result = canUseTool(
      "Read",
      { file_path: filePath },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
        blockedPath: filePath,
      },
    );
    await approvalPublished;
    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });
    await expect(result).resolves.toEqual({
      behavior: "allow",
      updatedInput: { file_path: filePath },
    });
  });

  test("preserves Bash commands exactly while routing non-shell file paths", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness(
      worktreeSession("/repo/fairnest", "/repo/fairnest-task-worktree"),
    );

    const command = 'cd "/repo/fairnest"; rg auth apps/api/src/lib/auth.ts';
    const resultPromise = canUseTool(
      "Bash",
      { command },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );

    expect(session.pendingApprovals.has("request-1")).toBe(true);
    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });

    const result = await resultPromise;
    expect(result).toEqual({
      behavior: "allow",
      updatedInput: { command },
    });
    expect(events).toEqual([
      expect.objectContaining({
        type: "approval_required",
        requestId: "request-1",
        command: {
          command,
          workingDirectory: "/repo/fairnest-task-worktree",
        },
        tool: {
          name: "Bash",
          input: { command },
        },
      }),
    ]);
    expect(session.pendingApprovals.get("request-1")?.event.command?.command).toBe(command);
  });
});
