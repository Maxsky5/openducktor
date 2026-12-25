import { describe, expect, mock, test } from "bun:test";
import {
  AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS,
  type AgentSessionHistoryMessage,
  type AgentSessionLiveRef,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import { AgentRuntimeQueryError, type LoadAgentSessionHistoryInput } from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { createRuntimeQueryAdapter } from "../../adapters/agent-sessions/runtime-query-adapter";
import {
  unexpectedNativeRuntimeQueries,
  unexpectedRuntimeQueries,
} from "../../test-support/runtime-query-test-doubles";
import { hostInvokeFailureFromError } from "../router/host-invoke-failure";
import {
  createAgentRuntimePreviewModelsCommandHandlers,
  createAgentRuntimeQueryCommandHandlers,
  createAgentRuntimeToolCommandHandlers,
} from "./agent-runtime-query-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const unexpectedSubagentHistory = () => Effect.die("Unexpected subagent history");
const unexpectedTextGeneration = () => Effect.die("Unexpected text generation");

test("reads a Claude tool catalog without a repository and rejects extra routing input", async () => {
  const catalog = { runtimeKind: "claude" as const, runtimeId: "claude-1", tools: [] };
  const load = mock(() => Effect.succeed(catalog));
  const handlers = createAgentRuntimeToolCommandHandlers({ load }, unexpectedTextGeneration);
  expect(
    await Effect.runPromise(
      handlers.agent_runtime_claude_tool_catalog({
        runnerId: TEST_RUNNER_ID,
        input: { runtimeId: "claude-1" },
      }),
    ),
  ).toEqual(catalog);
  expect(load).toHaveBeenCalledWith({ runtimeId: "claude-1" });
  expect(load).toHaveBeenCalledTimes(1);
  const error = await Effect.runPromise(
    Effect.flip(
      handlers.agent_runtime_claude_tool_catalog({
        runnerId: TEST_RUNNER_ID,
        input: { runtimeId: "claude-1", repoPath: "/repo" },
      }),
    ),
  );
  expect(error).toMatchObject({ _tag: "HostValidationError", field: "input" });
  expect(load).toHaveBeenCalledTimes(1);
});

const input = { runnerId: TEST_RUNNER_ID, workspaceId: "repo", runtimeKind: "opencode" } as const;
const directoryInput = { ...input, workingDirectory: "/remote/repo" } as const;
const previewInput = {
  runnerId: TEST_RUNNER_ID,
  repoPath: "/repo",
  runtimeKind: "opencode",
} as const;
const modelsCatalog = {
  models: [],
  defaultModelsByProvider: {},
};
const previewCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: {
    status: "available" as const,
    catalog: { ...modelsCatalog, runtime: OPENCODE_RUNTIME_DESCRIPTOR },
  },
};
const handlers = createAgentRuntimeQueryCommandHandlers(
  {
    ...unexpectedRuntimeQueries,
    loadRuntimeCatalog: () =>
      Effect.succeed({ models: { status: "available" as const, catalog: modelsCatalog } }),
  },
  unexpectedSubagentHistory,
);

const previewHandlers = createAgentRuntimePreviewModelsCommandHandlers(() =>
  Effect.succeed(previewCatalog),
);

for (const invalid of [
  undefined,
  {},
  { runnerId: TEST_RUNNER_ID, input: { ...directoryInput, endpoint: "http://127.0.0.1:7777" } },
  { runnerId: TEST_RUNNER_ID, input: directoryInput, runtimeId: "client-selected" },
  { runnerId: TEST_RUNNER_ID, input: { ...directoryInput, runtimeKind: "other" } },
]) {
  test(`rejects invalid query envelope ${JSON.stringify(invalid)}`, async () => {
    const error = await Effect.runPromise(
      Effect.flip(handlers.agent_runtime_load_catalog(invalid)),
    );
    expect(hostInvokeFailureFromError(error)).toMatchObject({
      kind: "runtime_query",
      runtimeQueryFailure: { code: "invalid_input", operation: "agent_runtime_load_catalog" },
    });
  });
}

test("returns the combined catalog through the shared command", async () => {
  expect(
    await Effect.runPromise(
      handlers.agent_runtime_load_catalog({ runnerId: TEST_RUNNER_ID, input: directoryInput }),
    ),
  ).toEqual({
    models: { status: "available", catalog: modelsCatalog },
  });
});

