import { describe, expect, test } from "bun:test";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, ODT_MCP_TOOL_NAMES } from "@openducktor/contracts";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import {
  codexSessionRef,
  codexSessionRuntimeRef,
  codexStartSessionInput,
  codexThreadStartResultFixture,
  codexTurnFixture,
  codexUserMessageInput,
  createAdapterWithTransport,
  createHarness,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  readLiveSession,
  RecordingTransport,
  expectedThreadConfig,
} from "./codex-app-server-adapter.test-harness";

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
  const started = await adapter.startSession(
    codexStartSessionInput({
      sessionScope: { kind: "repository", workspaceId: "first" },
      systemPrompt: "First workspace",
      model: { providerId: "openai", modelId: "gpt-5" },
    }),
  );

  await expect(
    adapter.resumeSession({
      ...codexSessionRef(started.externalSessionId),
      sessionScope: { kind: "repository", workspaceId: "second" },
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
    const started = await adapter.startSession(codexStartSessionInput());
    const callCount = transports.get("runtime-live")?.calls.length;

    await expect(
      adapter.loadSessionTodos({
        ...codexSessionRef(started.externalSessionId),
        sessionScope: { kind: "repository", workspaceId: "repo" },
      }),
    ).rejects.toThrow("does not belong to the requested scope");
    expect(transports.get("runtime-live")?.calls).toHaveLength(callCount ?? 0);
  });

  test("applies repository policy across start, send, fork, resume, and history", async () => {
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Fairnest" } as const;
    const { adapter, transports } = createHarness();

    const started = await adapter.startSession(codexStartSessionInput({ sessionScope }));
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: started.externalSessionId,
        sessionScope,
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );
    await adapter.loadSessionHistory(
      codexSessionRuntimeRef(started.externalSessionId, { sessionScope }),
    );
    const forked = await adapter.forkSession({
      ...codexStartSessionInput({ sessionScope }),
      parentExternalSessionId: started.externalSessionId,
    });
    const resumed = await adapter.resumeSession(
      codexSessionRuntimeRef("thread-resume", { sessionScope }),
    );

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
      ["thread/start", "thread/fork"].includes(candidate.method),
    )) {
      expect(call.params).toMatchObject({
        cwd: "/repo",
        ...expectedThreadPolicy,
        config: repositoryThreadConfig,
      });
    }
    // A resume keeps the native settings of the repository thread.
    expect(calls.find((call) => call.method === "thread/resume")?.params).toMatchObject({
      config: repositoryThreadConfig,
    });
  });

  test("keeps the policy of a session with a role prompt when it resumes and starts a turn", async () => {
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Saved title" } as const;
    const transport = new RecordingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    const resumed = await adapter.resumeSession({
      ...codexSessionRef("thread-resume"),
      sessionScope,
      systemPrompt: "Review this repository.",
      model: { providerId: "openai", modelId: "gpt-5" },
    });
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread-resume",
        sessionScope,
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );

    expect(resumed.firstTurnCompleted).toBe(true);
    const paramsOf = (method: string) =>
      transport.calls.find((call) => call.method === method)?.params;
    expect(paramsOf("thread/resume")).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
      sandbox: "workspace-write",
      cwd: "/repo",
    });
    expect(paramsOf("turn/start")).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
    });
  });

  test("waits for the first turn before it names a resumed Workflow Designer session", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    transport.firstTurnStatus = null;
    const adapter = createAdapterWithTransport(transport);

    const resumed = await adapter.resumeSession({
      ...codexSessionRef("thread-resume"),
      sessionScope: {
        kind: "repository",
        workspaceId: "repo",
        title: "Saved title",
        builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      },
      model: { providerId: "openai", modelId: "gpt-5" },
    });

    expect(resumed.firstTurnCompleted).toBe(false);
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toEqual([]);
  });

  test.each([
    ["waitingOnApproval", "waiting_for_permission"],
    ["waitingOnUserInput", "waiting_for_question"],
  ] as const)("shows a resumed workflow session that is %s as %s", async (flag, activity) => {
    const transport = new RecordingTransport("runtime-live", false);
    transport.resumeStatus = { type: "active", activeFlags: [flag] };
    const adapter = createAdapterWithTransport(transport);

    await adapter.resumeSession(codexSessionRuntimeRef("thread-waiting"));

    expect(
      adapter
        .listLiveSessionSnapshots("runtime-live")
        .find((snapshot) => snapshot.ref.externalSessionId === "thread-waiting")?.activity,
    ).toBe(activity);
  });

  test("renames a live repository session through the native thread name", async () => {
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Fairnest" } as const;
    const { adapter, transports } = createHarness();
    const started = await adapter.startSession(codexStartSessionInput({ sessionScope }));

    const renamed = await adapter.updateSessionTitle({
      ...codexSessionRef(started.externalSessionId),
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
    const started = await adapter.startSession(
      codexStartSessionInput({
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
        systemPrompt: "",
        model: { providerId: "openai", modelId: "gpt-5" },
      }),
    );

    expect(started.title).toBeUndefined();
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toEqual([]);
    await adapter.resumeSession({
      ...codexSessionRef(started.externalSessionId),
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
      model: { providerId: "openai", modelId: "gpt-5" },
    });
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toEqual([]);
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: started.externalSessionId,
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
        parts: [{ kind: "text", text: "First prompt" }],
      }),
    );
    await flushCodexAdapterWork();
    await adapter.resumeSession({
      ...codexSessionRef(started.externalSessionId),
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
      model: { providerId: "openai", modelId: "gpt-5" },
    });
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toEqual([]);
  });

  test("reattaches and retries after a failed name write with a matching preview", async () => {
    const transport = new MatchingPreviewTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);
    const input = {
      ...codexSessionRef("thread-resume"),
      sessionScope: { kind: "repository" as const, workspaceId: "repo", title: "Saved title" },
    };

    expect((await adapter.resumeSession(input)).title).toBe("thread-resume");
    expect((await adapter.resumeSession(input)).title).toBe("Saved title");
    expect(transport.nativeName).toBe("Saved title");
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toHaveLength(2);
  });

  test("reattaches without retry when Codex wrote the name before reporting an error", async () => {
    const transport = new NameWriteThenFailTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Saved title" } as const;
    const started = await adapter.startSession(
      codexStartSessionInput({
        sessionScope,
        systemPrompt: "",
        model: { providerId: "openai", modelId: "gpt-5" },
      }),
    );
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: started.externalSessionId,
        sessionScope,
        parts: [{ kind: "text", text: "First prompt" }],
      }),
    );
    await flushCodexAdapterWork();

    await expect(
      adapter.updateSessionTitle({
        ...codexSessionRef(started.externalSessionId),
        title: "Saved title",
      }),
    ).rejects.toThrow("rollout was empty after name write");
    expect(transport.nativeName).toBe("Saved title");

    const resumed = await adapter.resumeSession({
      ...codexSessionRef(started.externalSessionId),
      sessionScope,
      model: { providerId: "openai", modelId: "gpt-5" },
    });
    expect(resumed.title).toBe("Saved title");
    expect(transport.calls.filter((call) => call.method === "thread/name/set")).toHaveLength(1);
  });

  test("reports a title update for an unknown Codex session as not attached", async () => {
    const { adapter, transports } = createHarness();

    expect(
      await adapter.updateSessionTitle({ ...codexSessionRef("missing"), title: "Renamed" }),
    ).toEqual({ status: "not_attached" });
    const calls = transports.get("runtime-live")?.calls ?? [];
    expect(calls.findLast((call) => call.method === "thread/name/set")).toBeUndefined();
  });

  test("does not claim the requested title when the native thread rename fails", async () => {
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Fairnest" } as const;
    const transport = new NameFailingTransport("runtime-live", false, "Renamed");
    const adapter = createAdapterWithTransport(transport);
    const started = await adapter.startSession(codexStartSessionInput({ sessionScope }));

    await expect(
      adapter.updateSessionTitle({
        ...codexSessionRef(started.externalSessionId),
        title: "Renamed",
      }),
    ).rejects.toThrow("name failed");

    expect(transport.calls.findLast((call) => call.method === "thread/name/set")).toEqual({
      method: "thread/name/set",
      params: { threadId: started.externalSessionId, name: "Renamed" },
    });
    expect((await readLiveSession(adapter, started.externalSessionId)).title).toBe(
      started.externalSessionId,
    );
  });

  test("reconciles the durable repository title on a cold preserve-native resume", async () => {
    const transport = new RecordingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    const resumed = await adapter.resumeSession({
      ...codexSessionRef("thread-resume"),
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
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

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread-resume",
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
        systemPrompt: "",
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );
    expect(transport.calls.at(-1)).toMatchObject({
      method: "turn/start",
      params: { threadId: "thread-resume" },
    });
  });

  test("keeps the native title when a cold resume cannot apply the repository title", async () => {
    const transport = new NameFailingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    const resumed = await adapter.resumeSession({
      ...codexSessionRef("thread-resume"),
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Fairnest" },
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
    },
    {
      name: "a running first turn",
      status: "inProgress" as const,
      historyMode: "paginated" as const,
    },
    {
      name: "an empty legacy thread",
      status: null,
      historyMode: "legacy" as const,
    },
  ])("reattaches with $name without writing its title", async ({ status, historyMode }) => {
    const transport = new NameFailingTransport("runtime-live", false);
    transport.firstTurnStatus = status;
    transport.historyMode = historyMode;
    const adapter = createAdapterWithTransport(transport);

    const resumed = await adapter.resumeSession({
      ...codexSessionRef("thread-resume"),
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
    });

    expect(resumed.firstTurnCompleted).toBe(false);
    expect(transport.calls.some((call) => call.method === "thread/name/set")).toBe(false);
  });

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
      ...codexSessionRef("thread-resume"),
      sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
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
        ...codexSessionRef("thread-resume"),
        sessionScope: { kind: "repository", workspaceId: "repo", title: "Saved title" },
      });

      expect(resumed.firstTurnCompleted).toBe(true);
      expect(transport.calls.find((call) => call.method === "thread/name/set")).toEqual({
        method: "thread/name/set",
        params: { threadId: "thread-resume", name: "Saved title" },
      });
    },
  );

  test("rejects a failed rename on resume with a model and sends without retrying it", async () => {
    const transport = new NameFailingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);
    const sessionScope = { kind: "repository", workspaceId: "repo", title: "Fairnest" } as const;
    const ref = codexSessionRuntimeRef("thread-resume", { sessionScope });

    await expect(adapter.resumeSession(ref)).rejects.toThrow("name failed");
    expect(transport.calls.find(({ method }) => method === "thread/resume")?.params).toMatchObject({
      config: repositoryThreadConfig,
      model: "gpt-5",
      developerInstructions: "Use the repo rules.",
    });

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: ref.externalSessionId,
        sessionScope,
        parts: [{ kind: "text", text: "Continue" }],
      }),
    );

    expect(transport.calls.filter(({ method }) => method === "thread/name/set")).toHaveLength(1);
    expect(transport.calls.at(-1)).toMatchObject({
      method: "turn/start",
      params: { threadId: ref.externalSessionId },
    });
    expect((await readLiveSession(adapter, ref.externalSessionId)).title).toBe(
      "Live Codex session",
    );
  });

  test("rejects stale history identity before changing a retained session", async () => {
    const { adapter, transports } = createHarness();
    const started = await adapter.startSession(codexStartSessionInput());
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
    const started = await adapter.startSession(
      codexStartSessionInput({
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
      }),
    );
    const callCount = transports.get("runtime-live")?.calls.length;

    await expect(
      adapter.resumeSession(
        codexSessionRuntimeRef(started.externalSessionId, {
          sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-2", role: "build" },
        }),
      ),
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
    const started = await adapter.startSession(
      codexStartSessionInput({
        sessionScope: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "spec" },
      }),
    );

    await expect(
      adapter.forkSession({
        ...codexStartSessionInput(),
        parentExternalSessionId: started.externalSessionId,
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
    const started = await adapter.startSession(
      codexStartSessionInput({ sessionScope: { kind: "repository", workspaceId: "repo" } }),
    );
    const callCount = transports.get("runtime-live")?.calls.length;

    await expect(
      adapter.resumeSession(codexSessionRuntimeRef(started.externalSessionId)),
    ).rejects.toThrow(
      "registered repository scope for workspace 'repo' does not match the requested workflow scope",
    );

    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: started.externalSessionId,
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

    await expect(adapter.startSession(codexStartSessionInput())).rejects.toThrow("name failed");

    expect((await readLiveSession(adapter)).activity).toBe("idle");
    expect(transport.calls.slice(0, 3).map((call) => call.method)).toEqual([
      "model/list",
      "thread/start",
      "thread/name/set",
    ]);
  });

  test("sends on a restored repository session when thread naming fails", async () => {
    const repositoryScope = { kind: "repository", workspaceId: "repo", title: "Fairnest" } as const;
    const transport = new NameFailingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);
    await adapter.resumeSession({
      ...codexSessionRuntimeRef("thread-history", { sessionScope: repositoryScope }),
      model: undefined,
    });
    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: "thread-history",
          sessionScope: repositoryScope,
          parts: [{ kind: "text", text: "Continue" }],
        }),
      ),
    ).resolves.toBeDefined();
    expect((await readLiveSession(adapter, "thread-history")).title).toBe("Live Codex session");
    expect(transport.calls.find((call) => call.method === "thread/resume")?.params).toEqual({
      config: repositoryThreadConfig,
      threadId: "thread-history",
      excludeTurns: true,
      initialTurnsPage: { limit: 1, itemsView: "full", sortDirection: "desc" },
      developerInstructions: "Use the repo rules.",
    });
  });

  test("a failed title update cannot replace a running session when the chat reopens", async () => {
    const transport = new NameFailingTransport("runtime-live", true, "Renamed");
    const adapter = createAdapterWithTransport(transport);
    const context = codexStartSessionInput({
      sessionScope: { kind: "repository" as const, workspaceId: "repo" },
    });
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
    const transport = new ResumeFailingTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);
    const started = await adapter.startSession(
      codexStartSessionInput({ sessionScope, systemPrompt: "original system prompt" }),
    );

    await expect(
      adapter.resumeSession(
        codexSessionRuntimeRef(started.externalSessionId, {
          sessionScope,
          systemPrompt: "replacement system prompt",
          model: { providerId: "openai", modelId: "gpt-5", variant: "high" },
        }),
      ),
    ).resolves.toBeDefined();

    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: started.externalSessionId,
        sessionScope,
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
