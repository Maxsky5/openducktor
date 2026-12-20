import { describe, expect, mock, test } from "bun:test";
import { ODT_MCP_TOOL_NAMES } from "@openducktor/contracts";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import {
  codexSessionRuntimeRef,
  codexThreadStartResultFixture,
  codexTurnFixture,
  codexUserMessageInput,
  createAdapterWithTransport,
  createHarness,
  createRuntimeStreamSubscription,
  defaultCodexEffectivePolicy,
  flushCodexAdapterWork,
  makeRuntimeSummary,
  RecordingTransport,
  expectedThreadConfig,
  testManagedMcpServer,
  testWorkflowRolePolicy,
  TEST_RUNNER_ID,
} from "./codex-app-server-adapter.test-harness";
import { CodexAppServerAdapter } from "./index";

class NameFailingTransport extends RecordingTransport {
  constructor(
    runtimeId: string,
    deferTurnStart: boolean,
    private readonly failingName?: string,
  ) {
    super(runtimeId, deferTurnStart);
  }

  async request(request: Parameters<RecordingTransport["request"]>[0]) {
    if (
      request.method === "thread/name/set" &&
      (this.failingName === undefined || request.params.name === this.failingName)
    ) {
      this.calls.push(request);
      throw new Error("name failed");
    }
    return super.request(request);
  }
}

test("refuses a native repository conversation from a second workspace", async () => {
  const { adapter } = createHarness();
  const runtimePolicy = { kind: "codex" as const, policy: defaultCodexEffectivePolicy() };
  const started = await adapter.startSession({
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    runtimeKind: "codex",
    workingDirectory: "/repo",
    sessionScope: { kind: "repository", workspaceId: "first" },
    runtimePolicy,
    systemPrompt: "First workspace",
    model: { providerId: "openai", modelId: "gpt-5" },
  });

  await expect(
    adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: started.externalSessionId,
      sessionScope: { kind: "repository", workspaceId: "second" },
      runtimePolicy,
      systemPrompt: "Second workspace",
    }),
  ).rejects.toThrow(
    "registered repository scope for workspace 'first' does not match the requested repository scope for workspace 'second'",
  );
});

class MatchingPreviewTransport extends RecordingTransport {
  nativeName: string | null = null;
  failNextNameWrite = true;

  async request(request: Parameters<RecordingTransport["request"]>[0]) {
    if (request.method === "thread/resume") {
      this.calls.push(request);
      const result = codexThreadStartResultFixture(
        request.params.threadId,
        "thread/resume",
        this.firstTurnStatus,
        this.historyMode,
      );
      return {
        ...result,
        thread: { ...result.thread, preview: "Saved title", name: this.nativeName },
      };
    }
    if (request.method === "thread/name/set") {
      if (this.failNextNameWrite) {
        this.failNextNameWrite = false;
        this.calls.push(request);
        throw new Error("name failed before write");
      }
      this.nativeName = request.params.name;
    }
    return super.request(request);
  }
}

class NameWriteThenFailTransport extends RecordingTransport {
  nativeName: string | null = null;
  failNextNameWrite = true;

  async request(request: Parameters<RecordingTransport["request"]>[0]) {
    if (request.method === "thread/resume") {
      this.calls.push(request);
      const result = codexThreadStartResultFixture(
        request.params.threadId,
        "thread/resume",
        this.firstTurnStatus,
        this.historyMode,
      );
      return { ...result, thread: { ...result.thread, name: this.nativeName } };
    }
    const result = await super.request(request);
    if (request.method === "thread/name/set") {
      this.nativeName = request.params.name;
      if (this.failNextNameWrite) {
        this.failNextNameWrite = false;
        throw new Error("rollout was empty after name write");
      }
    }
    return result;
  }
}

class ResumeFailingTransport extends RecordingTransport {
  async request(request: Parameters<RecordingTransport["request"]>[0]) {
    if (request.method === "thread/resume") {
      this.calls.push(request);
      throw new Error("resume failed");
    }
    return super.request(request);
  }
}

const expectedThreadPolicy = {
  approvalPolicy: "on-request",
  approvalsReviewer: "auto_review",
  sandbox: "workspace-write",
};

const repositoryThreadConfig = expectedThreadConfig("repo", ODT_MCP_TOOL_NAMES);