test("previews only a repository and supported runtime, without a client-selected route", async () => {
  expect(
    await Effect.runPromise(
      previewHandlers.agent_runtime_preview_models({
        runnerId: TEST_RUNNER_ID,
        input: previewInput,
      }),
    ),
  ).toEqual(previewCatalog);
  for (const invalid of [
    { ...previewInput, workingDirectory: "/other" },
    { ...previewInput, runtimeKind: "other" },
    { ...previewInput, repoPath: "" },
    { ...previewInput, workspaceId: "repo" },
  ]) {
    const error = await Effect.runPromise(
      Effect.flip(
        previewHandlers.agent_runtime_preview_models({ runnerId: TEST_RUNNER_ID, input: invalid }),
      ),
    );
    expect(error.failure.code).toBe("invalid_input");
  }
});

test("rejects a preview catalog for another runtime", async () => {
  const error = await Effect.runPromise(
    Effect.flip(
      previewHandlers.agent_runtime_preview_models({
        runnerId: TEST_RUNNER_ID,
        input: { ...previewInput, runtimeKind: "codex" },
      }),
    ),
  );
  expect(error.failure.code).toBe("invalid_runtime_response");
});

test("rejects a catalog describing the wrong runtime", async () => {
  const handlers = createAgentRuntimeQueryCommandHandlers(
    {
      ...unexpectedRuntimeQueries,
      loadRuntimeCatalog: () =>
        Effect.succeed({
          runtime: OPENCODE_RUNTIME_DESCRIPTOR,
          models: { status: "available" as const, catalog: modelsCatalog },
        }),
    },
    unexpectedSubagentHistory,
  );
  const error = await Effect.runPromise(
    Effect.flip(
      handlers.agent_runtime_load_catalog({
        runnerId: TEST_RUNNER_ID,
        input: { ...directoryInput, runtimeKind: "codex" },
      }),
    ),
  );
  expect(error.failure.code).toBe("invalid_runtime_response");
});

test("rejects a malformed combined catalog response", async () => {
  const handlers = createAgentRuntimeQueryCommandHandlers(
    {
      ...unexpectedRuntimeQueries,
      // SAFETY: Invalid catalog data tests host response checks.
      loadRuntimeCatalog: () =>
        Effect.succeed({
          models: { status: "available", catalog: { models: [{ id: "broken" }] } },
        } as never),
    },
    unexpectedSubagentHistory,
  );
  expect(
    (
      await Effect.runPromise(
        Effect.flip(
          handlers.agent_runtime_load_catalog({ runnerId: TEST_RUNNER_ID, input: directoryInput }),
        ),
      )
    ).failure.code,
  ).toBe("invalid_runtime_response");
});

test("preserves actionable native query failures without leaking native connection details", async () => {
  for (const [cause, code] of [
    [new Error("connect http://127.0.0.1:7777?token=secret"), "request_failed"],
    [
      new AgentRuntimeQueryError("scope_mismatch", "Select the matching directory."),
      "scope_mismatch",
    ],
  ] as const) {
    const queries = createRuntimeQueryAdapter({
      ...unexpectedNativeRuntimeQueries,
      loadRuntimeCatalog: async () => {
        throw cause;
      },
    });
    const error = await Effect.runPromise(Effect.flip(queries.loadRuntimeCatalog(directoryInput)));
    const wire = hostInvokeFailureFromError(error);
    expect(wire).toMatchObject({
      kind: "runtime_query",
      runtimeQueryFailure: {
        code,
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: input.runtimeKind,
      },
    });
    expect(JSON.stringify(wire)).not.toContain("127.0.0.1");
    expect(JSON.stringify(wire)).not.toContain("secret");
  }
});

test("exposes only the normalized query commands", () => {
  const toolHandlers = createAgentRuntimeToolCommandHandlers(
    { load: () => Effect.die("Unexpected Claude tool catalog read") },
    unexpectedTextGeneration,
  );
  expect(Object.keys({ ...handlers, ...previewHandlers, ...toolHandlers }).sort()).toEqual(
    Object.values(AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS)
      .map((contract) => contract.command)
      .sort(),
  );
});

