import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { describe, expect, mock, spyOn, test } from "bun:test";
import * as realClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createArtifactRuntimeDistribution } from "../runtimes/runtime-distribution";
import { claudeSubagentEventSession } from "./claude-agent-sdk-event-session";
import { handleClaudeSdkMessage } from "./claude-agent-sdk-events";
import { createEventTestSession } from "./claude-agent-sdk-events.test-support";
import { createClaudeQueryFixture } from "./claude-agent-sdk-session-io.test-support";
import { createClaudeAgentSdkSessionStore } from "./claude-agent-sdk-session-store";
import { claudeSdkMessageFixture } from "./claude-agent-sdk-test-messages";
import type { ClaudeLiveEvent, CreateClaudeAgentSdkServiceInput } from "./claude-agent-sdk-types";

const claudeWorkspace1Scope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "claude",
} as const;

const createToolDiscovery = (): CreateClaudeAgentSdkServiceInput["toolDiscovery"] => ({
  discoverTool: () => Effect.die("unused"),
  resolveTool: () => Effect.die("unused"),
  resolveToolPath: () => Effect.succeed(process.execPath),
  validateToolPath: () => Effect.die("unused"),
});

describe("createClaudeAgentSdkSession", () => {
  test("fails a repository session when the workspace-bound OpenDucktor MCP is disconnected", async () => {
    const streamFinished = Promise.withResolvers<void>();
    const fakeQuery = createClaudeQueryFixture({
      close: () => streamFinished.resolve(),
      initializationResult: async () => ({
        account: {},
        agents: [],
        available_output_styles: [],
        claude_code_version: "2.1.306",
        commands: [],
        models: [],
        output_style: "default",
      }),
      mcpServerStatus: async () => [
        { name: "openducktor", status: "failed", error: "bridge unavailable" },
      ],
      return: async () => {
        streamFinished.resolve();
        return { done: true, value: undefined } as const;
      },
      async *[Symbol.asyncIterator]() {
        await streamFinished.promise;
        yield* [];
      },
    });
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);

    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };

      await expect(
        createClaudeAgentSdkSession({
          checkoutPath: process.cwd(),
          emit: () => {},
          input: {
            ...claudeWorkspace1Scope,
            workingDirectory: process.cwd(),
            runtimePolicy: { kind: "claude" },
            sessionScope: { kind: "repository", workspaceId: "workspace-1" },
            systemPrompt: "Help with this repository",
          },
          initialTodos: [],
          now: () => "2026-06-25T20:00:00.000Z",
          randomId: () => "id",
          resolvedDependencies: {
            claudeExecutablePath: process.execPath,
            mcpBridgeConnection: {
              workspaceId: "workspace-1",
              hostUrl: "http://127.0.0.1:1",
              hostToken: "bridge-secret-value",
            },
            mcpCommand: [process.execPath],
          },
          runtimeId: "runtime-1",
          serviceInput,
          sessionInput: {
            externalSessionId: "session-repository",
            options: { sessionId: "session-repository" },
            startedMessage: "Started repository session",
            title: "Repository session",
          },
          sessionStore,
        }),
      ).rejects.toMatchObject({
        operation: "claudeRuntime.requireOpenDucktorMcp",
        message:
          "OpenDucktor MCP server 'openducktor' is not connected for repository Claude session 'session-repository': failed (bridge unavailable).",
      });
      expect(sessionStore.get("session-repository")).toBeUndefined();
      expect(fakeQuery.setMcpPermissionModeOverride).not.toHaveBeenCalled();
    } finally {
      streamFinished.resolve();
      querySpy.mockRestore();
    }
  });

  test.each([undefined, "auto"] as const)(
    "starts a session with %s mode without a policy notice before Claude reports its mode",
    async (permissionMode) => {
      const streamFinished = Promise.withResolvers<void>();
      const fakeQuery = createClaudeQueryFixture({
        close: () => streamFinished.resolve(),
        initializationResult: async () => ({
          account: {},
          agents: [],
          available_output_styles: [],
          claude_code_version: "2.1.306",
          commands: [],
          models: [],
          output_style: "default",
        }),
        async *[Symbol.asyncIterator]() {
          await streamFinished.promise;
          yield* [];
        },
      });
      const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);

      try {
        const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
        const events: ClaudeLiveEvent[] = [];
        const sessionStore = createClaudeAgentSdkSessionStore();
        const serviceInput: CreateClaudeAgentSdkServiceInput = {
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          composerPredictionsEnabled: () => false,
          claudeExecutablePath: process.execPath,
          launchPolicy: {
            resolve: () => Effect.succeed({}),
          },
          onBackgroundFailure: () => Effect.void,
          resolveCheckoutPath: () => Effect.succeed(process.cwd()),
          resolveMcpBridgeConnection: () => Effect.die("unused"),
          runtimeDistribution: createArtifactRuntimeDistribution({
            mcpLauncher: { kind: "executable", executablePath: process.execPath },
          }),
          sessionStore,
          toolDiscovery: createToolDiscovery(),
        };

        await expect(
          createClaudeAgentSdkSession({
            checkoutPath: process.cwd(),
            emit: (_session, event) => events.push(event),
            input: {
              ...claudeWorkspace1Scope,
              workingDirectory: process.cwd(),
              runtimePolicy: { kind: "claude" },
              sessionScope: {
                kind: "workflow",
                workspaceId: "repo",
                taskId: "task-1",
                role: "build",
              },
              systemPrompt: "Build",
            },
            initialTodos: [],
            now: () => "2026-06-25T20:00:00.000Z",
            randomId: () => "id",
            resolvedDependencies: {
              claudeExecutablePath: process.execPath,
              mcpBridgeConnection: {
                workspaceId: "workspace-1",
                hostUrl: "http://127.0.0.1:1",
                hostToken: "bridge-secret-value",
              },
              mcpCommand: [process.execPath],
            },
            runtimeId: "runtime-1",
            serviceInput,
            sessionInput: {
              externalSessionId: "session-1",
              claudePolicy: permissionMode ? { permissionMode } : null,
              options: {},
              startedMessage: "Started build session",
            },
            sessionStore,
          }),
        ).resolves.toMatchObject({
          externalSessionId: "session-1",
          status: "idle",
        });

        expect(events.map((event) => event.type)).toEqual(["session_started", "session_idle"]);
        const session = sessionStore.get("session-1");
        if (!session) {
          throw new Error("Expected initialized session");
        }
        sessionStore.close(session);
      } finally {
        streamFinished.resolve();
        querySpy.mockRestore();
      }
    },
  );

  test.each([
    { name: "fresh", options: {}, events: ["session_started", "session_idle"] },
    { name: "restored", options: { resume: "session-1" }, events: [] },
    {
      name: "restored child with excluded MCP overrides",
      child: true,
      options: { resume: "session-1" },
      events: [],
    },
    {
      name: "forked",
      options: { resume: "source-session", forkSession: true },
      events: ["session_started", "session_idle"],
    },
  ])("publishes startup activity only for new sessions: $name", async (scenario) => {
    const streamFinished = Promise.withResolvers<void>();
    const fakeQuery = createClaudeQueryFixture({
      close: () => streamFinished.resolve(),
      initializationResult: async () => ({
        account: {},
        agents: [],
        available_output_styles: [],
        claude_code_version: "2.1.306",
        commands: [],
        models: [],
        output_style: "default",
      }),
      async *[Symbol.asyncIterator]() {
        await streamFinished.promise;
        yield* [];
      },
    });
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);

    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const events: ClaudeLiveEvent[] = [];
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };

      await expect(
        createClaudeAgentSdkSession({
          checkoutPath: process.cwd(),
          emit: (_session, event) => events.push(event),
          input: {
            ...claudeWorkspace1Scope,
            workingDirectory: process.cwd(),
            runtimePolicy: { kind: "claude" },
            sessionScope: {
              kind: "workflow",
              workspaceId: "repo",
              taskId: "task-1",
              role: "build",
              ...(scenario.child && {
                subagent: {
                  subagentId: "review",
                  binding: {
                    native: [{ kind: "claude" as const, policy: {} }],
                    mcpTools: [],
                    rolePolicy: { tools: [], readOnly: true },
                  },
                },
              }),
            },
            ...(scenario.child && {
              mcpPlan: {
                onRuntimeFailure: "fail" as const,
                overrides: [
                  {
                    name: "private",
                    enabled: true,
                    definition: { type: "http", url: "https://example.test/mcp" },
                  },
                ],
              },
            }),
            systemPrompt: "Build",
          },
          initialTodos: [],
          now: () => "2026-06-25T20:00:00.000Z",
          randomId: () => "id",
          resolvedDependencies: {
            claudeExecutablePath: process.execPath,
            mcpBridgeConnection: {
              workspaceId: "workspace-1",
              hostUrl: "http://127.0.0.1:1",
              hostToken: "bridge-secret-value",
            },
            mcpCommand: [process.execPath],
          },
          runtimeId: "runtime-1",
          serviceInput,
          sessionInput: {
            externalSessionId: "session-1",
            options: scenario.options,
            startedMessage: "Started build session",
          },
          sessionStore,
        }),
      ).resolves.toMatchObject({
        externalSessionId: "session-1",
        status: "idle",
      });

      if (scenario.child) {
        expect(fakeQuery.mcpServerStatus).not.toHaveBeenCalled();
        expect(querySpy.mock.calls[0]?.[0].options?.mcpServers?.private).toBeUndefined();
      }
      expect(events.map((event) => event.type)).toEqual([...scenario.events]);
      const session = sessionStore.get("session-1");
      if (!session) {
        throw new Error("Expected initialized session");
      }
      sessionStore.close(session);
    } finally {
      streamFinished.resolve();
      querySpy.mockRestore();
    }
  });

  test("shares nested transcript state between SDK hooks and session events", async () => {
    const streamFinished = Promise.withResolvers<void>();
    const fakeQuery = createClaudeQueryFixture({
      close: () => streamFinished.resolve(),
      initializationResult: async () => ({
        account: {},
        agents: [],
        available_output_styles: [],
        claude_code_version: "2.1.306",
        commands: [],
        models: [],
        output_style: "default",
      }),
      async *[Symbol.asyncIterator]() {
        await streamFinished.promise;
        yield* [];
      },
    });
    let capturedOptions: realClaudeSdk.Options | undefined;
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(
      (input: Parameters<typeof realClaudeSdk.query>[0]) => {
        capturedOptions = input.options;
        return fakeQuery;
      },
    );

    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };

      await createClaudeAgentSdkSession({
        checkoutPath: process.cwd(),
        emit: () => {},
        input: {
          ...claudeWorkspace1Scope,
          workingDirectory: process.cwd(),
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          systemPrompt: "Build",
        },
        initialTodos: [],
        now: () => "2026-06-25T20:00:01.000Z",
        randomId: () => "id",
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "bridge-secret-value",
          },
          mcpCommand: [process.execPath],
        },
        runtimeId: "runtime-1",
        serviceInput,
        sessionInput: {
          externalSessionId: "session-1",
          options: {},
          startedMessage: "Started build session",
        },
        sessionStore,
      });

      const session = sessionStore.get("session-1");
      if (!session) {
        throw new Error("Expected initialized session");
      }
      session.subagentTaskIdsByToolUseId.set("agent-tool-1", "agent-1");
      const postToolUseHook = capturedOptions?.hooks?.PostToolUse?.[0]?.hooks[0];
      if (!postToolUseHook) {
        throw new Error("Expected PostToolUse hook");
      }
      await postToolUseHook(
        {
          hook_event_name: "PostToolUse",
          session_id: "session-1",
          transcript_path: "/home/test/.claude/projects/repo/session-1.jsonl",
          cwd: "/repo",
          agent_id: "agent-1",
          tool_name: "Read",
          tool_use_id: "inner-read-1",
          tool_input: { file_path: "/repo/README.md" },
          tool_response: { file: "/repo/README.md" },
          duration_ms: 250,
        },
        "inner-read-1",
        { signal: new AbortController().signal },
      );

      const childSession = claudeSubagentEventSession(session, "agent-tool-1");
      expect(childSession?.toolStartedAtMsByCallId.get("inner-read-1")).toBe(
        Date.parse("2026-06-25T20:00:00.750Z"),
      );
      expect(childSession?.toolEndedAtMsByCallId?.get("inner-read-1")).toBe(
        Date.parse("2026-06-25T20:00:01.000Z"),
      );
      sessionStore.close(session);
    } finally {
      streamFinished.resolve();
      querySpy.mockRestore();
    }
  });

  test("fails creation when the SDK stream ends before startup completes", async () => {
    const initialization =
      Promise.withResolvers<Awaited<ReturnType<realClaudeSdk.Query["initializationResult"]>>>();
    const fakeQuery = createClaudeQueryFixture({
      close: () => {},
      initializationResult: () => initialization.promise,
      async *[Symbol.asyncIterator]() {},
    });
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);

    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const events: ClaudeLiveEvent[] = [];
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };
      const createPromise = createClaudeAgentSdkSession({
        checkoutPath: process.cwd(),
        emit: (_session, event) => events.push(event),
        input: {
          ...claudeWorkspace1Scope,
          workingDirectory: process.cwd(),
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          systemPrompt: "Build",
        },
        initialTodos: [],
        now: () => "2026-06-25T20:00:00.000Z",
        randomId: () => "id",
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "bridge-secret-value",
          },
          mcpCommand: [process.execPath],
        },
        runtimeId: "runtime-1",
        serviceInput,
        sessionInput: {
          externalSessionId: "session-1",
          options: {},
          startedMessage: "Started build session",
        },
        sessionStore,
      });

      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(sessionStore.get("session-1")).toBeUndefined();
      initialization.resolve({
        account: {},
        agents: [],
        available_output_styles: [],
        claude_code_version: "2.1.306",
        commands: [],
        models: [],
        output_style: "default",
      });

      await expect(createPromise).rejects.toMatchObject({
        operation: "claudeRuntime.createSession",
        message: "Claude session 'session-1' stopped before startup completed.",
      });
      expect(events.some((event) => event.type === "session_started")).toBe(false);
      expect(sessionStore.get("session-1")).toBeUndefined();
    } finally {
      querySpy.mockRestore();
    }
  });

  test("starts a titled fresh session without renaming a transcript that does not exist yet", async () => {
    const streamFinished = Promise.withResolvers<void>();
    const fakeQuery = createClaudeQueryFixture({
      close: () => streamFinished.resolve(),
      initializationResult: async () => ({
        account: {},
        agents: [],
        available_output_styles: [],
        claude_code_version: "2.1.306",
        commands: [],
        models: [],
        output_style: "default",
      }),
      async *[Symbol.asyncIterator]() {
        await streamFinished.promise;
        yield* [];
      },
    });
    const renameSession = mock(async () => {
      throw new Error("fresh sessions must not be renamed before their first message");
    });
    const query = mock((_input: Parameters<typeof realClaudeSdk.query>[0]) => fakeQuery);
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(query);
    const renameSessionSpy = spyOn(realClaudeSdk, "renameSession").mockImplementation(
      renameSession,
    );

    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const events: ClaudeLiveEvent[] = [];
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };

      const summary = await createClaudeAgentSdkSession({
        checkoutPath: process.cwd(),
        emit: (_session, event) => events.push(event),
        input: {
          ...claudeWorkspace1Scope,
          workingDirectory: process.cwd(),
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          systemPrompt: "Build",
        },
        initialTodos: [],
        now: () => "2026-06-25T20:00:00.000Z",
        randomId: () => "id",
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "bridge-secret-value",
          },
          mcpCommand: [process.execPath],
        },
        runtimeId: "runtime-1",
        serviceInput,
        sessionInput: {
          externalSessionId: "session-1",
          options: { sessionId: "session-1" },
          startedMessage: "Started build session",
          title: "Builder",
        },
        sessionStore,
      });

      expect(summary).toMatchObject({
        externalSessionId: "session-1",
        status: "idle",
      });
      expect(query.mock.calls[0]?.[0].options?.title).toBe("Builder");
      expect(renameSession).not.toHaveBeenCalled();
      expect(events.map((event) => event.type)).toEqual(["session_started", "session_idle"]);
      const session = sessionStore.get("session-1");
      if (!session) {
        throw new Error("Expected initialized session");
      }
      sessionStore.close(session);
    } finally {
      streamFinished.resolve();
      querySpy.mockRestore();
      renameSessionSpy.mockRestore();
    }
  });

  test("reports continuation admission before a resumed session rename fails", async () => {
    const streamFinished = Promise.withResolvers<void>();
    const teardownFinished = Promise.withResolvers<void>();
    const teardownStarted = Promise.withResolvers<void>();
    const renameStarted = Promise.withResolvers<void>();
    const queryReturn = mock(async () => {
      teardownStarted.resolve();
      await teardownFinished.promise;
      return { done: true, value: undefined } as const;
    });
    const fakeQuery = createClaudeQueryFixture({
      close: () => streamFinished.resolve(),
      initializationResult: async () => ({
        account: {},
        agents: [],
        available_output_styles: [],
        claude_code_version: "2.1.306",
        commands: [],
        models: [],
        output_style: "default",
      }),
      async *[Symbol.asyncIterator]() {
        yield claudeSdkMessageFixture({
          type: "system",
          subtype: "session_state_changed",
          state: "running",
          uuid: "7b7fe9e0-fd84-476f-8610-4c9ce2beb135",
          session_id: "session-1",
        });
        await streamFinished.promise;
        yield* [];
      },
      return: queryReturn,
    });
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);
    const renameSessionSpy = spyOn(realClaudeSdk, "renameSession").mockImplementation(async () => {
      renameStarted.resolve();
      throw new Error("rename unavailable");
    });

    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const events: ClaudeLiveEvent[] = [];
      const onContinuationAdmission = mock(() => {});
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };

      const creation = createClaudeAgentSdkSession({
        checkoutPath: process.cwd(),
        emit: (_session, event) => events.push(event),
        input: {
          ...claudeWorkspace1Scope,
          workingDirectory: process.cwd(),
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          systemPrompt: "Build",
        },
        initialTodos: [],
        now: () => "2026-06-25T20:00:00.000Z",
        onContinuationAdmission,
        randomId: () => "id",
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "bridge-secret-value",
          },
          mcpCommand: [process.execPath],
        },
        runtimeId: "runtime-1",
        serviceInput,
        sessionInput: {
          externalSessionId: "session-1",
          options: { resume: "session-1" },
          resumeInterruptedTurn: true,
          startedMessage: "Resumed build session",
          title: "Builder",
        },
        sessionStore,
      });
      let creationSettled = false;
      void creation.then(
        () => {
          creationSettled = true;
        },
        () => {
          creationSettled = true;
        },
      );

      await renameStarted.promise;
      await teardownStarted.promise;

      expect(onContinuationAdmission).toHaveBeenCalledTimes(1);
      expect(queryReturn).toHaveBeenCalledTimes(1);
      expect(creationSettled).toBe(false);

      teardownFinished.resolve();
      await expect(creation).rejects.toThrow("rename unavailable");

      expect(events.some((event) => event.type === "session_started")).toBe(false);
      expect(events.some((event) => event.type === "transcript_retracted")).toBe(false);
      expect(sessionStore.get("session-1")).toBeUndefined();
    } finally {
      streamFinished.resolve();
      teardownFinished.resolve();
      querySpy.mockRestore();
      renameSessionSpy.mockRestore();
    }
  });

  test("keeps a resumed repository session when the durable title cannot be reconciled", async () => {
    const streamFinished = Promise.withResolvers<void>();
    const fakeQuery = createClaudeQueryFixture({
      close: () => streamFinished.resolve(),
      initializationResult: async () => ({
        account: {},
        agents: [],
        available_output_styles: [],
        claude_code_version: "2.1.306",
        commands: [],
        models: [],
        output_style: "default",
      }),
      mcpServerStatus: async () => [{ name: "openducktor", status: "connected" }],
      async *[Symbol.asyncIterator]() {
        await streamFinished.promise;
        yield* [];
      },
    });
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);
    const renameSessionSpy = spyOn(realClaudeSdk, "renameSession").mockImplementation(async () => {
      throw new Error("rename unavailable");
    });

    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const events: ClaudeLiveEvent[] = [];
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };

      const summary = await createClaudeAgentSdkSession({
        checkoutPath: process.cwd(),
        emit: (_session, event) => events.push(event),
        input: {
          ...claudeWorkspace1Scope,
          workingDirectory: process.cwd(),
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "repository", workspaceId: "workspace-1", title: "Fairnest" },
          systemPrompt: "",
        },
        initialTodos: [],
        now: () => "2026-06-25T20:00:00.000Z",
        randomId: () => "id",
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "bridge-secret-value",
          },
          mcpCommand: [process.execPath],
        },
        runtimeId: "runtime-1",
        serviceInput,
        sessionInput: {
          externalSessionId: "session-1",
          options: { resume: "session-1" },
          reconcileTitle: true,
          startedMessage: "Resumed session",
          title: "Fairnest",
        },
        sessionStore,
      });

      expect(renameSessionSpy).toHaveBeenCalledTimes(1);
      expect(renameSessionSpy.mock.calls[0]?.[0]).toBe("session-1");
      expect(renameSessionSpy.mock.calls[0]?.[1]).toBe("Fairnest");
      expect(summary.title).toBeUndefined();
      expect(summary.sessionAssociation).toEqual({
        kind: "repository",
        workspaceId: "workspace-1",
      });
      const session = sessionStore.get("session-1");
      if (session) sessionStore.close(session);
    } finally {
      streamFinished.resolve();
      querySpy.mockRestore();
      renameSessionSpy.mockRestore();
    }
  });

  test("waits for continuation admission before clearing prior policy feedback", async () => {
    const streamFinished = Promise.withResolvers<void>();
    const admissionGate = Promise.withResolvers<void>();
    const fakeQuery = createClaudeQueryFixture({
      close: () => streamFinished.resolve(),
      async *[Symbol.asyncIterator]() {
        await admissionGate.promise;
        yield claudeSdkMessageFixture({
          type: "system",
          subtype: "init",
          permissionMode: "default",
          session_id: "session-continuation",
        });
        yield {
          ...claudeSdkMessageFixture({
            type: "user",
            message: { role: "user", content: [{ type: "text", text: "Continue" }] },
            parent_tool_use_id: null,
            session_id: "session-continuation",
            uuid: "94db8937-6c10-4cfe-9aac-7bc9bc72f004",
          }),
          isSynthetic: true,
        };
        yield claudeSdkMessageFixture({
          type: "system",
          subtype: "session_state_changed",
          state: "running",
          uuid: "7b7fe9e0-fd84-476f-8610-4c9ce2beb135",
          session_id: "session-continuation",
        });
        await streamFinished.promise;
        yield* [];
      },
    });
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);

    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const events: ClaudeLiveEvent[] = [];
      const priorSession = createEventTestSession();
      priorSession.externalSessionId = "session-continuation";
      priorSession.requestedPermissionMode = "auto";
      handleClaudeSdkMessage({
        session: priorSession,
        message: claudeSdkMessageFixture({
          type: "system",
          subtype: "init",
          permissionMode: "default",
          session_id: "session-continuation",
        }),
        timestamp: "2026-06-25T19:59:00.000Z",
        modelSelection: (model) => ({
          providerId: "claude",
          modelId: model,
          runtimeKind: "claude",
        }),
        emit: (event) => events.push(event),
      });
      const priorNotice = events.find((event) => event.type === "session_policy_notice");
      expect(priorNotice).toBeDefined();
      const onContinuationAdmission = mock(() => {});
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };

      const creation = createClaudeAgentSdkSession({
        checkoutPath: process.cwd(),
        emit: (_session, event) => events.push(event),
        input: {
          ...claudeWorkspace1Scope,
          workingDirectory: process.cwd(),
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          systemPrompt: "Build",
        },
        initialTodos: [],
        now: () => "2026-06-25T20:00:00.000Z",
        onContinuationAdmission,
        randomId: () => "id",
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "bridge-secret-value",
          },
          mcpCommand: [process.execPath],
        },
        runtimeId: "runtime-1",
        serviceInput,
        sessionInput: {
          externalSessionId: "session-continuation",
          options: {},
          resumeInterruptedTurn: true,
          startedMessage: "Continued build session",
        },
        sessionStore,
      });

      await Promise.resolve();
      await Promise.resolve();
      expect(events.map((event) => event.type)).toEqual(["session_policy_notice"]);

      admissionGate.resolve();
      await expect(creation).resolves.toMatchObject({
        externalSessionId: "session-continuation",
        status: "running",
      });
      expect(events.map((event) => event.type)).toEqual([
        "session_policy_notice",
        "transcript_retracted",
        "session_started",
      ]);
      expect(events[1]).toMatchObject({
        externalSessionId: "session-continuation",
        messageIds: [priorNotice?.messageId],
      });
      expect(onContinuationAdmission).toHaveBeenCalledTimes(1);
      const session = sessionStore.get("session-continuation");
      if (!session) {
        throw new Error("Expected the admitted continuation session");
      }
      expect(session.activity).toBe("running");
      sessionStore.close(session);
    } finally {
      streamFinished.resolve();
      querySpy.mockRestore();
    }
  });

  test("admits a continuation from the hidden synthetic user turn", async () => {
    const streamFinished = Promise.withResolvers<void>();
    const fakeQuery = createClaudeQueryFixture({
      close: () => streamFinished.resolve(),
      async *[Symbol.asyncIterator]() {
        yield {
          ...claudeSdkMessageFixture({
            type: "user",
            message: { role: "user", content: [{ type: "text", text: "Continue" }] },
            parent_tool_use_id: null,
            session_id: "session-continuation",
            uuid: "7b7fe9e0-fd84-476f-8610-4c9ce2beb135",
          }),
          isSynthetic: true,
        };
        await streamFinished.promise;
        yield* [];
      },
    });
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);

    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const events: ClaudeLiveEvent[] = [];
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };

      await expect(
        createClaudeAgentSdkSession({
          checkoutPath: process.cwd(),
          emit: (_session, event) => events.push(event),
          input: {
            ...claudeWorkspace1Scope,
            workingDirectory: process.cwd(),
            runtimePolicy: { kind: "claude" },
            sessionScope: {
              kind: "workflow",
              workspaceId: "repo",
              taskId: "task-1",
              role: "build",
            },
            systemPrompt: "Build",
          },
          initialTodos: [],
          now: () => "2026-06-25T20:00:00.000Z",
          randomId: () => "id",
          resolvedDependencies: {
            claudeExecutablePath: process.execPath,
            mcpBridgeConnection: {
              workspaceId: "workspace-1",
              hostUrl: "http://127.0.0.1:1",
              hostToken: "bridge-secret-value",
            },
            mcpCommand: [process.execPath],
          },
          runtimeId: "runtime-1",
          serviceInput,
          sessionInput: {
            externalSessionId: "session-continuation",
            options: {},
            resumeInterruptedTurn: true,
            startedMessage: "Continued build session",
          },
          sessionStore,
        }),
      ).resolves.toMatchObject({
        externalSessionId: "session-continuation",
        status: "running",
      });
      expect(events.map((event) => event.type)).toEqual([
        "transcript_retracted",
        "session_started",
      ]);
      const session = sessionStore.get("session-continuation");
      if (!session) {
        throw new Error("Expected the admitted continuation session");
      }
      sessionStore.close(session);
    } finally {
      streamFinished.resolve();
      querySpy.mockRestore();
    }
  });

  test("refuses a continuation that the runtime never admits", async () => {
    const { awaitClaudeContinuationAdmission } = await import("./claude-agent-sdk-session-factory");

    await expect(
      awaitClaudeContinuationAdmission({
        admission: new Promise<void>(() => {}),
        externalSessionId: "session-continuation",
        runtimeId: "runtime-1",
        timeoutMs: 5,
      }),
    ).rejects.toMatchObject({
      operation: "claudeRuntime.createSession",
      message:
        "Claude session 'session-continuation' did not start the interrupted-turn continuation within 5 ms.",
      cause: expect.objectContaining({
        reason: "continuation_failed",
        message:
          "Claude Code did not start the continuation for session 'session-continuation'. Send a new message to continue.",
      }),
    });
  });

  test.each(["completed", "stream_failed", "cleanup_failed"])(
    "reports a continuation failure when the stream ends before admission: %s",
    async (outcome) => {
      const streamError = new Error("stream failed");
      const cleanupError = new Error("cleanup failed");
      const fakeQuery = createClaudeQueryFixture({
        close: () => {},
        return: async () => {
          if (outcome === "cleanup_failed") throw cleanupError;
          return { done: true, value: undefined };
        },
        async *[Symbol.asyncIterator]() {
          if (outcome === "stream_failed") throw streamError;
          yield* [];
        },
      });
      const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);

      try {
        const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
        const events: ClaudeLiveEvent[] = [];
        const sessionStore = createClaudeAgentSdkSessionStore();
        const serviceInput: CreateClaudeAgentSdkServiceInput = {
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          composerPredictionsEnabled: () => false,
          claudeExecutablePath: process.execPath,
          launchPolicy: {
            resolve: () => Effect.succeed({}),
          },
          onBackgroundFailure: () => Effect.void,
          resolveCheckoutPath: () => Effect.succeed(process.cwd()),
          resolveMcpBridgeConnection: () => Effect.die("unused"),
          runtimeDistribution: createArtifactRuntimeDistribution({
            mcpLauncher: { kind: "executable", executablePath: process.execPath },
          }),
          sessionStore,
          toolDiscovery: createToolDiscovery(),
        };

        await expect(
          createClaudeAgentSdkSession({
            checkoutPath: process.cwd(),
            emit: (_session, event) => events.push(event),
            input: {
              ...claudeWorkspace1Scope,
              workingDirectory: process.cwd(),
              runtimePolicy: { kind: "claude" },
              sessionScope: {
                kind: "workflow",
                workspaceId: "repo",
                taskId: "task-1",
                role: "build",
              },
              systemPrompt: "Build",
            },
            initialTodos: [],
            now: () => "2026-06-25T20:00:00.000Z",
            randomId: () => "id",
            resolvedDependencies: {
              claudeExecutablePath: process.execPath,
              mcpBridgeConnection: {
                workspaceId: "workspace-1",
                hostUrl: "http://127.0.0.1:1",
                hostToken: "bridge-secret-value",
              },
              mcpCommand: [process.execPath],
            },
            runtimeId: "runtime-1",
            serviceInput,
            sessionInput: {
              externalSessionId: "session-continuation",
              options: {},
              resumeInterruptedTurn: true,
              startedMessage: "Continued build session",
            },
            sessionStore,
          }),
        ).rejects.toMatchObject({
          operation: "claudeRuntime.createSession",
          message: expect.stringContaining(
            "Claude session 'session-continuation' ended before it admitted the interrupted-turn continuation.",
          ),
          cause: expect.objectContaining({ reason: "continuation_failed" }),
        });

        expect(sessionStore.get("session-continuation")).toBeUndefined();
        expect(events.some((event) => event.type === "session_started")).toBe(false);
        expect(events.some((event) => event.type === "transcript_retracted")).toBe(false);
        expect(
          events.some(
            (event) => event.type === "session_finished" || event.type === "session_error",
          ),
        ).toBe(false);
      } finally {
        querySpy.mockRestore();
      }
    },
  );

  test.each([
    {
      label: "SDK initialization startup failures",
      secret: "sk-ant-init-secret-888",
      externalSessionId: "session-init-fail",
      mockQuery: (secret: string) => () =>
        createClaudeQueryFixture({
          initializationResult: async () => {
            throw new Error(`SDK init failed with key ${secret}`);
          },
          async *[Symbol.asyncIterator]() {
            yield* [];
          },
        }),
    },
    {
      label: "synchronous SDK query constructor throws",
      secret: "sk-ant-sync-secret-999",
      externalSessionId: "session-sync-fail",
      mockQuery: (secret: string) => () => {
        throw new Error(`Sync query launch failed with ${secret}`);
      },
    },
  ])("redacts profile secrets from $label", async ({ secret, externalSessionId, mockQuery }) => {
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(mockQuery(secret));
    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const sessionStore = createClaudeAgentSdkSessionStore();
      const serviceInput: CreateClaudeAgentSdkServiceInput = {
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        claudeExecutablePath: process.execPath,
        launchPolicy: { resolve: () => Effect.succeed({}) },
        onBackgroundFailure: () => Effect.void,
        redact: (text) => text.replaceAll(secret, "[REDACTED]"),
        resolveCheckoutPath: () => Effect.succeed(process.cwd()),
        resolveMcpBridgeConnection: () => Effect.die("unused"),
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: { kind: "executable", executablePath: process.execPath },
        }),
        sessionStore,
        toolDiscovery: createToolDiscovery(),
      };

      let caught: Error | null = null;
      try {
        await createClaudeAgentSdkSession({
          checkoutPath: process.cwd(),
          emit: () => {},
          input: {
            ...claudeWorkspace1Scope,
            workingDirectory: process.cwd(),
            runtimePolicy: { kind: "claude" },
            sessionScope: {
              kind: "workflow",
              workspaceId: "repo",
              taskId: "task-1",
              role: "build",
            },
            systemPrompt: "Build",
          },
          initialTodos: [],
          now: () => "2026-06-25T20:00:01.000Z",
          randomId: () => "id",
          resolvedDependencies: {
            claudeExecutablePath: process.execPath,
            mcpBridgeConnection: {
              workspaceId: "workspace-1",
              hostUrl: "http://127.0.0.1:1",
              hostToken: "bridge-secret-value",
            },
            mcpCommand: [process.execPath],
          },
          runtimeId: "runtime-1",
          serviceInput,
          sessionInput: {
            externalSessionId,
            options: {},
            startedMessage: "Started build session",
          },
          sessionStore,
        });
      } catch (error) {
        caught = error instanceof Error ? error : new Error(String(error));
      }

      expect(caught).toBeInstanceOf(Error);
      expect(caught?.message).toContain("[REDACTED]");
      expect(caught?.message).not.toContain(secret);
    } finally {
      querySpy.mockRestore();
    }
  });
});