describe("CodexAppServerAdapter repository sessions", () => {
  test("rejects repository todo reads from retained workflow sessions", async () => {
    const { adapter, transports } = createHarness();
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
    });
    const callCount = transports.get("runtime-live")?.calls.length;

    await expect(
      adapter.loadSessionTodos({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: started.externalSessionId,
        sessionScope: { kind: "repository", workspaceId: "repo" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      }),
    ).rejects.toThrow("does not belong to the requested scope");
    expect(transports.get("runtime-live")?.calls).toHaveLength(callCount ?? 0);
  });

  test("applies repository policy across start, send, fork, resume, and history", async () => {
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Fairnest" } as const;
    const runtimePolicy = { kind: "codex" as const, policy: defaultCodexEffectivePolicy() };
    const model = { providerId: "openai", modelId: "gpt-5", variant: "medium" } as const;
    const { adapter, transports } = createHarness();

    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope,
      runtimePolicy,
      systemPrompt: "Use the repo rules.",
      model,
    });
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: started.externalSessionId,
        sessionScope,
        runtimePolicy,
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );
    await adapter.loadSessionHistory(
      codexSessionRuntimeRef(started.externalSessionId, { sessionScope, runtimePolicy }),
    );
    const forked = await adapter.forkSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      parentExternalSessionId: started.externalSessionId,
      sessionScope,
      runtimePolicy,
      systemPrompt: "Use the repo rules.",
      model,
    });
    const resumed = await adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "thread-resume",
      sessionScope,
      runtimePolicy,
      systemPrompt: "Use the repo rules.",
      model,
    });

    expect(started).toMatchObject({
      sessionAssociation: sessionScope,
      workingDirectory: "/repo",
    });
    expect(started.title).toBeUndefined();
    expect(forked).toMatchObject({
      title: "Fairnest",
      sessionAssociation: sessionScope,
    });
    expect(resumed).toMatchObject({
      title: "Fairnest",
      sessionAssociation: sessionScope,
    });
    const calls = transports.get("runtime-live")?.calls ?? [];
    const turn = calls.find((call) => call.method === "turn/start");
    const context = Object.values(turn?.params.additionalContext ?? {})
      .map((entry) => entry.value)
      .join("\n");
    expect(context).toContain("Use the repo rules.");
    expect(context).toContain("odt_start_subagent");
    expect(context).toContain("odt_list_subagent_models");
    expect(calls.filter((call) => call.method === "thread/name/set")).toEqual([
      {
        method: "thread/name/set",
        params: { threadId: forked.externalSessionId, name: "Fairnest" },
      },
      {
        method: "thread/name/set",
        params: { threadId: resumed.externalSessionId, name: "Fairnest" },
      },
    ]);
    for (const call of calls.filter((candidate) =>
      ["thread/start", "thread/fork", "thread/resume"].includes(candidate.method),
    )) {
      expect(call.params).toMatchObject({
        cwd: "/repo",
        ...expectedThreadPolicy,
        config: repositoryThreadConfig,
      });
    }
  });

  test("renames a live repository session through the native thread name", async () => {
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Fairnest" } as const;
    const runtimePolicy = { kind: "codex" as const, policy: defaultCodexEffectivePolicy() };
    const { adapter, transports } = createHarness();
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope,
      runtimePolicy,
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
    });

    const renamed = await adapter.updateSessionTitle({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: started.externalSessionId,
      title: "Renamed",
    });

    expect(renamed).toMatchObject({
      status: "renamed",
      summary: {
        title: "Renamed",
        sessionAssociation: { kind: "repository", workspaceId: "repo", title: "Renamed" },
      },
    });
    const calls = transports.get("runtime-live")?.calls ?? [];
    expect(calls.findLast((call) => call.method === "thread/name/set")).toEqual({
      method: "thread/name/set",
      params: { threadId: started.externalSessionId, name: "Renamed" },
    });
  });

  test("starts a named repository session while its rollout is unreadable", async () => {
    const transport = new NameFailingTransport("runtime-live", false);
    transport.firstTurnStatus = null;
    const adapter = createAdapterWithTransport(transport);
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "",
      model: { providerId: "openai", modelId: "gpt-5" },
    });

    expect(started.title).toBeUndefined();
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toEqual([]);
    await adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: started.externalSessionId,
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      model: { providerId: "openai", modelId: "gpt-5" },
    });
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toEqual([]);
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: started.externalSessionId,
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        parts: [{ kind: "text", text: "First prompt" }],
      }),
    );
    await flushCodexAdapterWork();
    await adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: started.externalSessionId,
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      model: { providerId: "openai", modelId: "gpt-5" },
    });
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toEqual([]);
  });

  test("reattaches and retries after a failed name write with a matching preview", async () => {
    const transport = new MatchingPreviewTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);
    const input = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo",
      externalSessionId: "thread-resume",
      sessionScope: { kind: "repository" as const, workspaceId: "repo", title: "Saved title" },
      runtimePolicy: { kind: "codex" as const, policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5" },
    };

    await expect(adapter.resumeSession(input)).rejects.toThrow("name failed before write");
    expect((await adapter.resumeSession(input)).title).toBe("Saved title");
    expect(transport.nativeName).toBe("Saved title");
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toHaveLength(2);
  });

  test("reattaches without retry when Codex wrote the name before reporting an error", async () => {
    const transport = new NameWriteThenFailTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Saved title" } as const;
    const runtimePolicy = { kind: "codex" as const, policy: defaultCodexEffectivePolicy() };
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope,
      runtimePolicy,
      systemPrompt: "",
      model: { providerId: "openai", modelId: "gpt-5" },
    });
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: started.externalSessionId,
        sessionScope,
        runtimePolicy,
        parts: [{ kind: "text", text: "First prompt" }],
      }),
    );
    await flushCodexAdapterWork();

    await expect(
      adapter.updateSessionTitle({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: started.externalSessionId,
        title: "Saved title",
      }),
    ).rejects.toThrow("rollout was empty after name write");
    expect(transport.nativeName).toBe("Saved title");

    const resumed = await adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: started.externalSessionId,
      sessionScope,
      runtimePolicy,
      model: { providerId: "openai", modelId: "gpt-5" },
    });
    expect(resumed.title).toBe("Saved title");
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toHaveLength(1);
  });

  test("reports a title update for an unknown Codex session as not attached", async () => {
    const { adapter, transports } = createHarness();

    expect(
      await adapter.updateSessionTitle({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "missing",
        title: "Renamed",
      }),
    ).toEqual({ status: "not_attached" });
    const calls = transports.get("runtime-live")?.calls ?? [];
    expect(calls.findLast((call) => call.method === "thread/name/set")).toBeUndefined();
  });

  test("does not claim the requested title when the native thread rename fails", async () => {
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Fairnest" } as const;
    const transport = new NameFailingTransport("runtime-live", false, "Renamed");
    const adapter = createAdapterWithTransport(transport);
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope,
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
    });

    await expect(
      adapter.updateSessionTitle({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: started.externalSessionId,
        title: "Renamed",
      }),
    ).rejects.toThrow("name failed");

    expect(transport.calls.findLast((call) => call.method === "thread/name/set")).toEqual({
      method: "thread/name/set",
      params: { threadId: started.externalSessionId, name: "Renamed" },
    });
    await expect(
      adapter.readSessionRuntimeSnapshot({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: started.externalSessionId,
      }),
    ).resolves.toMatchObject({ availability: "runtime", title: "Codex" });
  });

  test("reconciles the durable repository title on a cold preserve-native resume", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    const resumed = await adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "thread-resume",
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
    });

    expect(resumed.title).toBe("Fairnest");
    expect(resumed.firstTurnCompleted).toBe(true);
    expect(transport.calls.find((call) => call.method === "thread/resume")?.params).toEqual({
      config: repositoryThreadConfig,
      threadId: "thread-resume",
      excludeTurns: true,
      initialTurnsPage: { limit: 1, itemsView: "full", sortDirection: "desc" },
    });
    expect(transport.calls.find((call) => call.method === "thread/name/set")).toEqual({
      method: "thread/name/set",
      params: { threadId: "thread-resume", name: "Fairnest" },
    });
  });

  test("keeps the native title when a cold resume cannot apply the repository title", async () => {
    const transport = new NameFailingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    const resumed = await adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "thread-resume",
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
    });

    expect(resumed.title).toBe("thread-resume");
    expect(transport.calls.find((call) => call.method === "thread/name/set")).toEqual({
      method: "thread/name/set",
      params: { threadId: "thread-resume", name: "Fairnest" },
    });
  });

  test.each([
    {
      name: "no first turn",
      status: null,
      historyMode: "paginated" as const,
      systemPrompt: "Use the repo rules.",
    },
    {
      name: "a running first turn",
      status: "inProgress" as const,
      historyMode: "paginated" as const,
      systemPrompt: "Use the repo rules.",
    },
    {
      name: "an empty legacy thread",
      status: null,
      historyMode: "legacy" as const,
      systemPrompt: "Use the repo rules.",
    },
    {
      name: "a cold thread with no first turn",
      status: null,
      historyMode: "paginated" as const,
      systemPrompt: "",
    },
    {
      name: "a cold thread with a running first turn",
      status: "inProgress" as const,
      historyMode: "paginated" as const,
      systemPrompt: "",
    },
  ])(
    "reattaches with $name without writing its title",
    async ({ status, historyMode, systemPrompt }) => {
      const transport = new NameFailingTransport("runtime-live", false);
      transport.firstTurnStatus = status;
      transport.historyMode = historyMode;
      const adapter = createAdapterWithTransport(transport);

      const resumed = await adapter.resumeSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread-resume",
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt,
        model: { providerId: "openai", modelId: "gpt-5" },
      });

      expect(resumed.firstTurnCompleted).toBe(false);
      expect(transport.calls.some((call) => call.method === "thread/name/set")).toBe(false);
    },
  );

  test("keeps a completion event received during the first-turn read", async () => {
    const { subscribeEvents, emitNotification } = createRuntimeStreamSubscription();
    const completions: boolean[] = [];
    class CompletingTransport extends RecordingTransport {
      async request(request: Parameters<RecordingTransport["request"]>[0]) {
        const result = await super.request(request);
        if (request.method === "thread/turns/list" && request.params.limit === 1) {
          emitNotification({
            method: "turn/completed",
            params: {
              threadId: "thread-resume",
              turn: codexTurnFixture({ id: "turn-live", status: "completed", items: [] }),
            },
          });
          await flushCodexAdapterWork();
        }
        return result;
      }
    }
    const transport = new CompletingTransport("runtime-live", false);
    transport.firstTurnStatus = "inProgress";
    const adapter = createAdapterWithTransport(transport, {
      subscribeEvents,
      onLiveSessionMutation: (mutation) => {
        for (const event of mutation.transcriptEvents) {
          if (event.type === "session_idle") completions.push(event.turnOutcome !== undefined);
        }
      },
    });

    const resumed = await adapter.resumeSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "thread-resume",
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5" },
    });

    expect(resumed.firstTurnCompleted).toBe(false);
    expect(completions).toContain(true);
    expect(transport.calls.some((call) => call.method === "thread/name/set")).toBe(false);
  });

  test.each(["completed", "interrupted"] as const)(
    "retries the saved title on a %s legacy thread",
    async (status) => {
      const transport = new RecordingTransport("runtime-live", false);
      transport.historyMode = "legacy";
      transport.firstTurnStatus = status;
      const adapter = createAdapterWithTransport(transport);
      const resumed = await adapter.resumeSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread-resume",
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "Use the repo rules.",
        model: { providerId: "openai", modelId: "gpt-5" },
      });

      expect(resumed.firstTurnCompleted).toBe(true);
      expect(transport.calls.find((call) => call.method === "thread/name/set")).toEqual({
        method: "thread/name/set",
        params: { threadId: "thread-resume", name: "Saved title" },
      });
    },
  );

  test("keeps the native title when a strict repository resume cannot apply the title", async () => {
    const transport = new NameFailingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    await expect(
      adapter.resumeSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread-resume",
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "Use the repo rules.",
        model: { providerId: "openai", modelId: "gpt-5" },
      }),
    ).rejects.toThrow("name failed");

    await expect(
      adapter.readSessionRuntimeSnapshot({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread-resume",
      }),
    ).resolves.toMatchObject({ availability: "runtime", title: "Live Codex session" });
  });

  test("does not claim the repository title on a send after a failed strict resume", async () => {
    const transport = new NameFailingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    await expect(
      adapter.resumeSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread-resume",
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "Use the repo rules.",
        model: { providerId: "openai", modelId: "gpt-5" },
      }),
    ).rejects.toThrow("name failed");

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread-resume",
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "Use the repo rules.",
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );

    await expect(
      adapter.readSessionRuntimeSnapshot({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread-resume",
      }),
    ).resolves.toMatchObject({ availability: "runtime", title: "Live Codex session" });
  });

  test("reconciles the durable repository title before sending to a detached session", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    await adapter.resumeSession({
      ...codexUserMessageInput({
        externalSessionId: "thread-history",
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
        systemPrompt: "",
        parts: [],
      }),
    });
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread-history",
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "",
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );

    expect(transport.calls.find((call) => call.method === "thread/resume")?.params).toEqual({
      config: repositoryThreadConfig,
      threadId: "thread-history",
      excludeTurns: true,
      initialTurnsPage: { limit: 1, itemsView: "full", sortDirection: "desc" },
    });
    expect(transport.calls.find((call) => call.method === "thread/name/set")).toEqual({
      method: "thread/name/set",
      params: { threadId: "thread-history", name: "Fairnest" },
    });
  });

  test("rejects stale history identity before changing a retained session", async () => {
    const { adapter, transports } = createHarness();
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
    });
    const transport = transports.get("runtime-live");
    if (!transport) {
      throw new Error("Expected the runtime transport.");
    }
    transport.calls.length = 0;

    await expect(
      adapter.loadSessionHistory({
        ...codexSessionRuntimeRef(started.externalSessionId),
        workingDirectory: "/other",
      }),
    ).rejects.toThrow("The registered session belongs to another repository");
    expect(transport.calls).toEqual([]);
  });

  test("rejects a different workflow task or role for a bound session", async () => {
    const { adapter, transports } = createHarness();
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
    });
    const callCount = transports.get("runtime-live")?.calls.length;

    await expect(
      adapter.resumeSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: started.externalSessionId,
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-2", role: "build" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "Use the repo rules.",
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    ).rejects.toThrow("registered workflow scope for task 'task-1' and role 'spec'");

    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: started.externalSessionId,
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          parts: [{ kind: "text", text: "Continue" }],
        }),
      ),
    ).rejects.toThrow("requested workflow scope for task 'task-1' and role 'build'");
    await expect(
      adapter.loadSessionHistory(
        codexSessionRuntimeRef(started.externalSessionId, {
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-2", role: "spec" },
        }),
      ),
    ).rejects.toThrow("does not belong to the requested scope");
    expect(transports.get("runtime-live")?.calls).toHaveLength(callCount ?? 0);
  });

  test("allows an explicit workflow role change only when forking", async () => {
    const { adapter, transports } = createHarness();
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
    });

    await expect(
      adapter.forkSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        parentExternalSessionId: started.externalSessionId,
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "Use the repo rules.",
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    ).resolves.toMatchObject({
      title: "BUILD task-1",
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "repo",
        taskId: "task-1",
        role: "build",
      },
    });
    expect(
      transports.get("runtime-live")?.calls.findLast((call) => call.method === "thread/fork")
        ?.params,
    ).toMatchObject({
      config: {
        "mcp_servers.openducktor.enabled": true,
        "mcp_servers.openducktor.enabled_tools": [...specPlanBuildWorkflow.role("build").tools],
      },
    });
  });

  test("rejects a workflow scope for a repository-bound session", async () => {
    const { adapter, transports } = createHarness();
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope: { kind: "repository", workspaceId: "repo" },
      runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
    });
    const callCount = transports.get("runtime-live")?.calls.length;

    await expect(
      adapter.resumeSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: started.externalSessionId,
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "Use the repo rules.",
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    ).rejects.toThrow(
      "registered repository scope for workspace 'repo' does not match the requested workflow scope",
    );

    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: started.externalSessionId,
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
          parts: [{ kind: "text", text: "Continue" }],
        }),
      ),
    ).rejects.toThrow(
      "registered repository scope for workspace 'repo' does not match the requested workflow scope",
    );
    expect(transports.get("runtime-live")?.calls).toHaveLength(callCount ?? 0);
  });

  test("keeps started sessions addressable when thread naming fails", async () => {
    const transport = new NameFailingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    await expect(
      adapter.startSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "Use the repo rules.",
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    ).rejects.toThrow("name failed");

    await expect(
      adapter.readSessionRuntimeSnapshot({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread/start-runtime-live",
      }),
    ).resolves.toMatchObject({ availability: "runtime", classification: "idle" });
    expect(transport.calls.slice(0, 3).map((call) => call.method)).toEqual([
      "model/list",
      "thread/start",
      "thread/name/set",
    ]);
  });

  test("keeps resumed and history-restored repository sessions when thread naming fails", async () => {
    const repositoryScope = { kind: "repository", workspaceId: "repo", title: "Fairnest" } as const;
    const resumedTransport = new NameFailingTransport("runtime-live", false);
    const resumedAdapter = createAdapterWithTransport(resumedTransport);

    await expect(
      resumedAdapter.resumeSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread-resume",
        sessionScope: repositoryScope,
        runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        systemPrompt: "Use the repo rules.",
        model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
      }),
    ).rejects.toThrow("name failed");
    await expect(
      resumedAdapter.readSessionRuntimeSnapshot({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread-resume",
      }),
    ).resolves.toMatchObject({ availability: "runtime" });
    expect(resumedTransport.calls.find((call) => call.method === "thread/resume")?.params).toEqual(
      expect.objectContaining({ config: repositoryThreadConfig }),
    );

    const restoredTransport = new NameFailingTransport("runtime-live", false);
    const restoredAdapter = createAdapterWithTransport(restoredTransport);
    await restoredAdapter.resumeSession({
      ...codexUserMessageInput({
        externalSessionId: "thread-history",
        sessionScope: repositoryScope,
        parts: [],
      }),
    });
    await expect(
      restoredAdapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: "thread-history",
          sessionScope: repositoryScope,
          runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
          parts: [{ kind: "text", text: "Continue" }],
        }),
      ),
    ).resolves.toBeDefined();
    expect(restoredTransport.calls.find((call) => call.method === "thread/resume")?.params).toEqual(
      {
        config: repositoryThreadConfig,
        threadId: "thread-history",
        excludeTurns: true,
        initialTurnsPage: { limit: 1, itemsView: "full", sortDirection: "desc" },
        developerInstructions: "Use the repo rules.",
      },
    );
  });

  test("fails repository history restoration on a missing bound Codex route", async () => {
    const transportFactory = mock(() => {
      throw new Error("transportFactory should not be called");
    });
    const adapter = new CodexAppServerAdapter({
      resolveWorkflowRolePolicy: testWorkflowRolePolicy,
      resolveManagedMcpServer: testManagedMcpServer,
      directoriesMatch: async (left, right) => left === right,
      runtime: {
        ...makeRuntimeSummary("runtime-wrong-route"),
        runtimeRoute: { type: "local_http", endpoint: "http://127.0.0.1:43123" },
      },
      transportFactory,
    });

    await expect(
      adapter.loadSessionHistory(
        codexSessionRuntimeRef("repository-history", {
          sessionScope: { kind: "repository", workspaceId: "repo" },
          runtimePolicy: { kind: "codex", policy: defaultCodexEffectivePolicy() },
        }),
      ),
    ).rejects.toThrow("missing required route contract 'stdio'");
    expect(transportFactory).toHaveBeenCalledTimes(0);
  });

  test("a failed title update cannot replace a running session when the chat reopens", async () => {
    const transport = new NameFailingTransport("runtime-live", true, "Renamed");
    const adapter = createAdapterWithTransport(transport);
    const context = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo",
      sessionScope: { kind: "repository" as const, workspaceId: "repo" },
      runtimePolicy: { kind: "codex" as const, policy: defaultCodexEffectivePolicy() },
      systemPrompt: "Use the repo rules.",
      model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
    };
    const started = await adapter.startSession(context);
    const message = codexUserMessageInput({
      ...context,
      externalSessionId: started.externalSessionId,
      parts: [{ kind: "text", text: "Start the turn" }],
    });
    transport.turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-running", status: "inProgress", items: [] }),
    });
    await adapter.sendUserMessage(message);
    await expect(
      adapter.updateSessionTitle({
        ...context,
        externalSessionId: started.externalSessionId,
        title: "Renamed",
      }),
    ).rejects.toThrow("name failed");
    await adapter.resumeSession({ ...context, externalSessionId: started.externalSessionId });
    await adapter.sendUserMessage({ ...message, delivery: "steer" });
    expect(transport.calls.some((call) => call.method === "thread/resume")).toBe(false);
    expect(transport.calls.filter((call) => call.method === "turn/steer")).toHaveLength(1);
  });

  test("keeps the retained model when reattaching a prepared session", async () => {
    const sessionScope = { kind: "repository", workspaceId: "repo" } as const;
    const runtimePolicy = { kind: "codex" as const, policy: defaultCodexEffectivePolicy() };
    const transport = new ResumeFailingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);
    const started = await adapter.startSession({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      sessionScope,
      runtimePolicy,
      systemPrompt: "original system prompt",
      model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
    });

    await expect(
      adapter.resumeSession({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: started.externalSessionId,
        sessionScope,
        runtimePolicy,
        systemPrompt: "replacement system prompt",
        model: { providerId: "openai", modelId: "gpt-5", variant: "high" },
      }),
    ).resolves.toBeDefined();

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: started.externalSessionId,
        sessionScope,
        runtimePolicy,
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );
    await flushCodexAdapterWork(adapter);

    expect(transport.calls.findLast((call) => call.method === "turn/start")?.params).toMatchObject({
      model: "gpt-5",
      effort: "medium",
    });
  });
});