describe("session history tool details", () => {
  const ref = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    runtimeKind: "opencode",
    runtimePolicy: { kind: "opencode" },
    workingDirectory: "/remote/repo",
    externalSessionId: "session",
  } as const;
  const output = "x".repeat(4096);
  const part = {
    kind: "tool",
    messageId: "message",
    partId: "part",
    callId: "call",
    tool: "bash",
    toolType: "bash",
    status: "completed",
    output,
  } as const;
  const historyFixture = () => {
    const loadSessionHistory = mock((_input: LoadAgentSessionHistoryInput) =>
      Effect.succeed<AgentSessionHistoryMessage[]>([
        {
          messageId: "message",
          role: "assistant",
          timestamp: "2026-10-30T08:00:00.000Z",
          text: "",
          parts: [part],
        },
      ]),
    );
    const project = mock((_ref: AgentSessionLiveRef, history: AgentSessionHistoryMessage[]) =>
      Effect.succeed(history.map((message) => ({ ...message, subagentRuns: [] }))),
    );
    const historyHandlers = createAgentRuntimeQueryCommandHandlers(
      { ...unexpectedRuntimeQueries, loadSessionHistory },
      project,
    );
    return { historyHandlers, loadSessionHistory, project };
  };

  test("cuts tool details only when the client asks for them on demand", async () => {
    const { historyHandlers, loadSessionHistory, project } = historyFixture();
    const [full] = await Effect.runPromise(
      historyHandlers.agent_runtime_load_session_history({ runnerId: TEST_RUNNER_ID, input: ref }),
    );
    expect(full?.parts).toEqual([part]);
    expect(full?.subagentRuns).toEqual([]);
    const [compact] = await Effect.runPromise(
      historyHandlers.agent_runtime_load_session_history({
        runnerId: TEST_RUNNER_ID,
        input: { ...ref, toolDetails: "on_demand" },
      }),
    );
    expect(compact?.subagentRuns).toEqual([]);
    expect(project).toHaveBeenLastCalledWith(ref, [expect.objectContaining({ parts: [part] })]);
    expect(compact?.parts).toEqual([
      { ...part, output: output.slice(0, 1024), detailsOmitted: { output: true } },
    ]);
    expect(loadSessionHistory.mock.calls).toEqual([[ref], [ref]]);
  });

  test("reports a subagent history failure with the selected session", async () => {
    const cause = new HostValidationError({
      field: "subagent",
      message: "Restore the saved owner.",
    });
    const commands = createAgentRuntimeQueryCommandHandlers(
      { ...unexpectedRuntimeQueries, loadSessionHistory: () => Effect.succeed([]) },
      () => Effect.fail(cause),
    );
    const error = await Effect.runPromise(
      Effect.flip(
        commands.agent_runtime_load_session_history({ runnerId: TEST_RUNNER_ID, input: ref }),
      ),
    );
    expect(error.failure).toMatchObject({
      code: "runtime_unavailable",
      externalSessionId: ref.externalSessionId,
      detail: cause.message,
    });
    expect(error.cause).toBe(cause);
  });

  test("reads one full tool part and fails with an action when it is gone", async () => {
    const { historyHandlers, loadSessionHistory, project } = historyFixture();
    expect(
      await Effect.runPromise(
        historyHandlers.agent_runtime_load_session_tool_part({
          runnerId: TEST_RUNNER_ID,
          input: { ...ref, partId: "part", callId: "call" },
        }),
      ),
    ).toEqual(part);
    expect(loadSessionHistory.mock.calls).toEqual([
      [{ ...ref, toolPart: { partId: "part", callId: "call" } }],
    ]);
    expect(project).not.toHaveBeenCalled();
    const error = await Effect.runPromise(
      Effect.flip(
        historyHandlers.agent_runtime_load_session_tool_part({
          runnerId: TEST_RUNNER_ID,
          input: { ...ref, partId: "other", callId: "call" },
        }),
      ),
    );
    expect(loadSessionHistory).toHaveBeenCalledTimes(2);
    expect(hostInvokeFailureFromError(error)).toMatchObject({
      kind: "runtime_query",
      runtimeQueryFailure: {
        code: "invalid_input",
        operation: "agent_runtime_load_session_tool_part",
        externalSessionId: "session",
        detail: "The session history no longer has this tool call. Reload the session.",
      },
    });
  });

  test("paginates full runtime history without passing an adapter limit and compacts tool details", async () => {
    const pagedReads: unknown[] = [];
    const project = mock((_ref: AgentSessionLiveRef, history: AgentSessionHistoryMessage[]) =>
      Effect.succeed(history.map((message) => ({ ...message, subagentRuns: [] }))),
    );
    const pagedHandlers = createAgentRuntimeQueryCommandHandlers(
      {
        ...unexpectedRuntimeQueries,
        loadSessionHistory: (request) => {
          pagedReads.push(request);
          return Effect.succeed([
            {
              messageId: "history:system-prompt:opencode:session",
              role: "system",
              timestamp: "2026-10-30T07:59:00.000Z",
              text: "System prompt:\n\nInstructions",
              parts: [],
            },
            {
              messageId: "m-1",
              role: "user",
              timestamp: "2026-10-30T08:00:00.000Z",
              text: "First",
              displayParts: [{ kind: "text", text: "First" }],
              state: "read",
              parts: [],
            },
            {
              messageId: "m-2",
              role: "assistant",
              timestamp: "2026-10-30T08:00:05.000Z",
              text: "",
              parts: [{ ...part, messageId: "m-2", input: { command: "bun test" } }],
            },
          ]);
        },
      },
      project,
    );

    const tail = await Effect.runPromise(
      pagedHandlers.agent_runtime_load_session_history_page({
        runnerId: TEST_RUNNER_ID,
        input: { ...ref, limit: 1, includeSystemPrompt: false },
      }),
    );
    expect(pagedReads).toEqual([ref]);
    expect(project).toHaveBeenCalledTimes(1);
    expect(tail.hasEarlier).toBe(true);
    expect(tail.nextBeforeMessageId).toBe("m-2");
    expect(tail.totalMessages).toBe(2);
    expect(tail.messages).toHaveLength(1);
    expect(tail.messages[0]?.subagentRuns).toEqual([]);
    const tailPart = tail.messages[0]?.parts[0];
    expect(tailPart?.kind).toBe("tool");
    if (tailPart?.kind === "tool") {
      expect(tailPart.output).toBeUndefined();
      expect(tailPart.detailsOmitted).toEqual({ output: true });
    }

    const earlier = await Effect.runPromise(
      pagedHandlers.agent_runtime_load_session_history_page({
        runnerId: TEST_RUNNER_ID,
        input: {
          ...ref,
          beforeMessageId: tail.nextBeforeMessageId,
          limit: 5,
          includeSystemPrompt: false,
        },
      }),
    );
    expect(earlier.hasEarlier).toBe(false);
    expect(earlier.messages.map((message) => message.messageId)).toEqual(["m-1"]);
    expect(pagedReads).toEqual([ref, ref]);

    const cursorError = await Effect.runPromise(
      Effect.flip(
        pagedHandlers.agent_runtime_load_session_history_page({
          runnerId: TEST_RUNNER_ID,
          input: {
            ...ref,
            beforeMessageId: "missing-cursor",
            limit: 5,
            includeSystemPrompt: false,
          },
        }),
      ),
    );
    expect(hostInvokeFailureFromError(cursorError)).toMatchObject({
      kind: "runtime_query",
      runtimeQueryFailure: {
        code: "invalid_input",
        operation: "agent_runtime_load_session_history_page",
      },
    });
  });
});

