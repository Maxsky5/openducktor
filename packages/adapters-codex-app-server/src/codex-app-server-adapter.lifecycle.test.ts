import { describe, expect, mock, test } from "bun:test";
import {
  codexAppServerRequestParamsSchemas,
  resolveCodexEffectivePolicy,
} from "@openducktor/contracts";
import { AgentRuntimeQueryError, type AgentRole } from "@openducktor/core";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import {
  codexSessionRef,
  codexSessionRuntimeRef,
  codexStartSessionInput,
  codexTurnFixture,
  codexUserMessageInput,
  createAdapterWithTransport,
  createHarness,
  createRuntimeStreamSubscription,
  defaultCodexRuntimeConfig,
  flushCodexAdapterWork,
  RecordingTransport,
  expectedThreadConfig,
  testManagedMcpServer,
  TEST_RUNNER_ID,
} from "./codex-app-server-adapter.test-harness";
import { codexSandboxPolicy } from "./codex-session-policy";
import { toCodexTurnInputList } from "./codex-user-inputs";
import type { CodexJsonRpcRequest } from "./types";

const expectedThreadPolicy = {
  approvalPolicy: "on-request",
  approvalsReviewer: "auto_review",
  sandbox: "workspace-write",
};
const workflowThreadConfig = (role: AgentRole) =>
  expectedThreadConfig("repo", specPlanBuildWorkflow.role(role).tools);
const expectedTurnPolicy = (workingDirectory: string) => ({
  approvalPolicy: "on-request",
  approvalsReviewer: "auto_review",
  sandboxPolicy: {
    type: "workspaceWrite",
    writableRoots: [workingDirectory],
    networkAccess: false,
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: true,
  },
});
const codexPolicy = (
  config: ReturnType<typeof defaultCodexRuntimeConfig>,
  role: "build" | "spec",
) => {
  const canWrite = specPlanBuildWorkflow.role(role).workspaceAccess === "write";
  const resolution = resolveCodexEffectivePolicy(config, role, canWrite);
  if (!resolution.ok) throw new Error(resolution.problem);
  return { kind: "codex" as const, policy: resolution.policy };
};

class FailingSkillsTransport extends RecordingTransport {
  async request(request: CodexJsonRpcRequest) {
    if (request.method === "skills/list") {
      throw new Error("skill index unavailable");
    }
    return super.request(request);
  }
}

class UnreachableRuntimeTransport extends RecordingTransport {
  async request(request: CodexJsonRpcRequest) {
    if (request.method === "model/list") {
      throw new AgentRuntimeQueryError(
        "runtime_unavailable",
        "The Codex runtime is not reachable. Start the runtime and retry.",
      );
    }
    return super.request(request);
  }
}

