import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { createClaudeServiceFixture as createService } from "./claude-agent-sdk-service.test-support";
import * as todos from "./claude-agent-sdk-todos";
import * as sessionFactory from "./claude-agent-sdk-session-factory";
import * as nativeSessions from "./claude-session-metadata";
import { describe, expect, mock, spyOn, test } from "bun:test";
import * as realClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID } from "@openducktor/contracts";
import { AgentRuntimeQueryError, InterruptedTurnResumeError } from "@openducktor/core";
import { Effect, Fiber } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import { createArtifactRuntimeDistribution } from "../runtimes/runtime-distribution";
import { scheduleClaudeLiveContextUsageRefresh } from "./claude-agent-sdk-context-usage";
import { consumeClaudeSession } from "./claude-agent-sdk-session-io";
import { createClaudeAgentSdkService } from "./claude-agent-sdk-service";
import { defaultDirectClaudeSdkHelpers } from "./claude-sdk-helper-client";
import {
  checkLiveClaudeContinuationEligibility,
  classifyPersistedClaudeContinuationFailure,
} from "./claude-agent-sdk-service-continuation";
import {
  createClaudeContextUsageResponse,
  createClaudeQueryFixture,
  createClaudeSession,
  openClaudeQueryWithMessages,
} from "./claude-agent-sdk-session-io.test-support";
import { createClaudeAgentSdkSessionStore } from "./claude-agent-sdk-session-store";
import type { ClaudeSession } from "./claude-agent-sdk-types";

const claudeRepoScope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "claude",
} as const;
const repoScope = { runnerId: TEST_RUNNER_ID, workspaceId: "repo" } as const;

const createSession = (overrides: Partial<ClaudeSession> = {}): ClaudeSession =>
  createClaudeSession({
    input: {
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree/",
      externalSessionId: "session-1",
      runtimePolicy: { kind: "claude" },
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
      systemPrompt: "Build",
    },
    runtimeId: "runtime-1",
    summary: {
      externalSessionId: "session-1",
      runtimeKind: "claude",
      workingDirectory: "/repo/worktree/",
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "repo",
        taskId: "task-1",
        role: "build",
      },
      startedAt: "2026-06-25T20:00:00.000Z",
      status: "idle",
    },
    ...overrides,
  });

