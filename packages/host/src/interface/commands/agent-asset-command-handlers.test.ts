import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { AgentAssetService } from "../../application/agent-assets/agent-asset-service";
import { HostValidationError } from "../../effect/host-errors";
import { createAgentAssetCommandHandlers } from "./agent-asset-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const unexpected = () => Effect.die(new Error("Unexpected agent asset call"));
const service: AgentAssetService = {
  list: (input) =>
    Effect.succeed({
      runtimeKind: input.runtimeKind,
      definitions: [],
      creatable: [],
      nativeFields: { skill: [], subagent: [], mcp_server: [] },
    }),
  setEnabled: () => Effect.succeed({ ok: true }),
  mcpConnections: (input) => {
    // A host-only field that the strict contract refuses.
    const leaked = { runtimeKind: input.runtimeKind, servers: [], store: "/home/me/.codex" };
    return Effect.succeed(leaked);
  },
  save: unexpected,
  delete: unexpected,
  startMcpSignIn: unexpected,
  mcpSignInResult: unexpected,
};

describe("agent asset command handlers", () => {
  const handlers = createAgentAssetCommandHandlers(service, { options: unexpected });

  test("returns a read result that the contract accepts", async () => {
    expect(
      await Effect.runPromise(
        handlers.agent_assets_list({
          runnerId: TEST_RUNNER_ID,
          input: { runnerId: TEST_RUNNER_ID, workspace: null, runtimeKind: "codex" },
        }),
      ),
    ).toEqual({
      runtimeKind: "codex",
      definitions: [],
      creatable: [],
      nativeFields: { skill: [], subagent: [], mcp_server: [] },
    });
  });

  test("refuses a read result that the contract does not accept", async () => {
    const failure = await Effect.runPromise(
      Effect.flip(
        handlers.agent_assets_mcp_connections({
          runnerId: TEST_RUNNER_ID,
          input: { runnerId: TEST_RUNNER_ID, workspace: null, runtimeKind: "codex" },
        }),
      ),
    );
    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure).toMatchObject({ field: "result" });
  });

  test("rejects input that names a path instead of a workspace", async () => {
    const exit = await Effect.runPromiseExit(
      handlers.agent_asset_set_enabled({
        runnerId: TEST_RUNNER_ID,
        input: {
          runnerId: TEST_RUNNER_ID,
          workspace: null,
          path: "/tmp/worktree",
          definition: { runtimeKind: "codex", id: "x" },
          enabled: false,
        },
      }),
    );
    expect(exit._tag).toBe("Failure");
  });
});
