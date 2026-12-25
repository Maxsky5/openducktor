import { describe, expect, test } from "bun:test";
import type { Options, SDKControlInitializeResponse } from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import {
  buildClaudeExecutableProbeOptions,
  createClaudeExecutableProbe,
} from "./claude-executable-probe";

const initializationResponse = (): SDKControlInitializeResponse => ({
  commands: [],
  agents: [],
  output_style: "default",
  available_output_styles: [],
  models: [],
  account: {},
  claude_code_version: "2.1.306",
});

describe("createClaudeExecutableProbe", () => {
  test("uses an isolated Agent SDK initialization and closes the query after success", async () => {
    let receivedOptions: Options | null = null;
    let closed = false;
    const probe = createClaudeExecutableProbe({
      readEnv: Effect.sync(() => ({ PATH: "/usr/bin" })),
      queryFactory(input) {
        receivedOptions = input.options;
        return {
          initializationResult: async () => initializationResponse(),
          close() {
            closed = true;
          },
        };
      },
    });

    await Effect.runPromise(probe.probeExecutable("/usr/local/bin/claude"));

    expect(receivedOptions).toMatchObject({
      allowedTools: [],
      env: {
        PATH: "/usr/bin",
        CLAUDE_AGENT_SDK_CLIENT_APP: "openducktor/runtime-probe",
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
      },
      mcpServers: {},
      pathToClaudeCodeExecutable: "/usr/local/bin/claude",
      persistSession: false,
      settingSources: [],
      strictMcpConfig: true,
      tools: [],
    });
    expect(closed).toBe(true);
  });

  test("preserves operational Agent SDK initialization failures", async () => {
    let cleanupFinished = false;
    const probe = createClaudeExecutableProbe({
      queryFactory() {
        return {
          initializationResult: () => Promise.reject(new Error("failed to start Claude Code")),
          close() {
            cleanupFinished = true;
          },
        };
      },
    });

    const failure = await Effect.runPromise(
      Effect.flip(probe.probeExecutable("/usr/local/bin/claude")),
    );

    expect(failure._tag).toBe("HostOperationError");
    if (failure._tag !== "HostOperationError") {
      throw new Error(`Expected HostOperationError, received ${failure._tag}`);
    }
    expect(failure.operation).toBe("claudeExecutableProbe.initialize");
    expect(failure.message).toBe(
      "Claude Code at '/usr/local/bin/claude' did not start. Failed to start Claude Code. Fix the reported problem, or run `claude update`. Then try again.",
    );
    expect(cleanupFinished).toBe(true);
  });

  test("rejects an initialization response without the Claude protocol shape", async () => {
    const probe = createClaudeExecutableProbe({
      queryFactory() {
        return {
          // @ts-expect-error This malformed response verifies protocol validation.
          initializationResult: async (): Promise<SDKControlInitializeResponse> => ({}),
          close() {},
        };
      },
    });

    const failure = await Effect.runPromise(
      Effect.flip(probe.probeExecutable("/usr/local/bin/not-claude")),
    );

    expect(failure._tag).toBe("RuntimeExecutableIncompatibleError");
  });

  test.each([undefined, "not-a-version", "2.1.305", "2.0.999", "1.99.999"])(
    "rejects unsupported native version %s and closes the query",
    async (version) => {
      let closed = false;
      const initialization = initializationResponse();
      if (version === undefined) delete initialization.claude_code_version;
      else initialization.claude_code_version = version;
      const probe = createClaudeExecutableProbe({
        queryFactory() {
          return {
            initializationResult: async () => initialization,
            close() {
              closed = true;
            },
          };
        },
      });

      const result = await Effect.runPromise(
        Effect.result(probe.probeExecutable("/usr/local/bin/claude")),
      );

      expect(result._tag).toBe("Failure");
      if (result._tag !== "Failure") throw new Error("Expected an incompatible executable.");
      expect(result.failure._tag).toBe("RuntimeExecutableIncompatibleError");
      expect(result.failure.message).toContain("2.1.306 or later");
      expect(result.failure.message).toContain("/usr/local/bin/claude");
      expect(result.failure.message).toContain("Run `claude update`");
      expect(closed).toBe(true);
    },
  );

  test.each(["2.1.307", "2.2.0", "3.0.0"])(
    "accepts compatible native version %s",
    async (version) => {
      const probe = createClaudeExecutableProbe({
        queryFactory() {
          return {
            initializationResult: async () => ({
              ...initializationResponse(),
              claude_code_version: version,
            }),
            close() {},
          };
        },
      });

      await Effect.runPromise(probe.probeExecutable("/usr/local/bin/claude"));
    },
  );

  test("preserves Agent SDK cleanup failures", async () => {
    const probe = createClaudeExecutableProbe({
      queryFactory() {
        return {
          initializationResult: async () => initializationResponse(),
          close() {
            throw new Error("cleanup failed");
          },
        };
      },
    });

    const failure = await Effect.runPromise(
      Effect.flip(probe.probeExecutable("/usr/local/bin/claude")),
    );

    expect(failure._tag).toBe("HostOperationError");
    if (failure._tag !== "HostOperationError") {
      throw new Error(`Expected HostOperationError, received ${failure._tag}`);
    }
    expect(failure.operation).toBe("claudeExecutableProbe.cleanup");
    expect(failure.message).toContain("cleanup failed");
  });
});

describe("buildClaudeExecutableProbeOptions", () => {
  test("uses the selected executable without loading user, project, tool, or MCP config", () => {
    const abortController = new AbortController();

    const options = buildClaudeExecutableProbeOptions({
      executablePath: "/opt/claude",
      processEnv: {},
      abortController,
    });

    expect(options.pathToClaudeCodeExecutable).toBe("/opt/claude");
    expect(options.abortController).toBe(abortController);
    expect(options.settingSources).toEqual([]);
    expect(options.tools).toEqual([]);
    expect(options.mcpServers).toEqual({});
    expect(options.persistSession).toBe(false);
  });

  test("names OpenDucktor as the Claude Code entrypoint instead of an inherited value", () => {
    const options = buildClaudeExecutableProbeOptions({
      executablePath: "/opt/claude",
      processEnv: { CLAUDE_CODE_ENTRYPOINT: "cli" },
      abortController: new AbortController(),
    });

    expect(options.env?.CLAUDE_CODE_ENTRYPOINT).toBe("openducktor");
  });
});
