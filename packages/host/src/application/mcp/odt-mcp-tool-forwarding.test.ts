import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { testCallerChain } from "../../test-support/managed-caller-stubs";
import type { CallerChainResolver } from "../agent-sessions/caller-chain-resolver";
import { unmanagedCaller } from "../agent-sessions/managed-caller-error";
import { toForwardedToolCall } from "./odt-mcp-tool-forwarding";

const caller = { runtime: "codex", runtimeSessionId: "thread-1" } as const;

const chains = (
  resolve: CallerChainResolver["resolve"] = (input) =>
    Effect.succeed(testCallerChain(input.caller)),
): CallerChainResolver => ({ resolve });

describe("toForwardedToolCall", () => {
  test("forwards the body of a tool without a caller unchanged, so its schema refuses `caller`", async () => {
    const resolver = chains();
    const body = { workspaceId: "repo", taskId: "t-1", caller };
    await expect(
      Effect.runPromise(toForwardedToolCall(resolver, "odt_read_task", body)),
    ).resolves.toEqual({ toolName: "odt_read_task", workspaceId: "repo", body, caller: null });
  });

  test("resolves the caller at home when it lists sessions of a different workspace", async () => {
    const resolver = chains(({ workspaceId, caller }) => {
      expect(workspaceId).toBe("frontend");
      return Effect.succeed(testCallerChain(caller));
    });
    const call = await Effect.runPromise(
      toForwardedToolCall(resolver, "odt_list_sessions", {
        workspaceId: "backend",
        callerWorkspaceId: "frontend",
        caller,
      }),
    );
    expect(call.workspaceId).toBe("frontend");
    expect(call.body).toEqual({ workspaceId: "backend" });
  });

  test("sends no caller for a task tool of a user client", async () => {
    const resolver = chains();
    const call = await Effect.runPromise(
      toForwardedToolCall(resolver, "odt_set_task_artifact", { workspaceId: "repo", taskId: "t" }),
    );
    expect(call.caller).toBeNull();
  });

  test("rejects a Workflow designer call without a caller", async () => {
    const resolver = chains();
    const call = await Effect.runPromise(
      toForwardedToolCall(resolver, "odt_list_workflows", { workspaceId: "repo" }),
    );
    expect(call.caller).toMatchObject({
      rejected: { issues: [expect.objectContaining({ path: ["caller"] })] },
    });
  });

  test("rejects a caller without a managed session, so the server reports it in order", async () => {
    const resolver = chains(({ caller: native }) =>
      Effect.fail(unmanagedCaller(native, "is not open in a running Codex runtime")),
    );
    const call = await Effect.runPromise(
      toForwardedToolCall(resolver, "odt_set_task_artifact", { workspaceId: "repo", caller }),
    );
    expect(call.caller).toEqual({
      rejected: {
        message: "The Codex session 'thread-1' is not open in a running Codex runtime.",
        details: { operation: "managedCaller.resolve", ...caller },
        issues: [],
      },
    });
  });

  test("fails on a runner failure that is not about the caller", async () => {
    const failure = new HostOperationError({ operation: "live.list", message: "Runtime down." });
    const resolver = chains(() => Effect.fail(failure));
    await expect(
      Effect.runPromise(
        Effect.flip(
          toForwardedToolCall(resolver, "odt_set_task_artifact", { workspaceId: "repo", caller }),
        ),
      ),
    ).resolves.toBe(failure);
  });
});
