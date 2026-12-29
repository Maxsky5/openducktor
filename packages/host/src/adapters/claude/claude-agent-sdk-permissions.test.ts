import { claudeTestRolePolicy } from "../../test-support/workflow-role-policy";
import { describe, expect, test } from "bun:test";
import { claudeSubagentEventSession } from "./claude-agent-sdk-event-session";
import { authorizeClaudeToolUse } from "./claude-agent-sdk-permissions";
import { createClaudePreToolUseHook } from "./claude-agent-sdk-pre-tool-use-hook";
import {
  createClaudePermissionHarness,
  createClaudeRepositoryPermissionTestSession,
  createClaudePermissionTestSession as createSession,
} from "./claude-agent-sdk-permissions.test-support";
import type { ClaudeSessionContext } from "./claude-agent-sdk-types";

const addNestedSubagent = (session: ClaudeSessionContext): void => {
  session.subagentAgentIdsByToolUseId = new Map([["outer-agent-tool", "outer-agent"]]);
  const outerSession = claudeSubagentEventSession(session, "outer-agent-tool");
  if (!outerSession) {
    throw new Error("Expected outer Claude subagent session.");
  }
  outerSession.subagentAgentIdsByToolUseId = new Map([["nested-agent-tool", "nested-agent"]]);
};