describe("createClaudeAgentSdkService", () => {
  for (const operation of ["start", "fork", "resume", "resume child"] as const) {
    test(`${operation} applies the current policy on fresh and delegated activations`, async () => {
      const request = {
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        runtimePolicy: { kind: "claude" as const },
        sessionScope: {
          kind: "workflow" as const,
          workspaceId: "repo",
          taskId: "task-1",
          role: "qa" as const,
          ...(operation === "resume child" && {
            subagent: {
              subagentId: "worker",
              binding: {
                native: [{ kind: "claude" as const, policy: {} }],
                mcpTools: [],
                rolePolicy: { tools: [], readOnly: true },
              },
            },
          }),
        },
        systemPrompt: "Review",
      };
      const currentPolicy = {
        permissionMode: "default" as const,
        toolAvailability: { Artifact: true, Read: false },
      };
      const resolve = mock(
        (
          _input: Parameters<
            Parameters<typeof createClaudeAgentSdkService>[0]["launchPolicy"]["resolve"]
          >[0],
        ) => Effect.succeed(currentPolicy),
      );
      const namedIds: string[] = [];
      const nameSession = (externalSessionId: string) => void namedIds.push(externalSessionId);
      const launch = spyOn(sessionFactory, "createClaudeAgentSdkSession").mockImplementation(
        async (input) => {
          expect(input.sessionInput.claudePolicy).toEqual(
            operation === "resume" ? null : currentPolicy,
          );
          // The live adapter holds the events of a new session from this moment.
          expect(namedIds).toEqual(
            operation === "start" || operation === "fork"
              ? [input.sessionInput.externalSessionId]
              : [],
          );
          return createSession().summary;
        },
      );
      const loadTodos = spyOn(todos, "loadClaudeTodos").mockReturnValue(Effect.succeed([]));
      const service = createService(null, undefined, undefined, {
        launchPolicy: { resolve },
        resolveCheckoutPath: () => Effect.succeed("/repo"),
        resolveMcpBridgeConnection: () =>
          Effect.succeed({
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "test-token",
          }),
      });
      try {
        const effect =
          operation === "start"
            ? service.startSession(request, "runtime-1", nameSession)
            : operation === "fork"
              ? service.forkSession(
                  { ...request, parentExternalSessionId: "parent" },
                  "runtime-1",
                  nameSession,
                )
              : service.resumeSession({ ...request, externalSessionId: "original" }, "runtime-1");
        await Effect.runPromise(effect);
        expect(launch).toHaveBeenCalledTimes(1);
        if (operation === "resume") {
          expect(resolve).not.toHaveBeenCalled();
        } else {
          expect(resolve).toHaveBeenCalledWith({ role: "qa" });
        }
      } finally {
        launch.mockRestore();
        loadTodos.mockRestore();
        await Effect.runPromise(service.dispose());
      }
    });
  }

  test("imports a saved conversation only when live registration runs", async () => {
    const ref = {
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree/",
      externalSessionId: "session-1",
    };
    const workspaceScope = { kind: "repository" as const, workspaceId: "workspace-1" };
    const store = createClaudeAgentSdkSessionStore();
    const metadata = spyOn(nativeSessions, "getClaudeSessionMetadata").mockResolvedValue({
      ...ref,
      title: "Native title",
      updatedAt: 1,
    });
    const importedModel = {
      runtimeKind: "claude" as const,
      providerId: "claude",
      modelId: "native-claude",
      variant: "max",
    };
    const model = spyOn(nativeSessions, "loadClaudeSessionModel").mockReturnValue(
      Effect.succeed(importedModel),
    );
    const loadTodos = spyOn(todos, "loadClaudeTodos").mockReturnValue(Effect.succeed([]));
    const create = spyOn(sessionFactory, "createClaudeAgentSdkSession").mockImplementation(
      async (request) => {
        expect(request.sessionInput).toEqual({
          claudePolicy: null,
          externalSessionId: "session-1",
          options: { resume: "session-1" },
          preserveNativeSettings: true,
          startedMessage: "Imported session",
        });
        expect(request.input.sessionScope).toEqual(workspaceScope);
        expect(request.input.model).toEqual(importedModel);
        const session = createSession({ input: request.input, runtimeId: request.runtimeId });
        request.sessionStore.set(session);
        return session.summary;
      },
    );
    const service = createService(null, undefined, store, {
      resolveCheckoutPath: () => Effect.succeed("/repo"),
      resolveMcpBridgeConnection: () =>
        Effect.succeed({
          workspaceId: "workspace-1",
          hostUrl: "http://127.0.0.1:1",
          hostToken: "test-token",
        }),
    });
    try {
      const source = await Effect.runPromise(
        service.inspectSessionForImport({ ...ref, sessionScope: workspaceScope }, "runtime"),
      );
      expect(source.selectedModel).toEqual(importedModel);
      expect(create).not.toHaveBeenCalled();
      expect(store.get(ref.externalSessionId)).toBeUndefined();
      await Effect.runPromise(source.attach);
      expect(create).toHaveBeenCalledTimes(1);
      expect(store.get(ref.externalSessionId)).toBeDefined();
    } finally {
      metadata.mockRestore();
      model.mockRestore();
      loadTodos.mockRestore();
      create.mockRestore();
      await Effect.runPromise(service.dispose());
    }
  });

  test("resolves a cold child parent without starting or admitting a session", async () => {
    const emit = mock(() => {});
    const service = createService(null, emit);
    const ref = {
      ...claudeRepoScope,
      workingDirectory: "/repo",
      externalSessionId: "root::claude-subagent::child",
    };
    await expect(Effect.runPromise(service.resolveSessionParent(ref))).resolves.toBe("root");
    await expect(
      Effect.runPromise(service.resolveSessionParent({ ...ref, externalSessionId: "root" })),
    ).resolves.toBeNull();
    expect(emit).not.toHaveBeenCalled();
  });
  test("resumes and sends through a retained repository session without a fake workflow role", async () => {
    const repositoryScope = { kind: "repository", workspaceId: "repo" } as const;
    const mcpServerStatus = mock(async () => [
      { name: "openducktor", status: "connected" as const },
    ]);
    const repositorySession = createSession({
      input: {
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        externalSessionId: "session-1",
        runtimePolicy: { kind: "claude" },
        sessionScope: repositoryScope,
      },
      summary: {
        externalSessionId: "session-1",
        runtimeKind: "claude",
        workingDirectory: "/repo/worktree/",
        title: "Repository session",
        sessionAssociation: repositoryScope,
        startedAt: "2026-06-25T20:00:00.000Z",
        status: "idle",
      },
      query: createClaudeQueryFixture({
        close: mock(() => {}),
        getContextUsage: mock(async () => createClaudeContextUsageResponse(0, 0)),
        mcpServerStatus,
      }),
    });
    const service = createService(repositorySession);

    await expect(
      Effect.runPromise(
        service.resumeSession(
          {
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            externalSessionId: "session-1",
            runtimePolicy: { kind: "claude" },
            sessionScope: repositoryScope,
          },
          "runtime-claude",
        ),
      ),
    ).resolves.toMatchObject({ sessionAssociation: repositoryScope });
    await expect(
      Effect.runPromise(
        service.sendUserMessage(
          {
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            externalSessionId: "session-1",
            runtimePolicy: { kind: "claude" },
            delivery: "new_turn",
            sessionScope: repositoryScope,
            parts: [{ kind: "text", text: "Hello" }],
          },
          "runtime-claude",
        ),
      ),
    ).resolves.toMatchObject({ type: "user_message", externalSessionId: "session-1" });
    await expect(
      Effect.runPromise(
        service.loadSessionContextUsage({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1",
          runtimePolicy: { kind: "claude" },
          sessionScope: repositoryScope,
        }),
      ),
    ).resolves.toBeNull();
    expect(mcpServerStatus).toHaveBeenCalledTimes(2);
  });

  test("reconciles the durable repository title when a cold role-less session resumes", async () => {
    const store = createClaudeAgentSdkSessionStore();
    const loadTodos = spyOn(todos, "loadClaudeTodos").mockReturnValue(Effect.succeed([]));
    const attach = spyOn(sessionFactory, "createClaudeAgentSdkSession").mockImplementation(
      async (request) => {
        expect(request.sessionInput).toEqual({
          claudePolicy: null,
          externalSessionId: "session-1",
          options: { resume: "session-1" },
          reconcileTitle: true,
          restoreGoal: true,
          startedMessage: "Resumed session",
          title: "Fairnest",
        });
        const session = createSession({ input: request.input, runtimeId: request.runtimeId });
        request.sessionStore.set(session);
        return session.summary;
      },
    );
    const service = createService(null, undefined, store, {
      resolveCheckoutPath: () => Effect.succeed("/repo"),
      resolveMcpBridgeConnection: () =>
        Effect.succeed({
          workspaceId: "workspace-1",
          hostUrl: "http://127.0.0.1:1",
          hostToken: "test-token",
        }),
    });
    try {
      await Effect.runPromise(
        service.resumeSession(
          {
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            externalSessionId: "session-1",
            runtimePolicy: { kind: "claude" },
            sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
          },
          "runtime-claude",
        ),
      );

      expect(attach).toHaveBeenCalledTimes(1);
    } finally {
      const session = store.get("session-1");
      if (session) store.close(session);
      await Effect.runPromise(service.dispose());
      attach.mockRestore();
      loadTodos.mockRestore();
    }
  });

  test("retries the durable repository title on a retained resume", async () => {
    const renameSessionSpy = spyOn(realClaudeSdk, "renameSession").mockImplementation(
      async () => {},
    );
    const session = createSession({
      input: {
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        externalSessionId: "session-1",
        runtimePolicy: { kind: "claude" },
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
      },
      summary: {
        externalSessionId: "session-1",
        runtimeKind: "claude",
        workingDirectory: "/repo/worktree/",
        sessionAssociation: { kind: "repository", workspaceId: "repo" },
        startedAt: "2026-06-25T20:00:00.000Z",
        status: "idle",
      },
      query: createClaudeQueryFixture({
        mcpServerStatus: async () => [{ name: "openducktor", status: "connected" }],
      }),
    });
    const service = createService(session);
    try {
      await Effect.runPromise(
        service.resumeSession(
          {
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            externalSessionId: "session-1",
            runtimePolicy: { kind: "claude" },
            sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
          },
          "runtime-claude",
        ),
      );

      expect(renameSessionSpy).toHaveBeenCalledTimes(1);
      expect(renameSessionSpy.mock.calls[0]?.[0]).toBe("session-1");
      expect(renameSessionSpy.mock.calls[0]?.[1]).toBe("Fairnest");
      expect(session.summary.title).toBe("Fairnest");
    } finally {
      await Effect.runPromise(service.dispose());
      renameSessionSpy.mockRestore();
    }
  });

  test("keeps the runtime title when a retained resume cannot apply the durable title", async () => {
    const renameSessionSpy = spyOn(realClaudeSdk, "renameSession").mockImplementation(async () => {
      throw new Error("rename unavailable");
    });
    const session = createSession({
      input: {
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        externalSessionId: "session-1",
        runtimePolicy: { kind: "claude" },
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
      },
      summary: {
        externalSessionId: "session-1",
        runtimeKind: "claude",
        workingDirectory: "/repo/worktree/",
        sessionAssociation: { kind: "repository", workspaceId: "repo" },
        startedAt: "2026-06-25T20:00:00.000Z",
        status: "idle",
      },
      query: createClaudeQueryFixture({
        mcpServerStatus: async () => [{ name: "openducktor", status: "connected" }],
      }),
    });
    const service = createService(session);
    try {
      await Effect.runPromise(
        service.resumeSession(
          {
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            externalSessionId: "session-1",
            runtimePolicy: { kind: "claude" },
            sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
          },
          "runtime-claude",
        ),
      );

      expect(renameSessionSpy).toHaveBeenCalledTimes(1);
      expect(session.summary.title).toBeUndefined();
      expect(session.summary.sessionAssociation).toEqual({
        kind: "repository",
        workspaceId: "repo",
      });
    } finally {
      await Effect.runPromise(service.dispose());
      renameSessionSpy.mockRestore();
    }
  });

  test("rejects retained Claude session scope drift", async () => {
    const service = createService(
      createSession({
        input: {
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1",
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "repository", workspaceId: "repo" },
        },
        summary: {
          externalSessionId: "session-1",
          runtimeKind: "claude",
          workingDirectory: "/repo/worktree/",
          title: "Repository session",
          sessionAssociation: { kind: "repository", workspaceId: "repo" },
          startedAt: "2026-06-25T20:00:00.000Z",
          status: "idle",
        },
      }),
    );

    await expect(
      Effect.runPromise(
        service.resumeSession(
          {
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            externalSessionId: "session-1",
            runtimePolicy: { kind: "claude" },
            sessionScope: {
              kind: "workflow",
              workspaceId: "repo",
              taskId: "task-1",
              role: "build",
            },
          },
          "runtime-claude",
        ),
      ),
    ).rejects.toThrow(
      "registered repository scope for workspace 'repo' does not match requested workflow scope",
    );
  });

  test("loads persisted history for resumed and forked live sessions before a new user turn", async () => {
    const resumedSession = createSession();
    const forkedSession = createSession({
      input: {
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        runtimePolicy: { kind: "claude" },
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        systemPrompt: "Build",
        parentExternalSessionId: "parent-session",
      },
    });

    for (const session of [resumedSession, forkedSession]) {
      await expect(
        Effect.runPromise(
          createService(session).loadSessionHistory({
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            externalSessionId: session.externalSessionId,
            runtimePolicy: { kind: "claude" },
          }),
        ),
      ).rejects.toThrow("The selected Claude session is unavailable");
    }
  });

  test("loads live accepted history before a fresh session transcript exists", async () => {
    const session = createSession({
      activeSdkUserTurnCount: 1,
      activity: "running",
      acceptedUserMessages: [
        {
          messageId: "user-1",
          parts: [],
          text: "Inspect the prompt builder.",
          timestamp: "2026-06-25T20:00:01.000Z",
        },
      ],
      input: {
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        runtimePolicy: { kind: "claude" },
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        systemPrompt: "Build",
      },
    });

    await expect(
      Effect.runPromise(
        createService(session).loadSessionHistory({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1",
          runtimePolicy: { kind: "claude" },
        }),
      ),
    ).resolves.toEqual([
      {
        messageId: "user-1",
        role: "user",
        timestamp: "2026-06-25T20:00:01.000Z",
        text: "Inspect the prompt builder.",
        displayParts: [],
        state: "read",
        parts: [],
      },
    ]);
  });

  test("rejects live history reads from another working directory", () => {
    const service = createService(createSession());

    expect(() =>
      service.loadSessionHistory({
        ...claudeRepoScope,
        workingDirectory: "/repo/other-worktree/",
        externalSessionId: "session-1",
        runtimePolicy: { kind: "claude" },
      }),
    ).toThrow("The registered session belongs to another repository");
  });

  test("rejects live child history and TODO reads from another working directory", () => {
    const service = createService(createSession());
    const childExternalSessionId = "session-1::claude-subagent::child-1";
    const ref = {
      ...claudeRepoScope,
      workingDirectory: "/repo/other-worktree/",
      externalSessionId: childExternalSessionId,
      runtimePolicy: { kind: "claude" as const },
    };

    expect(() => service.loadSessionHistory(ref)).toThrow(
      "The registered session belongs to another repository",
    );
    expect(() => service.loadSessionTodos(ref)).toThrow(
      "The registered session belongs to another repository",
    );
  });

  test("loads detached root context usage but not parent usage for a subagent", async () => {
    const loadDetachedSessionContextUsage = mock(
      async (_input: {
        claudeExecutablePath: string;
        externalSessionId: string;
        processEnv?: NodeJS.ProcessEnv;
        workingDirectory: string;
      }) => ({
        totalTokens: 176_005,
        contextWindow: 272_000,
      }),
    );
    const sessionStore = createClaudeAgentSdkSessionStore({
      now: () => "2026-06-25T20:00:00.000Z",
    });
    const service = createClaudeAgentSdkService(
      {
        claudeExecutablePath: "/usr/local/bin/claude",
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        composerPredictionsEnabled: () => false,
        now: () => "2026-06-25T20:00:00.000Z",
        launchPolicy: {
          resolve: () => Effect.succeed({}),
        },
        onBackgroundFailure: () => Effect.void,
        processEnv: { HOME: "/home/user" },
        resolveCheckoutPath: () => Effect.succeed("/repo"),
        resolveMcpBridgeConnection: () => {
          throw new Error("unused");
        },
        runtimeDistribution: createArtifactRuntimeDistribution({
          mcpLauncher: {
            kind: "executable",
            executablePath: process.execPath,
          },
        }),
        sessionStore,
        toolDiscovery: {
          discoverTool: () => Effect.die("unused"),
          resolveTool: () => {
            throw new Error("unused");
          },
          resolveToolPath: () => Effect.succeed("/usr/local/bin/claude"),
          validateToolPath: (_toolId, executablePath) =>
            Effect.succeed({
              displayLabel: "Claude",
              path: executablePath,
              sourceCategory: "provided_path",
            }),
        },
      },
      { loadDetachedSessionContextUsage },
    );

    await expect(
      Effect.runPromise(
        service.loadSessionContextUsage({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1::claude-subagent::task-1",
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        }),
      ),
    ).resolves.toBeNull();

    expect(loadDetachedSessionContextUsage).not.toHaveBeenCalled();

    await expect(
      Effect.runPromise(
        service.loadSessionContextUsage({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1",
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        }),
      ),
    ).resolves.toEqual({ totalTokens: 176_005, contextWindow: 272_000 });

    expect(loadDetachedSessionContextUsage).toHaveBeenCalledTimes(1);
    expect(loadDetachedSessionContextUsage.mock.calls[0]?.[0]).toEqual({
      claudeExecutablePath: "/usr/local/bin/claude",
      externalSessionId: "session-1",
      processEnv: { HOME: "/home/user" },
      workingDirectory: "/repo/worktree/",
    });
  });

  test("does not report live parent context usage for a Claude subagent", async () => {
    const getContextUsage = mock(async () => createClaudeContextUsageResponse(176_005, 272_000));
    const service = createService(
      createSession({
        query: createClaudeQueryFixture({
          close: mock(() => {}),
          getContextUsage,
        }),
      }),
    );

    await expect(
      Effect.runPromise(
        service.loadSessionContextUsage({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1::claude-subagent::task-1",
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        }),
      ),
    ).resolves.toBeNull();

    expect(getContextUsage).not.toHaveBeenCalled();
  });

  test("reads context usage from an idle live Claude session without resuming it", async () => {
    const getContextUsage = mock(async () => createClaudeContextUsageResponse(176_005, 272_000));
    const service = createService(
      createSession({
        query: createClaudeQueryFixture({
          close: mock(() => {}),
          getContextUsage,
        }),
      }),
    );

    await expect(
      Effect.runPromise(
        service.loadSessionContextUsage({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1",
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        }),
      ),
    ).resolves.toEqual({ totalTokens: 176_005, contextWindow: 272_000 });

    expect(getContextUsage).toHaveBeenCalledTimes(1);
  });

  test("drains live context refreshes before releasing a session", async () => {
    const contextRead =
      Promise.withResolvers<ReturnType<typeof createClaudeContextUsageResponse>>();
    const queryClosed = Promise.withResolvers<void>();
    const session = createSession({
      query: createClaudeQueryFixture({
        close: mock(() => queryClosed.resolve()),
        getContextUsage: () => contextRead.promise,
      }),
    });
    scheduleClaudeLiveContextUsageRefresh({
      session,
      timestamp: "2026-06-25T20:00:01.000Z",
      emit: () => {},
      onBackgroundFailure: () => Effect.void,
    });

    let released = false;
    const releasePromise = Effect.runPromise(
      createService(session).releaseSession({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        externalSessionId: "session-1",
      }),
    ).then(() => {
      released = true;
    });
    await queryClosed.promise;
    await Promise.resolve();
    expect(released).toBe(false);

    contextRead.resolve(createClaudeContextUsageResponse(95_000, 200_000));
    await releasePromise;

    expect(released).toBe(true);
  });

  test("release joins consumer teardown after the registry entry is removed", async () => {
    const returning = Promise.withResolvers<void>();
    const returned = Promise.withResolvers<void>();
    const open = openClaudeQueryWithMessages([]);
    open.query.return = async () => {
      returning.resolve();
      await returned.promise;
      return { done: true, value: undefined };
    };
    const session = createSession({ query: open.query });
    const store = createClaudeAgentSdkSessionStore();
    const service = createService(session, undefined, store);
    const consumption = consumeClaudeSession({
      emitLive: () => {},
      session,
      sessionStore: store,
      emit: () => {},
      now: () => "2026-06-25T20:00:00.000Z",
      onBackgroundFailure: () => Effect.void,
    });
    open.release();
    await returning.promise;
    expect(store.get(session.externalSessionId)).toBeUndefined();
    let released = false;
    const releasing = Effect.runPromise(
      service.releaseSession({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        externalSessionId: session.externalSessionId,
      }),
    ).then(() => {
      released = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    try {
      expect(released).toBe(false);
    } finally {
      returned.resolve();
      await Promise.all([consumption, releasing]);
    }
  });

  test("returns the live Claude TODO snapshot", async () => {
    const todo = {
      id: "1",
      content: "Implement Facebook auth",
      status: "in_progress" as const,
      priority: "medium" as const,
    };
    const service = createService(
      createSession({
        todosById: new Map([[todo.id, todo]]),
      }),
    );

    await expect(
      Effect.runPromise(
        service.loadSessionTodos({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1",
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        }),
      ),
    ).resolves.toEqual([todo]);
  });

  test("fails the session start before store ownership when the file search prewarm fails", async () => {
    const sessionStore = createClaudeAgentSdkSessionStore({
      now: () => "2026-06-25T20:00:00.000Z",
    });
    const service = createService(null, undefined, sessionStore, {
      fileSearch: {
        dispose: () => {},
        prewarm: () => {
          throw new Error("fff native library not found");
        },
        release: () => {},
        search: async () => [],
      },
      resolveCheckoutPath: () => Effect.succeed("/repo"),
      resolveMcpBridgeConnection: () =>
        Effect.succeed({
          workspaceId: "workspace-1",
          hostUrl: "http://127.0.0.1:1",
          hostToken: "bridge-secret-value",
        }),
    });

    await expect(
      Effect.runPromise(
        service.startSession(
          {
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            runtimePolicy: { kind: "claude" },
            sessionScope: {
              kind: "workflow",
              workspaceId: "repo",
              taskId: "task-1",
              role: "build",
            },
            systemPrompt: "Build",
          },
          "runtime-claude",
          () => {},
        ),
      ),
    ).rejects.toThrow("fff native library not found");

    expect([...sessionStore.values()]).toEqual([]);
  });

  test("limits the Claude processes that start at once and lets an attached session pass", async () => {
    const attached = createSession();
    const requested = 6;
    const launches = Array.from({ length: requested }, () => ({
      entered: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
    }));
    let entered = 0;
    const create = spyOn(sessionFactory, "createClaudeAgentSdkSession").mockImplementation(
      async () => createSession().summary,
    );
    const service = createService(attached, undefined, undefined, {
      launchPolicy: {
        // A launch reads its policy first.
        resolve: () =>
          Effect.promise(async () => {
            const launch = launches[entered++];
            launch?.entered.resolve();
            await launch?.release.promise;
            return {};
          }),
      },
      resolveMcpBridgeConnection: () =>
        Effect.succeed({
          workspaceId: "workspace-1",
          hostUrl: "http://127.0.0.1:1",
          hostToken: "test-token",
        }),
    });
    const input = {
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree/",
      runtimePolicy: { kind: "claude" as const },
      sessionScope: attached.input.sessionScope,
      systemPrompt: "Build",
    };
    try {
      const sessions = Array.from({ length: requested }, () =>
        Effect.runPromise(service.startSession(input, "runtime-1", () => {})),
      );
      for (let turn = 0; turn < 20; turn++) await Effect.runPromise(Effect.yieldNow);
      const limit = entered;
      expect(limit).toBeGreaterThanOrEqual(1);
      expect(limit).toBeLessThanOrEqual(2);

      // An attached session starts no process, so it does not wait for the others.
      await Effect.runPromise(
        service.resumeSession({ ...input, externalSessionId: "session-1" }, "runtime-1"),
      );
      expect(entered).toBe(limit);

      for (let index = 0; index < requested; index++) {
        launches[index]?.release.resolve();
        await launches[index + limit]?.entered.promise;
        expect(entered).toBe(Math.min(requested, index + 1 + limit));
      }
      await Promise.all(sessions);
      expect(create).toHaveBeenCalledTimes(requested);
    } finally {
      create.mockRestore();
      await Effect.runPromise(service.dispose());
    }
  });

  test("starts no Claude process after an interrupted start", async () => {
    const settingsRequested = Promise.withResolvers<void>();
    const settings =
      Promise.withResolvers<
        Awaited<ReturnType<typeof defaultDirectClaudeSdkHelpers.resolveSettings>>
      >();
    const query = spyOn(realClaudeSdk, "query").mockImplementation(() => {
      throw new Error("Unexpected Claude process");
    });
    const create = spyOn(sessionFactory, "createClaudeAgentSdkSession");
    const sessionStore = createClaudeAgentSdkSessionStore();
    const service = createService(null, undefined, sessionStore, {
      sdkHelpers: {
        ...defaultDirectClaudeSdkHelpers,
        resolveSettings: () => {
          settingsRequested.resolve();
          return settings.promise;
        },
      },
      resolveCheckoutPath: () => Effect.succeed("/repo"),
      resolveMcpBridgeConnection: () =>
        Effect.succeed({
          workspaceId: "workspace-1",
          hostUrl: "http://127.0.0.1:1",
          hostToken: "bridge-secret-value",
        }),
    });
    try {
      const start = Effect.runFork(
        service.startSession(
          {
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            runtimePolicy: { kind: "claude" },
            sessionScope: { kind: "repository", workspaceId: "repo" },
            systemPrompt: "Help",
          },
          "runtime-claude",
          () => {},
        ),
      );
      await settingsRequested.promise;
      await Effect.runPromise(Fiber.interrupt(start));
      await Effect.runPromise(service.stopSessionsForRuntime("runtime-claude"));

      settings.resolve({ effective: {}, provenance: {}, sources: [] });
      // The interruption does not end the SDK startup, so wait until it settles.
      await Promise.allSettled([create.mock.results[0]?.value]);
      expect(query).not.toHaveBeenCalled();
      expect([...sessionStore.values()]).toEqual([]);
    } finally {
      create.mockRestore();
      query.mockRestore();
      await Effect.runPromise(service.dispose());
    }
  });

  test("disposes the file search and stops close tracking when the service stops", async () => {
    const sessionStore = createClaudeAgentSdkSessionStore({
      now: () => "2026-06-25T20:00:00.000Z",
    });
    const calls: string[] = [];
    const service = createService(createSession(), undefined, sessionStore, {
      fileSearch: {
        dispose: () => {
          calls.push("dispose");
        },
        prewarm: () => {},
        release: (workingDirectory) => {
          calls.push(`release:${workingDirectory}`);
        },
        search: async () => [],
      },
    });

    await Effect.runPromise(sessionStore.stopSessionsForRuntime("runtime-1"));
    expect(calls).toEqual(["release:/repo/worktree/"]);

    await Effect.runPromise(service.dispose());
    expect(calls).toEqual(["release:/repo/worktree/", "dispose"]);

    sessionStore.set(createSession());
    await Effect.runPromise(sessionStore.stopSessionsForRuntime("runtime-1"));
    expect(calls).toEqual(["release:/repo/worktree/", "dispose"]);
  });

  test("validates existing live session refs before resuming", async () => {
    const service = createService(createSession());

    await expect(
      Effect.runPromise(
        service.resumeSession(
          {
            runnerId: TEST_RUNNER_ID,
            workspaceId: "other-repo",
            runtimeKind: "claude",
            workingDirectory: "/repo/worktree",
            externalSessionId: "session-1",
            runtimePolicy: { kind: "claude" },
            sessionScope: {
              kind: "workflow",
              workspaceId: "repo",
              taskId: "task-1",
              role: "build",
            },
            systemPrompt: "Build",
          },
          "runtime-claude",
        ),
      ),
    ).rejects.toThrow(
      "Cannot resume Claude session 'session-1' from workspace 'other-repo' and working directory '/repo/worktree'",
    );
  });

  test("returns a typed failure when a send names another working directory", async () => {
    const service = createService(createSession());
    const result = await Effect.runPromise(
      Effect.result(
        service.sendUserMessage(
          {
            ...claudeRepoScope,
            workingDirectory: "/repo/other/",
            externalSessionId: "session-1",
            runtimePolicy: { kind: "claude" },
            sessionScope: {
              kind: "workflow",
              workspaceId: "repo",
              taskId: "task-1",
              role: "build",
            },
            parts: [{ kind: "text", text: "Hello" }],
            delivery: "new_turn",
          },
          "runtime-claude",
        ),
      ),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toBeInstanceOf(HostValidationError);
      expect(result.failure.message).toContain("Cannot send message Claude session 'session-1'");
    }
  });

  test("applies live Claude effort changes through the SDK session", async () => {
    const setModel = mock(async (_model?: string) => {});
    const applyFlagSettings = mock(async () => {});
    const session = createSession({
      model: {
        runtimeKind: "claude",
        providerId: "claude",
        modelId: "claude-opus-4-6",
        variant: "high",
      },
      query: createClaudeQueryFixture({
        applyFlagSettings,
        close: mock(() => {}),
        setModel,
      }),
    });
    const service = createService(session);

    await expect(
      Effect.runPromise(
        service.updateSessionModel(
          {
            sessionScope: {
              kind: "workflow",
              workspaceId: "repo",
              taskId: "task-1",
              role: "build",
            },
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            externalSessionId: "session-1",
            model: {
              providerId: "claude",
              modelId: "claude-opus-4-6",
              variant: "xhigh",
            },
          },
          "runtime-1",
        ),
      ),
    ).resolves.toBeUndefined();

    expect(setModel).not.toHaveBeenCalled();
    expect(applyFlagSettings).toHaveBeenCalledWith({ effortLevel: "xhigh" });
    expect(session.model?.variant).toBe("xhigh");
  });

  test("rejects a direct model update while a turn is running", async () => {
    const setModel = mock(async (_model?: string) => {});
    const applyFlagSettings = mock(async () => {});
    const runningModel = {
      runtimeKind: "claude" as const,
      providerId: "claude",
      modelId: "claude-sonnet-4-6",
      variant: "high",
    };
    const session = createSession({
      model: runningModel,
      sdkState: "running",
      query: createClaudeQueryFixture({ applyFlagSettings, close: mock(() => {}), setModel }),
    });
    const service = createService(session);
    const update = (model: { providerId: string; modelId: string; variant: string }) =>
      Effect.runPromise(
        service.updateSessionModel(
          {
            sessionScope: {
              kind: "workflow",
              workspaceId: "repo",
              taskId: "task-1",
              role: "build",
            },
            ...claudeRepoScope,
            workingDirectory: "/repo/worktree/",
            externalSessionId: "session-1",
            model,
          },
          "runtime-1",
        ),
      );

    await expect(
      update({ providerId: "claude", modelId: "claude-opus-4-6", variant: "xhigh" }),
    ).rejects.toThrow("Wait for the running turn");

    expect(setModel).not.toHaveBeenCalled();
    expect(applyFlagSettings).not.toHaveBeenCalled();
    expect(session.model).toEqual(runningModel);
    // An unsupported change still fails at once.
    await expect(
      update({ providerId: "claude", modelId: "claude-opus-4-6", variant: "unsupported" }),
    ).rejects.toThrow();
  });

  test("renames the live Claude session and keeps its workspace scope readable", async () => {
    const renameSession = mock(async () => {});
    const renameSessionSpy = spyOn(realClaudeSdk, "renameSession").mockImplementation(
      renameSession,
    );
    const ref = {
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree/",
      externalSessionId: "session-1",
    };
    try {
      const session = createSession({
        input: {
          ...ref,
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "repository", workspaceId: "workspace-1", title: "Fairnest" },
        },
        summary: {
          externalSessionId: "session-1",
          runtimeKind: "claude",
          workingDirectory: "/repo/worktree/",
          title: "Fairnest",
          sessionAssociation: { kind: "repository", workspaceId: "workspace-1", title: "Fairnest" },
          startedAt: "2026-06-25T20:00:00.000Z",
          status: "idle",
        },
      });
      const service = createService(session);

      const result = await Effect.runPromise(
        service.updateSessionTitle({ ...ref, title: "Renamed" }),
      );

      expect(renameSession).toHaveBeenCalledWith("session-1", "Renamed", {
        dir: "/repo/worktree/",
      });
      expect(result).toMatchObject({
        status: "renamed",
        summary: {
          title: "Renamed",
          sessionAssociation: { kind: "repository", workspaceId: "workspace-1", title: "Renamed" },
        },
      });
      await expect(
        Effect.runPromise(
          service.loadSessionTodos({
            ...ref,
            runtimePolicy: { kind: "claude" },
            sessionScope: { kind: "repository", workspaceId: "workspace-1" },
          }),
        ),
      ).resolves.toEqual([]);
    } finally {
      renameSessionSpy.mockRestore();
    }
  });

  test("reports a title update for an unknown Claude session as not attached", async () => {
    const service = createService(null);

    const result = await Effect.runPromise(
      service.updateSessionTitle({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        externalSessionId: "session-1",
        title: "Renamed",
      }),
    );

    expect(result).toEqual({ status: "not_attached" });
  });

  test("keeps the active Claude profile during a live model update", async () => {
    const session = createSession({
      model: {
        runtimeKind: "claude",
        providerId: "claude",
        modelId: "claude-sonnet-4-6",
        variant: "high",
        profileId: "build",
      },
      query: createClaudeQueryFixture({
        applyFlagSettings: mock(async () => {}),
        close: mock(() => {}),
        setModel: mock(async (_model?: string) => {}),
      }),
    });
    const service = createService(session);

    await Effect.runPromise(
      service.updateSessionModel(
        {
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1",
          model: {
            providerId: "claude",
            modelId: "claude-opus-4-6",
            variant: "xhigh",
          },
        },
        "runtime-1",
      ),
    );

    expect(session.model).toEqual({
      providerId: "claude",
      modelId: "claude-opus-4-6",
      variant: "xhigh",
      profileId: "build",
    });
  });

  test.each([
    ["repository", false],
    ["workflow", false],
    ["repository", true],
    ["designer", false],
  ] as const)(
    "attaches a cold %s conversation before applying its model (default=%s)",
    async (kind, reset) => {
      const sessionScope =
        kind === "repository"
          ? { kind: "repository" as const, workspaceId: "repo" }
          : kind === "designer"
            ? {
                kind: "repository" as const,
                workspaceId: "repo",
                builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
              }
            : {
                kind: "workflow" as const,
                workspaceId: "repo",
                taskId: "task-1",
                role: "build" as const,
              };
      const ref = {
        ...repoScope,
        workingDirectory: "/repo/worktree/",
        runtimeKind: "claude" as const,
        externalSessionId: "session-1",
        sessionScope,
      };
      const systemPrompt = kind === "designer" ? "Current Workflow designer prompt." : undefined;
      const store = createClaudeAgentSdkSessionStore();
      const operations: string[] = [];
      const setModel = mock(async (_model?: string) => {
        operations.push("setModel");
      });
      const applyFlagSettings = mock(async () => {});
      const inspect = spyOn(nativeSessions, "getClaudeSessionMetadata").mockResolvedValue({
        ...ref,
        title: "Native title",
        updatedAt: null,
      });
      const loadTodos = spyOn(todos, "loadClaudeTodos").mockReturnValue(Effect.succeed([]));
      const attach = spyOn(sessionFactory, "createClaudeAgentSdkSession").mockImplementation(
        async (request) => {
          operations.push("attach");
          expect(request.runtimeId).toBe("runtime-claude");
          // The host fills the current role prompt, and a cold attach sends it.
          expect(request.input).toMatchObject({ ...ref, systemPrompt: systemPrompt ?? "" });
          expect(request.input.model).toBeUndefined();
          expect(request.sessionInput).toEqual({
            claudePolicy: null,
            externalSessionId: "session-1",
            options: { resume: "session-1" },
            preserveNativeSettings: true,
            startedMessage: "Resumed session",
          });
          const session = createSession({
            input: request.input,
            model: undefined,
            runtimeId: request.runtimeId,
            query: createClaudeQueryFixture({ setModel, applyFlagSettings, close: () => {} }),
          });
          session.summary = {
            ...session.summary,
            sessionAssociation: sessionScope,
            title: "Native title",
          };
          request.sessionStore.set(session);
          return session.summary;
        },
      );
      const service = createService(null, undefined, store, {
        resolveCheckoutPath: () => Effect.succeed("/repo"),
        resolveMcpBridgeConnection: () =>
          Effect.succeed({
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "test-token",
          }),
      });
      try {
        const model = reset
          ? null
          : { providerId: "claude", modelId: "claude-opus-4-6", variant: "xhigh" };
        await Effect.runPromise(
          service.updateSessionModel({ ...ref, model, systemPrompt }, "runtime-claude"),
        );
        expect(operations).toEqual(["attach", "setModel"]);
        expect(inspect).toHaveBeenCalledWith(expect.objectContaining(ref));
        expect(setModel).toHaveBeenCalledWith(model?.modelId);
        expect(applyFlagSettings).toHaveBeenCalledWith({
          effortLevel: model?.variant ?? null,
          fastMode: false,
        });
        expect(store.get("session-1")?.model).toEqual(model ?? undefined);
        expect(store.get("session-1")?.summary.title).toBe("Native title");
        // The existing host save-failure compensation can restore the previous selection.
        await Effect.runPromise(
          service.updateSessionModel({ ...ref, model: null }, "runtime-claude"),
        );
        expect(attach).toHaveBeenCalledTimes(1);
        expect(setModel).toHaveBeenLastCalledWith(undefined);
        expect(store.get("session-1")?.model).toBeUndefined();
      } finally {
        const session = store.get("session-1");
        if (session) store.close(session);
        await Effect.runPromise(service.dispose());
        attach.mockRestore();
        loadTodos.mockRestore();
        inspect.mockRestore();
      }
    },
  );

  test.each(["inspect", "attach"] as const)(
    "rejects a cold model update when native %s fails",
    async (stage) => {
      const ref = {
        ...repoScope,
        workingDirectory: "/repo/worktree/",
        runtimeKind: "claude" as const,
        externalSessionId: "session-1",
        sessionScope: { kind: "repository" as const, workspaceId: "repo" },
      };
      const store = createClaudeAgentSdkSessionStore();
      const inspect = spyOn(nativeSessions, "getClaudeSessionMetadata").mockImplementation(
        async () => {
          if (stage === "inspect") throw new Error("Native session is missing");
          return { ...ref, title: null, updatedAt: null };
        },
      );
      const loadTodos = spyOn(todos, "loadClaudeTodos").mockReturnValue(Effect.succeed([]));
      const attach = spyOn(sessionFactory, "createClaudeAgentSdkSession").mockRejectedValue(
        new Error("Native attachment refused"),
      );
      const service = createService(null, undefined, store, {
        resolveCheckoutPath: () => Effect.succeed("/repo"),
        resolveMcpBridgeConnection: () =>
          Effect.succeed({
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "test-token",
          }),
      });
      try {
        await expect(
          Effect.runPromise(
            service.updateSessionModel(
              { ...ref, model: { providerId: "claude", modelId: "claude-opus-4-6" } },
              "runtime-claude",
            ),
          ),
        ).rejects.toThrow(
          stage === "inspect" ? "Native session is missing" : "Native attachment refused",
        );
        expect(store.get("session-1")).toBeUndefined();
        expect(attach).toHaveBeenCalledTimes(stage === "inspect" ? 0 : 1);
      } finally {
        await Effect.runPromise(service.dispose());
        attach.mockRestore();
        loadTodos.mockRestore();
        inspect.mockRestore();
      }
    },
  );

  test("prepares live Claude question replies before completing them", async () => {
    const resolvedAnswers: string[][][] = [];
    const session = createSession({
      pendingQuestions: new Map([
        [
          "question-1",
          {
            event: {
              type: "question_required",
              externalSessionId: "session-1",
              timestamp: "2026-06-25T20:00:00.000Z",
              requestId: "question-1",
              questions: [
                {
                  header: "X email",
                  question: "How should X sign-in handle missing email?",
                  options: [
                    {
                      label: "Require email",
                      description: "Reject sign-in when X does not return email.",
                    },
                    {
                      label: "Allow without email",
                      description: "Allow X accounts without email.",
                    },
                  ],
                  multiple: false,
                  custom: true,
                },
              ],
            },
            resolve: (answers) => resolvedAnswers.push(answers),
          },
        ],
      ]),
    });
    const service = createService(session);

    const resolution = await Effect.runPromise(
      service.prepareQuestionReply({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        externalSessionId: "session-1",
        runtimePolicy: { kind: "claude" },
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        requestId: "question-1",
        answers: [["Require email"]],
      }),
    );

    expect(session.pendingQuestions.size).toBe(1);
    expect(resolvedAnswers).toEqual([]);
    expect(resolution.event).toMatchObject({
      externalSessionId: "session-1",
      type: "question_resolved",
      requestId: "question-1",
    });

    resolution.complete();

    expect(session.pendingQuestions.size).toBe(0);
    expect(resolvedAnswers).toEqual([[["Require email"]]]);
  });

  test("prepares live Claude approval replies before completing them", async () => {
    const resolvedResults: unknown[] = [];
    const session = createSession({
      pendingApprovals: new Map([
        [
          "approval-1",
          {
            event: {
              type: "approval_required",
              externalSessionId: "session-1",
              timestamp: "2026-06-25T20:00:00.000Z",
              requestId: "approval-1",
              requestType: "command_execution",
              title: "Approve Bash",
              tool: { name: "Bash", input: { command: "cat /etc/passwd" } },
              mutation: "read_only",
            },
            resolve: (result) => resolvedResults.push(result),
          },
        ],
      ]),
    });
    const service = createService(session);
    const resolution = await Effect.runPromise(
      service.prepareApprovalReply({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        externalSessionId: "session-1",
        runtimePolicy: { kind: "claude" },
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        requestId: "approval-1",
        outcome: "approve_once",
      }),
    );

    expect(session.pendingApprovals.size).toBe(1);
    expect(resolvedResults).toEqual([]);
    expect(resolution.event).toMatchObject({
      externalSessionId: "session-1",
      type: "approval_resolved",
      requestId: "approval-1",
      timestamp: "2026-06-25T20:00:00.000Z",
    });

    resolution.complete();

    expect(session.pendingApprovals.size).toBe(0);
    expect(resolvedResults).toEqual([{ behavior: "allow" }]);
  });

  test("prepares subagent approval replies for the child live-session route", async () => {
    const childExternalSessionId = "session-1::claude-subagent::agent-child-1";
    const resolvedResults: unknown[] = [];
    const session = createSession({
      pendingApprovals: new Map([
        [
          "approval-child-1",
          {
            event: {
              type: "approval_required",
              externalSessionId: "session-1",
              timestamp: "2026-06-25T20:00:00.000Z",
              requestId: "approval-child-1",
              requestType: "command_execution",
              title: "Approve Bash",
              tool: { name: "Bash", input: { command: "git status" } },
              mutation: "read_only",
              parentExternalSessionId: "session-1",
              childExternalSessionId,
              subagentCorrelationKey: "agent-child-1",
            },
            resolve: (result) => resolvedResults.push(result),
          },
        ],
      ]),
    });
    const service = createService(session);
    const resolution = await Effect.runPromise(
      service.prepareApprovalReply({
        ...claudeRepoScope,
        workingDirectory: "/repo/worktree/",
        externalSessionId: childExternalSessionId,
        runtimePolicy: { kind: "claude" },
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        requestId: "approval-child-1",
        outcome: "approve_once",
      }),
    );

    expect(session.pendingApprovals.size).toBe(1);
    expect(resolvedResults).toEqual([]);
    expect(resolution.event).toMatchObject({
      type: "approval_resolved",
      externalSessionId: childExternalSessionId,
      parentExternalSessionId: "session-1",
      childExternalSessionId,
      subagentCorrelationKey: "agent-child-1",
    });

    resolution.complete();

    expect(session.pendingApprovals.size).toBe(0);
    expect(resolvedResults).toEqual([{ behavior: "allow" }]);
  });

  test("rejects session-scoped approval outcomes without consuming the pending request", async () => {
    const session = createSession({
      pendingApprovals: new Map([
        [
          "approval-1",
          {
            event: {
              type: "approval_required",
              externalSessionId: "session-1",
              timestamp: "2026-06-25T20:00:00.000Z",
              requestId: "approval-1",
              requestType: "command_execution",
              title: "Approve Bash",
              tool: { name: "Bash", input: { command: "git status" } },
            },
            resolve: () => {},
          },
        ],
      ]),
    });
    const service = createService(session);

    await expect(
      Effect.runPromise(
        service.prepareApprovalReply({
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          externalSessionId: "session-1",
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          requestId: "approval-1",
          outcome: "approve_session",
        }),
      ),
    ).rejects.toThrow("Claude approval replies support only approve_once or reject");

    expect(session.pendingApprovals.has("approval-1")).toBe(true);
  });

  test("rejects malformed question answers without consuming the pending request", async () => {
    const session = createSession({
      pendingQuestions: new Map([
        [
          "question-1",
          {
            event: {
              type: "question_required",
              externalSessionId: "session-1",
              timestamp: "2026-06-25T20:00:00.000Z",
              requestId: "question-1",
              questions: [
                {
                  header: "Decision",
                  question: "Proceed?",
                  options: [
                    { label: "Yes", description: "Continue." },
                    { label: "No", description: "Stop." },
                  ],
                  multiple: false,
                  custom: true,
                },
              ],
            },
            resolve: () => {
              throw new Error("Malformed answers must not resolve the SDK request.");
            },
          },
        ],
      ]),
    });
    const service = createService(session);
    const input = {
      ...claudeRepoScope,
      workingDirectory: "/repo/worktree/",
      externalSessionId: "session-1",
      runtimePolicy: { kind: "claude" as const },
      sessionScope: {
        kind: "workflow" as const,
        workspaceId: "repo",
        taskId: "task-1",
        role: "build" as const,
      },
      requestId: "question-1",
    };
    const invalidAnswers = [
      { answers: [], message: "exactly 1 answer group" },
      { answers: [[]], message: "at least one answer" },
      { answers: [["   "]], message: "non-blank answers" },
      { answers: [["Yes", "No"]], message: "only one answer" },
    ];

    for (const invalid of invalidAnswers) {
      await expect(
        Effect.runPromise(
          service.prepareQuestionReply({
            ...input,
            answers: invalid.answers,
          }),
        ),
      ).rejects.toThrow(invalid.message);
      expect(session.pendingQuestions.has("question-1")).toBe(true);
    }
  });
});