describe("agent_runtime_generate_text", () => {
  const generationInput = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    model: { runtimeKind: "claude", providerId: "anthropic", modelId: "claude-haiku-5-5" },
    instructions: "Write one goal.",
    prompt: "Task: Add goals.",
  } as const;

  test("returns the trimmed text of the model", async () => {
    const generate = mock(() => Effect.succeed("  Goal text.\n"));
    const generation = createAgentRuntimeToolCommandHandlers(
      { load: () => Effect.die("Unexpected Claude tool catalog read") },
      generate,
    );
    expect(
      await Effect.runPromise(
        generation.agent_runtime_generate_text({
          runnerId: TEST_RUNNER_ID,
          input: generationInput,
        }),
      ),
    ).toEqual({ text: "Goal text." });
    expect(generate).toHaveBeenCalledWith(generationInput);
  });

  test("rejects an empty answer and a request without instructions", async () => {
    const generation = createAgentRuntimeToolCommandHandlers(
      { load: () => Effect.die("Unexpected Claude tool catalog read") },
      () => Effect.succeed(" "),
    );
    expect(
      await Effect.runPromise(
        Effect.flip(
          generation.agent_runtime_generate_text({
            runnerId: TEST_RUNNER_ID,
            input: generationInput,
          }),
        ),
      ),
    ).toMatchObject({ _tag: "HostValidationError", field: "text" });
    expect(
      await Effect.runPromise(
        Effect.flip(
          generation.agent_runtime_generate_text({
            runnerId: TEST_RUNNER_ID,
            input: { ...generationInput, instructions: " " },
          }),
        ),
      ),
    ).toMatchObject({ _tag: "HostValidationError", field: "input" });
  });
});
