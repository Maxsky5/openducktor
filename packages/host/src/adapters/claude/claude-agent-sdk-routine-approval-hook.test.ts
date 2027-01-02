import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { RoutineApprovals, RoutineToolCall } from "../../ports/routine-approvals-port";
import { createClaudeSession } from "./claude-agent-sdk-session-io.test-support";
import { createClaudeRoutineApprovalHook } from "./claude-agent-sdk-routine-approval-hook";

const callHook = (
  approveCall: RoutineApprovals["approveCall"],
  overrides: { agent_id?: string } = {},
  signal = new AbortController().signal,
) => {
  const session = createClaudeSession();
  const { hooks } = createClaudeRoutineApprovalHook({ session, routineApprovals: { approveCall } });
  return hooks[0]!(
    {
      hook_event_name: "PreToolUse",
      session_id: session.externalSessionId,
      transcript_path: "/home/test/.claude/projects/repo/session-1.jsonl",
      cwd: "/repo",
      tool_name: "mcp__openducktor__odt_delete_routine",
      tool_use_id: "tool-1",
      tool_input: { routineId: "r1" },
      ...overrides,
    },
    "tool-1",
    { signal },
  );
};

describe("createClaudeRoutineApprovalHook", () => {
  test("lets Claude send the call only after the approval", async () => {
    const calls: RoutineToolCall[] = [];
    const result = await callHook((call) =>
      Effect.sync(() => {
        calls.push(call);
        return null;
      }),
    );
    expect(result).toEqual({});
    expect(calls).toMatchObject([
      {
        toolName: "odt_delete_routine",
        input: { routineId: "r1" },
        caller: { runtime: "claude" },
      },
    ]);
  });

  test("denies a rejected call and a call of a subagent", async () => {
    expect(await callHook(() => Effect.succeed("The user rejected it."))).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: "deny",
        permissionDecisionReason: "The user rejected it.",
      },
    });
    expect(
      await callHook(() => Effect.die(new Error("No approval request.")), { agent_id: "child" }),
    ).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });

  test("ends the request when Claude aborts the call", async () => {
    const abort = new AbortController();
    let ended = false;
    const waiting = callHook(
      () =>
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              ended = true;
            }),
          ),
        ),
      {},
      abort.signal,
    );
    abort.abort();
    await expect(waiting).rejects.toThrow();
    expect(ended).toBe(true);
  });
});