describe("createClaudeAgentSdkSession for a Workflow designer session", () => {
  const startDesignerSession = async (query: Partial<realClaudeSdk.Query>, delegated = false) => {
    const streamFinished = Promise.withResolvers<void>();
    const fakeQuery = createClaudeQueryFixture({
      close: () => streamFinished.resolve(),
      return: async () => {
        streamFinished.resolve();
        return { done: true, value: undefined } as const;
      },
      async *[Symbol.asyncIterator]() {
        await streamFinished.promise;
        yield* [];
      },
      ...query,
    });
    const querySpy = spyOn(realClaudeSdk, "query").mockImplementation(() => fakeQuery);
    const sessionStore = createClaudeAgentSdkSessionStore();
    const onWorkAccepted = mock(() => {});
    try {
      const { createClaudeAgentSdkSession } = await import("./claude-agent-sdk-session-factory");
      const started = createClaudeAgentSdkSession({
        checkoutPath: process.cwd(),
        emit: () => {},
        input: {
          ...claudeWorkspace1Scope,
          workingDirectory: process.cwd(),
          runtimePolicy: { kind: "claude" },
          sessionScope: {
            kind: "repository",
            workspaceId: "workspace-1",
            builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
            ...(delegated && {
              subagent: {
                subagentId: "review",
                binding: {
                  native: [{ kind: "claude" as const, policy: {} }],
                  mcpTools: [],
                  rolePolicy: { tools: [], readOnly: true },
                },
              },
            }),
          },
          systemPrompt: "Design OpenDucktor workflows",
          onWorkAccepted,
        },
        initialTodos: [],
        now: () => "2026-12-02T10:00:00.000Z",
        randomId: () => "id",
        resolvedDependencies: {
          claudeExecutablePath: process.execPath,
          mcpBridgeConnection: {
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "bridge-secret-value",
          },
          mcpCommand: [process.execPath],
        },
        runtimeId: "runtime-1",
        serviceInput: {
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          composerPredictionsEnabled: () => false,
          claudeExecutablePath: process.execPath,
          launchPolicy: { resolve: () => Effect.succeed({}) },
          onBackgroundFailure: () => Effect.void,
          resolveCheckoutPath: () => Effect.succeed(process.cwd()),
          resolveMcpBridgeConnection: () => Effect.die("unused"),
          runtimeDistribution: createArtifactRuntimeDistribution({
            mcpLauncher: { kind: "executable", executablePath: process.execPath },
          }),
          sessionStore,
          toolDiscovery: createToolDiscovery(),
        },
        sessionInput: {
          externalSessionId: "designer-session",
          options: { sessionId: "designer-session" },
          startedMessage: "Started repository session",
        },
        sessionStore,
      });
      const [result] = await Promise.allSettled([started]);
      return { onWorkAccepted, result, sessionStore };
    } finally {
      streamFinished.resolve();
      querySpy.mockRestore();
    }
  };
  const connected = [
    { name: "openducktor", status: "connected" },
    { name: ODT_WORKFLOWS_MCP_SERVER_NAME, status: "connected" },
  ] as const;

  test("makes Claude ask for workflows tools before startup admits work", async () => {
    const setMcpPermissionModeOverride = mock(
      async (_serverName: string, _mode: "default" | "auto" | null) => ({}),
    );
    const started = await startDesignerSession({
      setMcpPermissionModeOverride,
      mcpServerStatus: async () => connected.map((status) => ({ ...status })),
    });

    expect(started.result).toMatchObject({
      status: "fulfilled",
      value: { externalSessionId: "designer-session" },
    });
    expect(setMcpPermissionModeOverride).toHaveBeenCalledTimes(1);
    expect(setMcpPermissionModeOverride).toHaveBeenCalledWith(
      ODT_WORKFLOWS_MCP_SERVER_NAME,
      "default",
    );
    expect(started.onWorkAccepted).toHaveBeenCalledTimes(1);
    started.sessionStore.get("designer-session")?.abortController.abort();
  });

  test("a delegated scope requires only the main MCP server", async () => {
    const setMcpPermissionModeOverride = mock(async () => ({}));
    const started = await startDesignerSession(
      {
        setMcpPermissionModeOverride,
        mcpServerStatus: async () => [{ name: "openducktor", status: "connected" }],
      },
      true,
    );
    expect(started.result.status).toBe("fulfilled");
    expect(setMcpPermissionModeOverride).not.toHaveBeenCalled();
    started.sessionStore.get("designer-session")?.abortController.abort();
  });

  test("fails startup and settles the session when Claude Code cannot require approval", async () => {
    const started = await startDesignerSession({
      setMcpPermissionModeOverride: async () => {
        throw new Error("Unsupported control request subtype: set_mcp_permission_mode_override");
      },
      mcpServerStatus: async () => connected.map((status) => ({ ...status })),
    });

    expect(started.result).toMatchObject({
      status: "rejected",
      reason: {
        operation: "claudeRuntime.requireWorkflowsApproval",
        message: expect.stringContaining(
          "Unsupported control request subtype: set_mcp_permission_mode_override. Run `claude update`, then open the session again.",
        ),
      },
    });
    expect(started.onWorkAccepted).not.toHaveBeenCalled();
    expect(started.sessionStore.get("designer-session")).toBeUndefined();
  });

  test("fails startup when the workflows server is not connected", async () => {
    const started = await startDesignerSession({
      setMcpPermissionModeOverride: async () => ({}),
      mcpServerStatus: async () => [
        { name: "openducktor", status: "connected" },
        {
          name: ODT_WORKFLOWS_MCP_SERVER_NAME,
          status: "failed",
          error: "workflows bridge unavailable",
        },
      ],
    });

    expect(started.result).toMatchObject({
      status: "rejected",
      reason: {
        operation: "claudeRuntime.requireOpenDucktorMcp",
        message: `OpenDucktor MCP server '${ODT_WORKFLOWS_MCP_SERVER_NAME}' is not connected for repository Claude session 'designer-session': failed (workflows bridge unavailable).`,
        details: { mcpServer: ODT_WORKFLOWS_MCP_SERVER_NAME, status: "failed" },
      },
    });
    expect(started.sessionStore.get("designer-session")).toBeUndefined();
  });
});