describe("createClaudeCanUseTool", () => {
  test.each(["odt_create_task", "odt_search_tasks"])(
    "PreToolUse auto-allows trusted %s without approving other servers",
    async (tool) => {
      const session = createClaudeRepositoryPermissionTestSession();
      const hook = createClaudePreToolUseHook({
        session,
        rolePolicy: claudeTestRolePolicy(session),
      });
      const input = {
        hook_event_name: "PreToolUse" as const,
        session_id: "session-1",
        transcript_path: "/tmp/transcript",
        cwd: "/repo",
        tool_name: `mcp__openducktor__${tool}`,
        tool_input: {},
        tool_use_id: "call-1",
      };
      expect(await hook(input, "call-1", { signal: new AbortController().signal })).toMatchObject({
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
      });
      expect(
        await hook({ ...input, tool_name: `mcp__other__${tool}` }, "call-1", {
          signal: new AbortController().signal,
        }),
      ).toEqual({});
      expect(session.pendingApprovals.size).toBe(0);
    },
  );
  test("rejects non-JSON tool input before publishing an approval", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness();

    await expect(
      canUseTool(
        "Bash",
        { command: new Date() },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-use-1",
          requestId: "sdk-request-1",
        },
      ),
    ).rejects.toMatchObject({
      _tag: "HostValidationError",
      field: "claudeToolInput",
    });
    expect(events).toEqual([]);
    expect(session.pendingApprovals.size).toBe(0);
  });

  test("honors native approval requests for trusted repository task creation", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness(
      createClaudeRepositoryPermissionTestSession(),
    );

    const resultPromise = canUseTool(
      "mcp__openducktor__odt_create_task",
      { title: "New task" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );

    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });
    await expect(resultPromise).resolves.toEqual({
      behavior: "allow",
      updatedInput: { title: "New task" },
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "approval_required" }));
  });

  test.each(["spec", "planner", "qa", "build"] as const)(
    "auto-allows browser tools in %s sessions, also for read-only roles",
    async (role) => {
      const session = createSession(role);
      for (const tool of ["odt_browser_snapshot", "odt_browser_click", "odt_browser_type"]) {
        expect(
          await authorizeClaudeToolUse({
            session,
            rolePolicy: claudeTestRolePolicy(session),
            toolName: `mcp__openducktor__${tool}`,
            toolInput: { tabId: "6f1c2a8e-3b4d-4e5f-9a6b-7c8d9e0f1a2b", ref: "e12" },
          }),
        ).toMatchObject({ behavior: "allow", approval: "workflow_role" });
      }
    },
  );

  test.each(["spec", "planner", "qa", "build"] as const)(
    "honors native approval requests for read and workflow tools in %s sessions",
    async (role) => {
      const session = createSession(role);
      for (const tool of ["odt_read_task", "odt_search_tasks", "odt_create_task"]) {
        const { canUseTool, events } = createClaudePermissionHarness(session);
        const result = canUseTool(
          `mcp__openducktor__${tool}`,
          { taskId: "task-1" },
          {
            signal: new AbortController().signal,
            toolUseID: "tool-use-1",
            requestId: "sdk-request-1",
          },
        );
        expect(events).toContainEqual(expect.objectContaining({ type: "approval_required" }));
        session.pendingApprovals
          .get("request-1")
          ?.resolve({ behavior: "deny", message: "Rejected" });
        await expect(result).resolves.toMatchObject({ behavior: "deny", message: "Rejected" });
      }
    },
  );

  test("denies native Claude ODT mutation tool aliases outside the role policy", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness(createSession("spec"));

    const result = await canUseTool(
      "mcp__openducktor__odt_apply_workflow_event",
      { taskId: "task-1" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );

    expect(result).toEqual({
      behavior: "deny",
      decisionClassification: "user_reject",
      message: "Tool odt_apply_workflow_event is not allowed for spec sessions.",
    });
    expect(events).toEqual([]);
    expect(session.pendingApprovals.size).toBe(0);
  });

  test("delegates Bash permission decisions for read-only workflow roles", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness();

    const resultPromise = canUseTool(
      "Bash",
      { command: "rg Claude packages/host" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );

    expect(events).toEqual([
      expect.objectContaining({
        type: "approval_required",
        requestId: "request-1",
        requestType: "command_execution",
        command: {
          command: "rg Claude packages/host",
          workingDirectory: "/repo",
        },
        mutation: "unknown",
      }),
    ]);
    expect(session.pendingApprovals.has("request-1")).toBe(true);

    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });

    await expect(resultPromise).resolves.toEqual({
      behavior: "allow",
      updatedInput: { command: "rg Claude packages/host" },
    });
  });

  test("requires approval for read-only shell inspection outside the worktree in build roles", async () => {
    const { canUseTool, events, session } = createClaudePermissionHarness(createSession("build"));

    const resultPromise = canUseTool(
      "Bash",
      { command: "cat /etc/passwd" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
      },
    );

    expect(events).toEqual([
      expect.objectContaining({
        type: "approval_required",
        requestId: "request-1",
        requestType: "command_execution",
        command: {
          command: "cat /etc/passwd",
          workingDirectory: "/repo",
        },
        tool: {
          name: "Bash",
          input: { command: "cat /etc/passwd" },
        },
        mutation: "unknown",
      }),
    ]);
    expect(session.pendingApprovals.has("request-1")).toBe(true);

    session.pendingApprovals.get("request-1")?.resolve({ behavior: "allow" });

    await expect(resultPromise).resolves.toEqual({
      behavior: "allow",
      updatedInput: { command: "cat /etc/passwd" },
    });
  });

  const approval = { kind: "approval", tool: "Bash", input: { command: "git status" } };
  const question = {
    kind: "question",
    tool: "AskUserQuestion",
    input: {
      questions: [
        {
          question: "Which approach should the subagent use?",
          header: "Approach",
          options: [{ label: "Direct", description: "Use the direct approach." }],
          multiSelect: false,
        },
      ],
    },
  };
  test.each([
    { ...approval, depth: "direct" },
    { ...question, depth: "direct" },
    { ...approval, depth: "nested" },
    { ...question, depth: "nested" },
  ])(
    "publishes a $kind of a $depth subagent only to its own transcript",
    async ({ kind, tool, input, depth }) => {
      const { canUseTool, events, session } = createClaudePermissionHarness(createSession("build"));
      const nested = depth === "nested";
      if (nested) addNestedSubagent(session);
      const agentID = nested ? "nested-agent" : "agent-child-1";
      const abortController = new AbortController();

      const resultPromise = canUseTool(tool, input, {
        signal: abortController.signal,
        toolUseID: "tool-use-1",
        requestId: "sdk-request-1",
        agentID,
      });

      const parentExternalSessionId = nested
        ? "session-1::claude-subagent::outer-agent"
        : "session-1";
      const childExternalSessionId = `${parentExternalSessionId}::claude-subagent::${agentID}`;
      const route = {
        parentExternalSessionId,
        childExternalSessionId,
        subagentCorrelationKey: agentID,
      };
      expect(events).toEqual([
        expect.objectContaining({
          type: `${kind}_required`,
          externalSessionId: childExternalSessionId,
          ...route,
          requestId: "request-1",
        }),
      ]);
      if (kind === "approval") {
        expect(session.pendingApprovals.get("request-1")?.event).toMatchObject(route);
      }

      abortController.abort();
      await expect(resultPromise).resolves.toMatchObject({ behavior: "deny" });
      expect(events[1]).toMatchObject({
        type: `${kind}_resolved`,
        externalSessionId: childExternalSessionId,
        ...route,
        requestId: "request-1",
      });
    },
  );
});