describe("continueInterruptedTurn eligibility", () => {
  const unexpectedTranscriptReader = { read: () => Effect.die("Unexpected transcript read") };
  const continuationInput = {
    ...claudeRepoScope,
    workingDirectory: "/repo/worktree/",
    externalSessionId: "session-1",
    runtimePolicy: { kind: "claude" as const },
    sessionScope: {
      kind: "workflow" as const,
      workspaceId: "repo",
      taskId: "task-1",
      role: "build" as const,
    },
  };

  const resumeFailureReason = async (operation: Effect.Effect<unknown, unknown, never>) => {
    const failure = await Effect.runPromise(Effect.flip(operation));
    if (!(failure instanceof HostOperationError)) {
      throw new Error(`Expected a host operation failure, received: ${String(failure)}`);
    }
    if (!(failure.cause instanceof InterruptedTurnResumeError)) {
      throw new Error(`Expected a typed resume failure, received: ${String(failure.cause)}`);
    }
    return failure.cause.reason;
  };

  test("reports a missing persisted session as session_not_found", async () => {
    const service = createService(null);

    await expect(
      resumeFailureReason(
        service.continueInterruptedTurn(
          { ...continuationInput, workingDirectory: "/missing-worktree" },
          "runtime-claude",
        ),
      ),
    ).resolves.toBe("session_not_found");
  });

  test("reports a persisted working-directory mismatch as identity_mismatch", () => {
    expect(
      classifyPersistedClaudeContinuationFailure(
        new AgentRuntimeQueryError(
          "scope_mismatch",
          "The Claude session belongs to another working directory. Select the matching session.",
        ),
        "session-1",
      ),
    ).toEqual({
      reason: "identity_mismatch",
      message:
        "Cannot continue Claude session 'session-1': The Claude session belongs to another working directory. Select the matching session.",
    });
  });

  test("keeps an unclassified persisted-history failure as probe_failed", () => {
    expect(
      classifyPersistedClaudeContinuationFailure(
        new Error("transcript store unavailable"),
        "session-1",
      ),
    ).toEqual({
      reason: "probe_failed",
      message:
        "Cannot read the persisted Claude transcript for session 'session-1': transcript store unavailable",
    });
  });

  test("reports a registered-session identity mismatch as identity_mismatch", async () => {
    const service = createService(
      createSession({
        input: {
          ...claudeRepoScope,
          workingDirectory: "/repo/other-worktree/",
          externalSessionId: "session-1",
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          systemPrompt: "Build",
        },
      }),
    );

    await expect(
      resumeFailureReason(service.continueInterruptedTurn(continuationInput, "runtime-claude")),
    ).resolves.toBe("identity_mismatch");
  });

  test("refuses a live continuation that waits for pending input", async () => {
    const session = createSession({
      pendingApprovals: new Map([
        [
          "approval-1",
          {
            event: {
              type: "approval_required",
              externalSessionId: "session-1",
              timestamp: "2026-06-25T20:00:00.000Z",
              requestId: "approval-1",
              requestType: "command_execution",
              title: "Approve Bash",
              tool: { name: "Bash", input: { command: "cat /etc/passwd" } },
              mutation: "read_only",
            },
            resolve: () => {},
          },
        ],
      ]),
    });
    const service = createService(session);

    await expect(
      resumeFailureReason(service.continueInterruptedTurn(continuationInput, "runtime-claude")),
    ).resolves.toBe("waiting_input");
  });

  test("keeps a session with an ordinary background tool when Resume is requested", async () => {
    const store = createClaudeAgentSdkSessionStore();
    const session = createSession({
      acceptedUserMessages: [
        {
          messageId: "user-1",
          parts: [],
          text: "Continue.",
          timestamp: "2026-06-25T20:00:01.000Z",
        },
      ],
      activity: "idle",
      sdkState: "idle",
      backgroundToolActiveTaskIds: new Set(["bash-task"]),
    });
    const service = createService(session, undefined, store);

    await expect(
      resumeFailureReason(service.continueInterruptedTurn(continuationInput, "runtime-claude")),
    ).resolves.toBe("live_turn");
    expect(store.get("session-1")).toBe(session);
    expect(session.query.close).not.toHaveBeenCalled();
  });

  test("refuses a fresh live session without a user turn as ineligible_turn_state", async () => {
    const service = createService(
      createSession({
        input: {
          ...claudeRepoScope,
          workingDirectory: "/repo/worktree/",
          runtimePolicy: { kind: "claude" },
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          systemPrompt: "Build",
        },
      }),
    );

    await expect(
      resumeFailureReason(service.continueInterruptedTurn(continuationInput, "runtime-claude")),
    ).resolves.toBe("ineligible_turn_state");
  });

  test("accepts a new message after Resume fails", async () => {
    const store = createClaudeAgentSdkSessionStore({
      now: () => "2026-06-25T20:00:00.000Z",
    });
    const attached = createSession({
      acceptedUserMessages: [
        {
          messageId: "user-1",
          parts: [],
          text: "Continue.",
          timestamp: "2026-06-25T20:00:01.000Z",
        },
      ],
    });
    const close = mock((target: ClaudeSession) => store.close(target));
    const replacement = createSession();
    const resolvePolicy = mock(() =>
      Effect.succeed({ permissionMode: "bypassPermissions" as const }),
    );
    const loadTodos = spyOn(todos, "loadClaudeTodos").mockReturnValue(Effect.succeed([]));
    const start = spyOn(sessionFactory, "createClaudeAgentSdkSession").mockImplementation(
      async ({ sessionStore, sessionInput }) => {
        expect(sessionInput.claudePolicy).toBeNull();
        sessionStore.set(replacement);
        sessionStore.close(replacement);
        throw new HostOperationError({
          operation: "claudeRuntime.createSession",
          message: "Claude did not admit the continuation.",
          cause: new InterruptedTurnResumeError({
            reason: "continuation_failed",
            message: "Claude did not admit the continuation.",
          }),
        });
      },
    );
    const service = createService(
      attached,
      undefined,
      { ...store, close },
      {
        launchPolicy: { resolve: resolvePolicy },
        randomId: () => "00000000-0000-4000-8000-000000000001",
        resolveCheckoutPath: () => Effect.succeed("/repo"),
        resolveMcpBridgeConnection: () =>
          Effect.succeed({
            workspaceId: "workspace-1",
            hostUrl: "http://127.0.0.1:1",
            hostToken: "test-token",
          }),
      },
    );
    try {
      expect(
        await resumeFailureReason(service.continueInterruptedTurn(continuationInput, "runtime-1")),
      ).toBe("continuation_failed");
      expect(resolvePolicy).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalledWith(attached);
      expect(store.get("session-1")).toBe(attached);
      expect(
        await Effect.runPromise(
          service.sendUserMessage(
            {
              ...continuationInput,
              parts: [{ kind: "text", text: "Continue with this message." }],
              delivery: "new_turn",
            },
            "runtime-1",
          ),
        ),
      ).toMatchObject({ state: "read", message: "Continue with this message." });
    } finally {
      await Effect.runPromise(service.dispose());
      store.close(attached);
      start.mockRestore();
      loadTodos.mockRestore();
    }
  });

  test("drops an attached stopped session when the replacement continuation cannot start", async () => {
    const sessionStore = createClaudeAgentSdkSessionStore({
      now: () => "2026-06-25T20:00:00.000Z",
    });
    const attached = createSession({
      activity: "stopped",
      acceptedUserMessages: [
        {
          messageId: "user-1",
          parts: [],
          text: "Continue.",
          timestamp: "2026-06-25T20:00:01.000Z",
        },
      ],
    });
    const service = createService(attached, undefined, sessionStore);

    await expect(
      resumeFailureReason(service.continueInterruptedTurn(continuationInput, "runtime-claude")),
    ).resolves.toBe("session_not_found");

    expect(attached.query.close).toHaveBeenCalledTimes(1);
    expect(sessionStore.get("session-1")).toBeUndefined();
  });

  test.each(["persisted", "reattached"] as const)(
    "uses the configured transcript reader for a %s continuation",
    async (source) => {
      const root = await mkdtemp(join(tmpdir(), "claude-continuation-reader-"));
      let service: ReturnType<typeof createService> | undefined;
      try {
        const cwd = await realpath(root);
        const config = join(cwd, "config");
        const project = join(config, "projects", "continuation-fixture");
        await mkdir(project, { recursive: true });
        const sessionId = randomUUID();
        const request = {
          ...continuationInput,
          ...repoScope,
          workingDirectory: cwd,
          externalSessionId: sessionId,
        };
        const base = { sessionId, cwd, timestamp: "2026-06-25T20:00:01.000Z" };
        await writeFile(
          join(project, `${sessionId}.jsonl`),
          [
            {
              ...base,
              type: "user",
              uuid: "user",
              parentUuid: null,
              message: { role: "user", content: "Inspect the repository" },
            },
            {
              ...base,
              type: "assistant",
              uuid: "reply",
              parentUuid: "user",
              message: {
                id: "reply",
                role: "assistant",
                content: [{ type: "text", text: "Inspection complete" }],
                stop_reason: "end_turn",
              },
            },
          ]
            .map((entry) => JSON.stringify(entry))
            .join("\n") + "\n",
        );
        const session =
          source === "reattached"
            ? createSession({
                externalSessionId: sessionId,
                input: request,
                summary: {
                  externalSessionId: sessionId,
                  runtimeKind: "claude",
                  workingDirectory: cwd,
                  sessionAssociation: request.sessionScope,
                  startedAt: base.timestamp,
                  status: "idle",
                },
                acceptedUserMessages: [],
              })
            : null;
        service = createService(session, undefined, undefined, {
          processEnv: { CLAUDE_CONFIG_DIR: config },
        });
        const history = await Effect.runPromise(service.loadSessionHistory(request));
        expect(history.map((message) => [message.role, message.text])).toEqual([
          ["user", "Inspect the repository"],
          ["assistant", "Inspection complete"],
        ]);
        expect(
          await resumeFailureReason(service.continueInterruptedTurn(request, "runtime-claude")),
        ).toBe("completed_turn");
      } finally {
        if (service) await Effect.runPromise(service.dispose());
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  test("accepts a live session whose latest in-process turn is unfinished", async () => {
    const session = createSession({
      acceptedUserMessages: [
        {
          messageId: "user-1",
          parts: [],
          text: "Continue.",
          timestamp: "2026-06-25T20:00:01.000Z",
        },
      ],
    });

    await expect(
      Effect.runPromise(
        checkLiveClaudeContinuationEligibility(
          session,
          continuationInput,
          () => "2026-06-25T20:00:02.000Z",
          unexpectedTranscriptReader,
        ),
      ),
    ).resolves.toBeUndefined();
  });

  test("refuses a live session whose latest in-process turn completed", async () => {
    const session = createSession({
      acceptedUserMessages: [
        {
          messageId: "user-1",
          parts: [],
          text: "Continue.",
          timestamp: "2026-06-25T20:00:01.000Z",
        },
      ],
      lastAssistantTextFinal: true,
      lastAssistantTextTurnIndex: 1,
    });

    await expect(
      resumeFailureReason(
        checkLiveClaudeContinuationEligibility(
          session,
          continuationInput,
          () => "2026-06-25T20:00:02.000Z",
          unexpectedTranscriptReader,
        ),
      ),
    ).resolves.toBe("completed_turn");
  });
});