describe("CodexAppServerAdapter lifecycle", () => {
  for (const sessionScope of [
    { kind: "repository", workspaceId: "repo" },
    { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
  ] as const) {
    for (const action of ["start", "fork"] as const) {
      test(`keeps an idle ${sessionScope.kind} session idle after ${action}`, async () => {
        const { adapter } = createHarness();
        const input = codexStartSessionInput({ sessionScope });
        const summary =
          action === "start"
            ? await adapter.startSession(input)
            : await adapter.forkSession({ ...input, parentExternalSessionId: "parent-thread" });

        expect(summary.status).toBe("idle");
        expect(adapter.listLiveSessionSnapshots("runtime-live")).toMatchObject([
          { ref: { externalSessionId: summary.externalSessionId }, activity: "idle" },
        ]);
      });
    }
  }

  test("does not create a workflow thread after cancellation during preparation", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const cancellation = new Error("Launch canceled");
    let canceled = false;
    const { adapter, transports } = createHarness({
      resolveManagedMcpServer: async (workspaceId) => {
        entered.resolve();
        await release.promise;
        return testManagedMcpServer(workspaceId);
      },
    });
    const starting = adapter
      .startSession(
        codexStartSessionInput({
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          workStartGuard: {
            assertCurrent: () => {
              if (canceled) throw cancellation;
            },
          },
        }),
      )
      .then(
        () => undefined,
        (cause: unknown) => cause,
      );
    await entered.promise;
    canceled = true;
    release.resolve();
    const failure = await starting;
    expect(
      transports.get("runtime-live")?.calls.filter((call) => call.method === "thread/start"),
    ).toEqual([]);
    expect(failure).toBe(cancellation);
  });

  test("prepares one host-owned event subscription per runtime", async () => {
    const subscribeEvents = mock(async () => () => undefined);
    const { adapter } = createHarness({ subscribeEvents });

    await Promise.all([
      adapter.prepareRuntime("runtime-live"),
      adapter.prepareRuntime("runtime-live"),
      adapter.prepareRuntime("runtime-live"),
    ]);

    expect(subscribeEvents).toHaveBeenCalledTimes(1);
    expect(subscribeEvents).toHaveBeenCalledWith("runtime-live", expect.any(Function));
  });

  test("starts a session through the live runtime id", async () => {
    const { adapter, transports } = createHarness();

    const summary = await adapter.startSession(codexStartSessionInput());

    expect(summary.externalSessionId).toBe("thread/start-runtime-live");
    expect(summary.runtimeKind).toBe("codex");
    expect(summary.workingDirectory).toBe("/repo");
    expect(summary.title).toBe("BUILD task-1");
    expect(transports.get("runtime-live")?.calls.map((call) => call.method)).toEqual([
      "model/list",
      "thread/start",
      "thread/name/set",
    ]);
    expect(transports.get("runtime-live")?.calls[1]).toEqual({
      method: "thread/start",
      params: {
        ...expectedThreadPolicy,
        config: { ...workflowThreadConfig("build"), model_reasoning_effort: "medium" },
        cwd: "/repo",
        developerInstructions: "Use the repo rules.",
        historyMode: "paginated",
        model: "gpt-5",
      },
    });
    expect(transports.get("runtime-live")?.calls[2]).toEqual({
      method: "thread/name/set",
      params: {
        threadId: "thread/start-runtime-live",
        name: "BUILD task-1",
      },
    });
  });

  test("keeps the model surface when the skills surface fails", async () => {
    const transport = new FailingSkillsTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    const catalog = await adapter.loadRuntimeCatalog({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
    });

    expect(catalog.models).toMatchObject({ status: "available" });
    expect(catalog.skills?.status).toBe("failed");
    expect(
      catalog.skills?.status === "failed" ? String(catalog.skills.cause) : undefined,
    ).toContain("skill index unavailable");
  });

  test("fails the combined catalog when the runtime transport is unreachable", async () => {
    const transport = new UnreachableRuntimeTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    await expect(
      adapter.loadRuntimeCatalog({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
      }),
    ).rejects.toMatchObject({ code: "runtime_unavailable" });
  });

  test("resumes and forks sessions through the live runtime id", async () => {
    const { adapter, transports } = createHarness();

    await adapter.resumeSession(
      codexSessionRuntimeRef("thread-9", {
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "planner" },
        systemPrompt: "Carry forward the plan.",
      }),
    );

    const forkSummary = await adapter.forkSession({
      ...codexStartSessionInput({
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "qa" },
        systemPrompt: "Review the fork.",
      }),
      parentExternalSessionId: "thread-7",
    });
    expect(forkSummary.title).toBe("QA task-1");
    expect(transports.get("runtime-live")?.calls.map((call) => call.method)).toEqual([
      "model/list",
      "thread/resume",
      "thread/fork",
      "thread/name/set",
    ]);
    expect(transports.get("runtime-live")?.calls[1]?.params).toEqual({
      ...expectedThreadPolicy,
      config: workflowThreadConfig("planner"),
      threadId: "thread-9",
      cwd: "/repo",
      developerInstructions: "Carry forward the plan.",
      excludeTurns: true,
      initialTurnsPage: { limit: 1, itemsView: "full", sortDirection: "desc" },
      model: "gpt-5",
    });
    expect(transports.get("runtime-live")?.calls[2]?.params).toEqual({
      ...expectedThreadPolicy,
      config: workflowThreadConfig("qa"),
      threadId: "thread-7",
      cwd: "/repo",
      developerInstructions: "Review the fork.",
      excludeTurns: true,
      model: "gpt-5",
    });
    expect(transports.get("runtime-live")?.calls[3]).toMatchObject({
      method: "thread/name/set",
      params: {
        threadId: "thread/fork-runtime-live",
        name: "QA task-1",
      },
    });
  });

  test("preserves the title and sandbox of a resumed build session on its first send", async () => {
    const { adapter, transports } = createHarness();
    await expect(
      adapter.resumeSession(codexSessionRuntimeRef("thread-custom-title")),
    ).resolves.toMatchObject({
      title: "Live Codex session",
    });
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread-custom-title",
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );

    const calls = transports.get("runtime-live")?.calls;
    expect(calls?.find(({ method }) => method === "thread/resume")?.params).toMatchObject(
      expectedThreadPolicy,
    );
    expect(calls?.find(({ method }) => method === "turn/start")?.params).toMatchObject(
      expectedTurnPolicy("/repo"),
    );
    expect(adapter.listLiveSessionSnapshots("runtime-live")).toContainEqual(
      expect.objectContaining({
        title: "Live Codex session",
        ref: expect.objectContaining({ externalSessionId: "thread-custom-title" }),
      }),
    );
  });

  test("sends user parts through turn/start on the live runtime id", async () => {
    const { adapter, transports } = createHarness();

    await adapter.startSession(
      codexStartSessionInput({
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
      }),
    );

    await adapter.sendUserMessage(
      codexUserMessageInput({
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
        systemPrompt: "Current task description and workflow rules.",
        parts: [{ kind: "text", text: "Hello Codex" }],
      }),
    );

    expect(transports.get("runtime-live")?.calls.map((call) => call.method)).toEqual([
      "model/list",
      "thread/start",
      "thread/name/set",
      "turn/start",
    ]);
    expect(transports.get("runtime-live")?.calls[3]).toMatchObject({
      method: "turn/start",
      params: {
        ...expectedTurnPolicy("/repo"),
        threadId: "thread/start-runtime-live",
        input: toCodexTurnInputList([{ kind: "text", text: "Hello Codex" }], []),
        model: "gpt-5",
        serviceTier: null,
        effort: "medium",
      },
    });
    const currentTurn = codexAppServerRequestParamsSchemas["turn/start"].parse(
      transports.get("runtime-live")?.calls[3]?.params,
    );
    expect(
      Object.values(currentTurn.additionalContext ?? {})
        .map((entry) => entry.value)
        .join("\n"),
    ).toContain("Current task description and workflow rules.");
  });

  test("applies Codex role overrides to thread/start and turn/start", async () => {
    const { adapter, transports } = createHarness();
    const config = defaultCodexRuntimeConfig();
    config.roleOverrides.build = {
      approvalPolicy: "untrusted",
      approvalsReviewer: "auto_review",
      commandNetworkAccess: true,
    };
    const runtimePolicy = codexPolicy(config, "build");

    await adapter.startSession(codexStartSessionInput({ runtimePolicy }));
    await adapter.sendUserMessage(
      codexUserMessageInput({ runtimePolicy, parts: [{ kind: "text", text: "Build it" }] }),
    );

    expect(transports.get("runtime-live")?.calls[1]?.params).toEqual({
      approvalPolicy: "untrusted",
      approvalsReviewer: "auto_review",
      sandbox: "workspace-write",
      config: { ...workflowThreadConfig("build"), model_reasoning_effort: "medium" },
      cwd: "/repo",
      developerInstructions: "Use the repo rules.",
      historyMode: "paginated",
      model: "gpt-5",
    });
    expect(transports.get("runtime-live")?.calls[3]?.params).toMatchObject({
      approvalPolicy: "untrusted",
      approvalsReviewer: "auto_review",
      sandboxPolicy: codexSandboxPolicy(runtimePolicy.policy, "/repo"),
      threadId: "thread/start-runtime-live",
      input: toCodexTurnInputList([{ kind: "text", text: "Build it" }], []),
      model: "gpt-5",
      serviceTier: null,
      effort: "medium",
    });
  });

  test("sends the configured reviewer even when approval policy never makes it display-only", async () => {
    const config = {
      ...defaultCodexRuntimeConfig(),
      defaults: {
        ...defaultCodexRuntimeConfig().defaults,
        approvalPolicy: "never" as const,
        approvalsReviewer: "auto_review" as const,
      },
    };
    const { adapter, transports } = createHarness();

    await adapter.startSession(
      codexStartSessionInput({
        runtimePolicy: codexPolicy(config, "build"),
        systemPrompt: "Spec it.",
      }),
    );

    expect(transports.get("runtime-live")?.calls[1]?.params).toMatchObject({
      approvalPolicy: "never",
      approvalsReviewer: "auto_review",
    });
  });

  test("maps explicit spec read-only policy to no writable roots for turns", async () => {
    const { adapter, transports } = createHarness();
    const config = defaultCodexRuntimeConfig();
    config.defaults.commandNetworkAccess = true;
    config.roleOverrides.spec = { sandboxMode: "read-only" };
    const runtimePolicy = codexPolicy(config, "spec");

    await adapter.startSession(
      codexStartSessionInput({
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
        runtimePolicy,
        systemPrompt: "Spec it.",
      }),
    );
    await adapter.sendUserMessage(
      codexUserMessageInput({
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
        runtimePolicy,
        parts: [{ kind: "text", text: "Continue spec" }],
      }),
    );

    expect(transports.get("runtime-live")?.calls[1]?.params).toMatchObject({
      sandbox: "read-only",
    });
    expect(transports.get("runtime-live")?.calls[3]?.params).toMatchObject({
      sandboxPolicy: { type: "readOnly", networkAccess: true },
    });
  });

  test("uses the restored Codex model when a saved session has no model selection", async () => {
    const { adapter, transports } = createHarness();
    const admissions: string[] = [];

    await adapter.resumeSession({
      ...codexSessionRuntimeRef("thread-without-model"),
      model: undefined,
      onWorkIssued: () => admissions.push("issued"),
      onWorkAccepted: () => admissions.push("accepted"),
    });
    expect(admissions).toEqual(["issued", "accepted"]);
    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: "thread-without-model",
          parts: [{ kind: "text", text: "Continue" }],
        }),
      ),
    ).resolves.toBeDefined();
    expect(transports.get("runtime-live")?.calls).toContainEqual(
      expect.objectContaining({
        method: "turn/start",
        params: expect.objectContaining({
          threadId: "thread-without-model",
          model: "gpt-5",
          effort: "medium",
        }),
      }),
    );
  });

  test("updates the session model and speed used for subsequent turns", async () => {
    const { adapter, transports } = createHarness();

    await adapter.startSession(
      codexStartSessionInput({
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
      }),
    );

    await adapter.updateSessionModel({
      ...codexSessionRef(),
      model: { providerId: "openai", modelId: "gpt-5", variant: "high", speed: "priority" },
    });

    await adapter.sendUserMessage(
      codexUserMessageInput({
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
        parts: [{ kind: "text", text: "Use deeper reasoning" }],
      }),
    );

    expect(transports.get("runtime-live")?.calls[3]).toMatchObject({
      method: "turn/start",
      params: {
        ...expectedTurnPolicy("/repo"),
        threadId: "thread/start-runtime-live",
        input: toCodexTurnInputList([{ kind: "text", text: "Use deeper reasoning" }], []),
        model: "gpt-5",
        serviceTier: "priority",
        effort: "high",
      },
    });
  });

  test("hydrates a saved session through the live runtime id", async () => {
    const { adapter } = createHarness();

    await expect(
      adapter.loadSessionHistory({
        ...codexSessionRuntimeRef("thread-saved"),
      }),
    ).resolves.toEqual([
      expect.objectContaining({ messageId: "user-history-1", text: "Hello Codex" }),
      expect.objectContaining({ messageId: "reason-1" }),
      expect.objectContaining({ messageId: "cmd-read-1" }),
      expect.objectContaining({ messageId: "cmd-bash-1" }),
      expect.objectContaining({ messageId: "file-change-1" }),
      expect.objectContaining({ messageId: "file-change-failed-1" }),
      expect.objectContaining({ messageId: "dynamic-tool-1" }),
      expect.objectContaining({ messageId: "web-search-1" }),
      expect.objectContaining({ messageId: "tool-1" }),
      expect.objectContaining({ messageId: "tool-failed-1" }),
      expect.objectContaining({ messageId: "msg-1", text: "Hello from history" }),
      expect.objectContaining({ messageId: "msg-commentary-1", text: "Later commentary" }),
    ]);
    await expect(adapter.loadSessionDiff(codexSessionRef("thread-saved"))).rejects.toThrow(
      "has not streamed a turn/diff/updated notification",
    );
  });

  test("loads the latest turn diff from the supported runtime notification flow", async () => {
    const runtimeStream = createRuntimeStreamSubscription();
    const { adapter } = createHarness({
      subscribeEvents: runtimeStream.subscribeEvents,
    });
    const diff =
      'diff --git "a/src/my\\040file.ts" "b/src/my\\040file.ts"\n--- "a/src/my\\040file.ts"\n+++ "b/src/my\\040file.ts"\n@@ -1 +1 @@\n-old\n+new';

    await adapter.startSession(codexStartSessionInput());
    runtimeStream.emitNotification({
      method: "turn/diff/updated",
      params: {
        threadId: "thread/start-runtime-live",
        turnId: "turn-1",
        diff,
      },
    });
    await flushCodexAdapterWork();

    await expect(
      adapter.loadSessionDiff({ ...codexSessionRef(), runtimeHistoryAnchor: "turn-1" }),
    ).resolves.toEqual([
      {
        file: "src/my file.ts",
        type: "modified",
        additions: 1,
        deletions: 1,
        diff: `${diff}\n`,
      },
    ]);

    runtimeStream.emitNotification({
      method: "turn/started",
      params: {
        threadId: "thread/start-runtime-live",
        turn: codexTurnFixture({ id: "turn-2", items: [], status: "inProgress" }),
      },
    });
    await flushCodexAdapterWork();

    await expect(
      adapter.loadSessionDiff({ ...codexSessionRef(), runtimeHistoryAnchor: "turn-2" }),
    ).resolves.toEqual([]);
  });

  test("releases a Codex session by clearing only local adapter state", async () => {
    const { adapter, transports } = createHarness();

    await adapter.resumeSession(codexSessionRuntimeRef("thread-saved"));
    await flushCodexAdapterWork();
    const transport = transports.get("runtime-live");
    const callsBeforeRelease = transport?.calls.length ?? 0;

    await adapter.releaseSession(codexSessionRef("thread-saved"));

    expect(transport?.calls).toHaveLength(callsBeforeRelease);
  });

  test("rejects release for an existing Codex session in another working directory", async () => {
    const { adapter } = createHarness();

    await adapter.startSession(codexStartSessionInput());

    await expect(
      adapter.releaseSession({
        ...codexSessionRef("thread/start-runtime-live"),
        workingDirectory: "/repo/worktrees/thread-start-runtime-live",
      }),
    ).rejects.toThrow("registered session belongs");
  });

  test("rejects stop for an existing Codex session in another working directory", async () => {
    const { adapter } = createHarness();

    await adapter.startSession(codexStartSessionInput());

    await expect(
      adapter.stopSession({
        ...codexSessionRef("thread/start-runtime-live"),
        workingDirectory: "/repo/worktrees/thread-start-runtime-live",
      }),
    ).rejects.toThrow("registered session belongs");
  });

  test("ignores release for unknown Codex sessions", async () => {
    const { adapter } = createHarness();

    await expect(
      adapter.releaseSession(codexSessionRef("missing-thread")),
    ).resolves.toBeUndefined();
  });

  test("accepts runtime-default effort and rejects unsupported explicit variants", async () => {
    const missingVariant = createHarness();

    await expect(
      missingVariant.adapter.startSession(
        codexStartSessionInput({ model: { providerId: "openai", modelId: "gpt-5" } }),
      ),
    ).resolves.toMatchObject({ externalSessionId: "thread/start-runtime-live" });

    const unsupportedVariant = createHarness();

    await expect(
      unsupportedVariant.adapter.startSession(
        codexStartSessionInput({
          model: { providerId: "openai", modelId: "gpt-5", variant: "xhigh" },
        }),
      ),
    ).rejects.toThrow("does not support reasoning effort 'xhigh'");
  });

  test("starts a session in the requested build worktree through the repo runtime", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    await expect(
      adapter.startSession(codexStartSessionInput({ workingDirectory: "/repo/worktree-task-1" })),
    ).resolves.toEqual(expect.objectContaining({ externalSessionId: "thread/start-runtime-live" }));

    expect(transport.calls[1]).toEqual({
      method: "thread/start",
      params: {
        ...expectedThreadPolicy,
        config: { ...workflowThreadConfig("build"), model_reasoning_effort: "medium" },
        cwd: "/repo/worktree-task-1",
        developerInstructions: "Use the repo rules.",
        historyMode: "paginated",
        model: "gpt-5",
      },
    });
  });

  test("throws unsupported errors for unimplemented surfaces", () => {
    const { adapter } = createHarness();

    expect(() =>
      adapter.loadFileStatus({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
      }),
    ).toThrow("does not support loadFileStatus");
  });
});
