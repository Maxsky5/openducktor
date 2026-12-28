import { describe, expect, jest, test } from "bun:test";
import {
  RUNNING_TOOL_UPDATE_INTERVAL_MS,
  codexAppServerRequestParamsSchemas,
  type AgentSessionLiveSnapshot,
  type CodexAppServerRequestResult,
  parseCodexAppServerRequestResult,
} from "@openducktor/contracts";
import { z } from "zod";
import { type AgentEvent, AgentSessionTurnActiveError } from "@openducktor/core";
import {
  codexRpcError,
  codexSessionRef,
  codexSessionRuntimeRef,
  codexStartSessionInput,
  codexTurnFixture,
  codexUserMessageInput,
  createHarness,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  RecordingTransport,
} from "./codex-app-server-adapter.test-harness";
import {
  codexAgentMessageItemFixture,
  codexCollabAgentToolCallFixture,
} from "./test-fixtures/codex-protocol";
import type { CodexJsonRpcRequest } from "./types";

const model = { providerId: "codex", modelId: "gpt-6.3-astra", variant: "medium" };
const objective = "Finish the review";

class PagedTransport extends RecordingTransport {
  hidden = false;
  async request(request: CodexJsonRpcRequest): Promise<CodexAppServerRequestResult> {
    if (request.method !== "model/list") return super.request(request);
    const page = parseCodexAppServerRequestResult("model/list", await super.request(request));
    if (request.params.cursor !== "next") return { ...page, nextCursor: "next" };
    return {
      nextCursor: null,
      data: page.data.map<(typeof page.data)[number]>((entry) => ({
        ...entry,
        id: model.modelId,
        model: model.modelId,
        hidden: this.hidden,
        inputModalities: ["text", "audio", "image"],
        supportedReasoningEfforts: [
          ...entry.supportedReasoningEfforts,
          { reasoningEffort: "persistent", description: "Work longer" },
        ],
      })),
    };
  }
}

describe("Persistent reasoning", () => {
  test("finds Astra on the next page, runs one persistent objective and sends local audio", async () => {
    const transport = new PagedTransport("runtime-live", false);
    const transcript: AgentEvent[] = [];
    const { adapter } = createHarness({
      transportFactory: () => transport,
      onLiveSessionMutation: async (mutation) => {
        transcript.push(...mutation.transcriptEvents);
      },
    });
    const ref = codexSessionRuntimeRef(undefined, { model, systemPrompt: "Earlier workflow" });
    await adapter.startSession(codexStartSessionInput({ model, systemPrompt: "Earlier workflow" }));
    expect(transport.calls.find((call) => call.method === "thread/start")?.params).toMatchObject({
      config: {
        "features.goals": false,
        "features.step_model_switching": true,
        model_reasoning_effort: "medium",
      },
    });
    const catalog = await adapter.loadRuntimeCatalog(ref);
    expect(catalog.models).toMatchObject({
      status: "available",
      catalog: {
        models: expect.arrayContaining([
          expect.objectContaining({
            modelId: model.modelId,
            attachmentSupport: expect.objectContaining({ audio: true }),
            variantDescriptions: expect.objectContaining({ persistent: "Work longer" }),
          }),
        ]),
      },
    });
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(ref, (event) => events.push(event));
    const receipt = await adapter.controlGoal({
      ...ref,
      command: { kind: "set", objective },
      systemPrompt: "Updated workflow",
    });
    const turn = codexAppServerRequestParamsSchemas["turn/start"].parse(
      transport.calls.find((call) => call.method === "turn/start")?.params,
    );
    const context = Object.values(turn.additionalContext ?? {})
      .map((entry) => entry.value)
      .join("\n");
    expect(context).toContain("Updated workflow");
    expect(context).not.toContain("Earlier workflow");
    expect(receipt).toEqual({ type: "command_accepted", commandName: "goal" });
    expect(transport.calls.filter((call) => call.method.startsWith("thread/goal/"))).toEqual([]);
    expect(turn).toMatchObject({
      effort: "persistent",
      input: [{ type: "text", text: objective }],
    });
    expect(events.find((event) => event.type === "user_message")).toMatchObject({
      model: { variant: "persistent" },
    });
    expect(transcript.filter((event) => event.type === "user_message")).toMatchObject([
      { message: objective, model: { variant: "persistent" } },
    ]);
    const attachment = {
      id: "voice",
      path: "/tmp/voice.wav",
      name: "voice.wav",
      kind: "audio" as const,
    };
    const message = await adapter.sendUserMessage(
      codexUserMessageInput({ parts: [{ kind: "attachment", attachment }] }),
    );
    expect(message.parts).toContainEqual({ kind: "attachment", attachment });
    expect(transport.calls.at(-1)).toMatchObject({
      method: "turn/start",
      params: {
        effort: "medium",
        input: expect.arrayContaining([{ type: "localAudio", path: attachment.path }]),
      },
    });
    unsubscribe();
    await adapter.releaseRuntime("runtime-live");
  });
  test.each([false, true])(
    "keeps saved goals only when the capable model is hidden (hidden=%s)",
    async (hidden) => {
      const transport = new PagedTransport("runtime-live", false);
      transport.hidden = hidden;
      const { adapter } = createHarness({ transportFactory: () => transport });
      await adapter.startSession(codexStartSessionInput());
      const set = adapter.controlGoal({
        ...codexSessionRuntimeRef(),
        command: { kind: "set", objective },
      });
      if (hidden) {
        await set;
        expect(transport.calls.at(-1)?.method).toBe("thread/goal/set");
      } else {
        await expect(set).rejects.toThrow("persistent");
        expect(transport.calls.some((call) => call.method === "thread/goal/set")).toBe(false);
      }
      await adapter.releaseRuntime("runtime-live");
    },
  );

  test("reads the effective goal feature after a warm reattach", async () => {
    const transport = new PagedTransport("runtime-live", false);
    const { adapter } = createHarness({ transportFactory: () => transport });
    const input = codexStartSessionInput({ model });
    const { externalSessionId } = await adapter.startSession(input);
    const ref = { ...input, externalSessionId };
    await adapter.releaseSession(ref);
    await adapter.resumeSession(ref);
    expect(
      transport.calls.find((call) => call.method === "thread/resume")?.params.config,
    ).not.toHaveProperty(["features.goals"]);
    await adapter.controlGoal({ ...ref, command: { kind: "set", objective } });
    expect(transport.calls).toContainEqual({
      method: "experimentalFeature/list",
      params: { threadId: externalSessionId, cursor: null },
    });
    expect(transport.calls.at(-2)).toMatchObject({
      method: "turn/start",
      params: { effort: "persistent" },
    });
    expect(transport.calls.at(-1)).toMatchObject({
      method: "thread/settings/update",
      params: { threadId: externalSessionId, effort: "medium" },
    });
    expect(transport.calls.some((call) => call.method === "thread/goal/set")).toBe(false);
    await adapter.releaseRuntime("runtime-live");
  });

  test.each(["high", undefined])("restores %s effort across a native reopen", async (variant) => {
    class ThreadTransport extends PagedTransport {
      effort = "medium";
      async request(request: CodexJsonRpcRequest) {
        const response = await super.request(request);
        if (request.method === "turn/start" || request.method === "thread/settings/update")
          this.effort = request.params.effort ?? this.effort;
        if (request.method !== "thread/resume") return response;
        return {
          ...parseCodexAppServerRequestResult("thread/resume", response),
          model: model.modelId,
          reasoningEffort: this.effort,
        };
      }
    }
    const transport = new ThreadTransport("runtime-live", false);
    const { adapter } = createHarness({ transportFactory: () => transport });
    await adapter.startSession(codexStartSessionInput({ model: { ...model, variant } }));
    const ref = codexSessionRef();
    await adapter.controlGoal({ ...ref, command: { kind: "set", objective } });
    await adapter.releaseSession(ref);
    await adapter.resumeSession(ref);
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.model?.variant).toBe(
      variant ?? "medium",
    );
    await adapter.sendUserMessage(
      codexUserMessageInput({ parts: [{ kind: "text", text: "Next" }] }),
    );
    expect(transport.calls.at(-1)).toMatchObject({
      method: "turn/start",
      params: { effort: variant ?? "medium" },
    });
    await adapter.releaseRuntime("runtime-live");
  });

  test("publishes the accepted objective once if restoring the thread settings fails", async () => {
    const transport = new PagedTransport("runtime-live", false);
    const transcript: AgentEvent[] = [];
    const { adapter } = createHarness({
      transportFactory: () => transport,
      onLiveSessionMutation: async (mutation) => {
        transcript.push(...mutation.transcriptEvents);
      },
    });
    await adapter.startSession(codexStartSessionInput({ model }));
    transport.beforeSettingsAnswer = async () => {
      throw new Error("settings rejected");
    };
    await expect(
      adapter.controlGoal({ ...codexSessionRef(), command: { kind: "set", objective } }),
    ).rejects.toMatchObject({
      name: "CodexMessageAcceptedError",
      acceptedMessage: { message: objective },
      message: expect.stringContaining("settings rejected"),
    });
    expect(transcript.filter((event) => event.type === "user_message")).toMatchObject([
      { message: objective, model: { variant: "persistent" } },
    ]);
    await adapter.releaseRuntime("runtime-live");
  });

  test("a Stop during catalog validation leaves the session ready for a new turn", async () => {
    class ReopenedTransport extends PagedTransport {
      async request(request: CodexJsonRpcRequest) {
        const response = await super.request(request);
        if (request.method !== "thread/resume") return response;
        return {
          ...parseCodexAppServerRequestResult("thread/resume", response),
          model: model.modelId,
        };
      }
    }
    const transport = new ReopenedTransport("runtime-live", false);
    transport.goalsEnabled = false;
    const { adapter } = createHarness({ transportFactory: () => transport });
    const ref = codexSessionRef();
    await adapter.resumeSession(ref);
    await expect(
      adapter.controlGoal(
        { ...ref, command: { kind: "set", objective } },
        {
          assertCurrent: () => {
            if (transport.calls.some((c) => c.method === "model/list")) throw new Error("Stopped");
          },
        },
      ),
    ).rejects.toThrow("Stopped");
    expect(transport.calls.some((c) => c.method === "turn/start")).toBe(false);
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.runningTurnModel).toBeUndefined();
    await adapter.sendUserMessage(
      codexUserMessageInput({ parts: [{ kind: "text", text: objective }] }),
    );
    expect(transport.calls.at(-1)?.method).toBe("turn/start");
    await adapter.releaseRuntime("runtime-live");
  });

  test.each(["applied", "targetUnavailable", "disabled", "refused"] as const)(
    "keeps the selection for the next turn after %s",
    async (status) => {
      const transport = new PagedTransport("runtime-live", false);
      if (status === "disabled")
        transport.turnSettingsError = codexRpcError(
          "turn settings updates require the step_model_switching feature",
        );
      else if (status === "refused")
        transport.turnSettingsError = codexRpcError(
          "the destination changes the admitted node REPL review requirement",
        );
      else transport.turnSettingsStatus = status;
      const stream = createRuntimeStreamSubscription();
      const notices: string[] = [];
      const { adapter } = createHarness({
        transportFactory: () => transport,
        subscribeEvents: stream.subscribeEvents,
        onLiveSessionMutation: ({ transcriptEvents }) => {
          for (const event of transcriptEvents)
            if (event.type === "session_policy_notice") notices.push(event.message);
        },
      });
      const previous = { ...model, modelId: "gpt-5" };
      const ref = codexSessionRuntimeRef(undefined, { model: previous });
      await adapter.startSession(codexStartSessionInput({ model: previous }));
      transport.turnStartAnswer = async () => ({
        turn: codexTurnFixture({ id: "active", items: [], status: "inProgress" }),
      });
      const send = () =>
        adapter.sendUserMessage(
          codexUserMessageInput({ parts: [{ kind: "text", text: "Continue" }] }),
        );
      await send();
      const settings = { model: model.modelId, effort: "persistent", serviceTier: "priority" };
      await adapter.updateSessionModel({
        ...ref,
        model: { ...model, variant: "persistent", speed: "priority" },
      });
      expect(transport.calls.at(-1)).toEqual({
        method: "turn/settings/update",
        params: { ...settings, threadId: ref.externalSessionId, turnId: "active" },
      });
      const snapshot = () => adapter.listLiveSessionSnapshots("runtime-live")[0];
      expect(snapshot()?.model?.modelId).toBe(model.modelId);
      expect(snapshot()?.runningTurnModel?.modelId).toBe(
        status === "applied" ? model.modelId : previous.modelId,
      );
      stream.emitNotification({
        method: "turn/completed",
        params: {
          threadId: ref.externalSessionId,
          turn: z.json().parse(codexTurnFixture({ id: "active", items: [], status: "completed" })),
        },
      });
      await flushCodexAdapterWork();
      expect(snapshot()?.runningTurnModel).toBeUndefined();
      if (status === "disabled") expect(notices).toEqual([expect.stringContaining("running turn")]);
      else if (status === "targetUnavailable")
        expect(notices).toEqual([expect.stringContaining("turn ended")]);
      else if (status === "refused")
        expect(notices).toEqual([expect.stringContaining("node REPL review requirement")]);
      else expect(notices).toEqual([]);
      transport.turnStartAnswer = null;
      await send();
      expect(transport.calls.at(-1)).toMatchObject({ method: "turn/start", params: settings });
      await adapter.releaseRuntime("runtime-live");
    },
  );

  test("keeps an idle child linked when Codex unloads it", async () => {
    const stream = createRuntimeStreamSubscription();
    const failures: unknown[] = [];
    const { adapter } = createHarness({
      subscribeEvents: stream.subscribeEvents,
      onRuntimeEventQueueFailure: ({ error }) => {
        failures.push(error);
      },
    });
    const ref = codexSessionRuntimeRef();
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(ref, (event) => events.push(event));
    const threadId = ref.externalSessionId;
    for (const tool of [
      "spawnAgent",
      "sendMessage",
      "followupTask",
      "interruptAgent",
      "listAgents",
    ] as const) {
      const item = codexCollabAgentToolCallFixture({
        id: tool,
        tool,
        senderThreadId: threadId,
        receiverThreadIds: tool === "listAgents" ? [] : ["child"],
        status: tool === "interruptAgent" ? "interrupted" : "completed",
        agentsStates:
          tool === "listAgents" ? {} : { child: { status: "completed", message: null } },
      });
      stream.emitNotification({
        method: "item/completed",
        params: { threadId, turnId: "turn", item: z.json().parse(item), completedAtMs: 2000 },
      });
    }
    await flushCodexAdapterWork();
    const snapshots = () => adapter.listLiveSessionSnapshots("runtime-live");
    const before = snapshots();
    expect(before).toContainEqual(
      expect.objectContaining({
        parentExternalSessionId: threadId,
        ref: expect.objectContaining({ externalSessionId: "child" }),
      }),
    );
    stream.emitNotification({ method: "thread/closed", params: { threadId: "child" } });
    await flushCodexAdapterWork();
    expect(snapshots()).toEqual(before);
    expect(failures).toEqual([]);
    expect(events.some((event) => event.type === "session_error")).toBe(false);
    unsubscribe();
    await adapter.releaseRuntime("runtime-live");
  });
  test("keeps the replay sent with the resume response before the session registers", async () => {
    const stream = createRuntimeStreamSubscription();
    const ref = { ...codexStartSessionInput(), externalSessionId: "same-batch" };
    const transcript: AgentEvent[] = [];
    class ResumeTransport extends RecordingTransport {
      override resumeStatus = { type: "active" as const, activeFlags: [] };
      async request(request: CodexJsonRpcRequest) {
        const response = await super.request(request);
        if (request.method === "thread/resume") {
          queueMicrotask(() =>
            stream.emitNotification({
              method: "item/started",
              params: {
                threadId: ref.externalSessionId,
                turnId: "active",
                startedAtMs: 1000,
                item: z
                  .json()
                  .parse(codexAgentMessageItemFixture({ id: "partial", text: "Already running" })),
              },
            }),
          );
        }
        return response;
      }
    }
    const { adapter } = createHarness({
      transportFactory: () => new ResumeTransport("runtime-live", false),
      subscribeEvents: stream.subscribeEvents,
      onLiveSessionMutation: async (mutation) => {
        transcript.push(...mutation.transcriptEvents);
      },
    });
    await adapter.resumeSession(ref);
    await flushCodexAdapterWork();
    expect(transcript.find((event) => event.type === "assistant_part")).toMatchObject({
      part: { text: "Already running", completed: false },
    });
    await adapter.releaseRuntime("runtime-live");
  });

  test("holds native import replay and subsequent changes until authorized attachment", async () => {
    const stream = createRuntimeStreamSubscription();
    const ref = {
      ...codexStartSessionInput({ sessionScope: { kind: "repository", workspaceId: "repo" } }),
      externalSessionId: "native",
    };
    const ids = { threadId: ref.externalSessionId, turnId: "sleeping" };
    const transcript: AgentEvent[] = [];
    class SleepingTransport extends RecordingTransport {
      async request(request: CodexJsonRpcRequest) {
        const response = await super.request(request);
        if (request.method === "thread/resume")
          stream.emitNotification({
            method: "item/started",
            params: {
              ...ids,
              item: { type: "sleep", id: "sleep", durationMs: 60000 },
              startedAtMs: 1000,
            },
          });
        return response;
      }
    }
    const transport = new SleepingTransport("runtime-live", false);
    transport.resumeStatus = { type: "active", activeFlags: [] };
    const faults: string[] = [];
    const { adapter } = createHarness({
      transportFactory: () => transport,
      subscribeEvents: stream.subscribeEvents,
      onLiveSessionMutation: ({ transcriptEvents, fault }) => {
        if (fault) faults.push(fault);
        transcript.push(...transcriptEvents);
      },
    });
    const ask = (id: number) =>
      stream.emitServerRequest({
        id,
        method: "item/tool/requestUserInput",
        params: {
          ...ids,
          itemId: `question-${id}`,
          isBlocking: true,
          autoResolutionMs: null,
          questions: [
            {
              id: "continue",
              header: "Confirm",
              question: "Continue?",
              isOther: false,
              isSecret: false,
              options: null,
            },
          ],
        },
      });
    const abandoned = await adapter.openExistingSession(ref);
    ask(10);
    abandoned.dispose?.();
    const handle = await adapter.openExistingSession(ref);
    ask(11);
    stream.emitServerRequest({
      id: 12,
      method: "mcpServer/elicitation/request",
      params: {
        ...ids,
        serverName: "semble",
        mode: "form",
        message: "Allow search?",
        requestedSchema: { type: "object", properties: {} },
        _meta: { codex_approval_kind: "mcp_tool_call", tool_title: "search", persist: ["session"] },
      },
    });
    stream.emitNotification({
      method: "item/agentMessage/delta",
      params: { ...ids, itemId: "reply", delta: "after resume" },
    });
    await flushCodexAdapterWork();
    expect(transcript).toEqual([]);
    expect(adapter.listLiveSessionSnapshots("runtime-live")).toEqual([]);
    await handle.attach();
    await flushCodexAdapterWork();
    expect(faults).toEqual([]);
    const snapshot = adapter.listLiveSessionSnapshots("runtime-live")[0];
    expect(snapshot?.pendingQuestions).toHaveLength(1);
    expect(snapshot?.pendingApprovals).toHaveLength(1);
    expect(transcript).toMatchObject([
      { type: "assistant_part", part: { title: "Sleeping for 60 s", status: "running" } },
      {
        type: "assistant_part",
        part: { title: "Question", preview: "Continue?", status: "running" },
      },
      { type: "assistant_delta", delta: "after resume" },
    ]);
    await adapter.updateSessionModel({
      ...ref,
      model: { providerId: "codex", modelId: "gpt-5", variant: "high" },
    });
    expect(transport.calls.at(-1)).toMatchObject({ method: "turn/settings/update", params: ids });
    await adapter.releaseRuntime("runtime-live");
  });

  test.each(["idle", "notLoaded"] as const)(
    "holds new turns until the resumed active thread reports %s",
    async (type) => {
      const stream = createRuntimeStreamSubscription();
      const transport = new RecordingTransport("runtime-live", false);
      transport.resumeStatus = { type: "active", activeFlags: [] };
      const { adapter } = createHarness({
        transportFactory: () => transport,
        subscribeEvents: stream.subscribeEvents,
      });
      const threadId = "resumed";
      const snapshot = () => adapter.listLiveSessionSnapshots("runtime-live")[0];
      const send = () =>
        adapter.sendUserMessage(
          codexUserMessageInput({
            externalSessionId: threadId,
            parts: [{ kind: "text", text: "Next input" }],
          }),
        );
      await adapter.resumeSession({ ...codexStartSessionInput(), externalSessionId: threadId });
      try {
        expect(snapshot()).toMatchObject({ activity: "running", runningTurnModel: null });
        expect(snapshot()?.canUpdateTurnSettings).not.toBe(true);
        await expect(send()).rejects.toBeInstanceOf(AgentSessionTurnActiveError);
        expect(transport.calls.some(({ method }) => method === "turn/start")).toBe(false);
        stream.emitNotification({
          method: "thread/status/changed",
          params: { threadId, status: { type } },
        });
        await flushCodexAdapterWork();
        expect(snapshot()?.runningTurnModel).toBeUndefined();
        await send();
        expect(transport.calls.filter(({ method }) => method === "turn/start")).toHaveLength(1);
      } finally {
        await adapter.releaseRuntime("runtime-live");
      }
    },
  );

  test("publishes the running turn when its first item identifies it and clears it on unload", async () => {
    const stream = createRuntimeStreamSubscription();
    const transport = new RecordingTransport("runtime-live", false);
    transport.resumeStatus = { type: "active", activeFlags: [] };
    const changes: AgentSessionLiveSnapshot[] = [];
    const { adapter } = createHarness({
      transportFactory: () => transport,
      subscribeEvents: stream.subscribeEvents,
      onLiveSessionMutation: ({ snapshots }) => {
        changes.push(...snapshots);
      },
    });
    const threadId = "resumed";
    try {
      await adapter.resumeSession({ ...codexStartSessionInput(), externalSessionId: threadId });
      await flushCodexAdapterWork();
      changes.length = 0;
      stream.emitNotification({
        method: "item/started",
        params: {
          threadId,
          turnId: "running",
          startedAtMs: 1000,
          item: { type: "sleep", id: "sleep", durationMs: 60000 },
        },
      });
      await flushCodexAdapterWork();
      expect(changes.at(-1)).toMatchObject({
        activity: "running",
        canUpdateTurnSettings: true,
        runningTurnModel: null,
      });
      stream.emitNotification({
        method: "thread/status/changed",
        params: { threadId, status: { type: "notLoaded" } },
      });
      await flushCodexAdapterWork();
      expect(changes.at(-1)?.activity).toBe("idle");
      expect(changes.at(-1)?.runningTurnModel).toBeUndefined();
      expect(changes.at(-1)?.canUpdateTurnSettings).not.toBe(true);
    } finally {
      await adapter.releaseRuntime("runtime-live");
    }
  });

  test("binds a resumed turn before it has any items", async () => {
    class WaitingTransport extends RecordingTransport {
      async request(request: CodexJsonRpcRequest) {
        const response = await super.request(request);
        if (request.method !== "thread/resume") return response;
        expect(request.params.initialTurnsPage).toEqual({
          limit: 1,
          itemsView: "full",
          sortDirection: "desc",
        });
        const turn = codexTurnFixture({
          id: "waiting",
          status: "inProgress",
          items: [],
          itemsView: "full",
        });
        return {
          ...parseCodexAppServerRequestResult("thread/resume", response),
          model: model.modelId,
          initialTurnsPage: { data: [turn], nextCursor: null, backwardsCursor: null },
        };
      }
    }
    const transport = new WaitingTransport("runtime-live", false);
    transport.resumeStatus = { type: "active", activeFlags: [] };
    const { adapter } = createHarness({ transportFactory: () => transport });
    const ref = { ...codexStartSessionInput(), externalSessionId: "no-items" };
    await adapter.resumeSession(ref);
    const snapshot = () => adapter.listLiveSessionSnapshots("runtime-live")[0];
    expect(snapshot()).toMatchObject({
      model: { modelId: "gpt-5" },
      runningTurnModel: null,
      canUpdateTurnSettings: true,
    });
    await expect(
      adapter.sendUserMessage(
        codexUserMessageInput({
          externalSessionId: ref.externalSessionId,
          delivery: "steer",
          parts: [
            {
              kind: "attachment",
              attachment: { kind: "audio", name: "voice.wav", id: "voice", path: "/tmp/voice.wav" },
            },
          ],
        }),
      ),
    ).rejects.toThrow("running model is unknown");
    await adapter.updateSessionModel({
      ...ref,
      model: { providerId: "codex", modelId: "gpt-5", variant: "high" },
    });
    expect(transport.calls.at(-1)).toMatchObject({
      method: "turn/settings/update",
      params: { threadId: "no-items", turnId: "waiting", effort: "high" },
    });
    expect(snapshot()?.runningTurnModel).toMatchObject({ modelId: "gpt-5", variant: "high" });
    transport.turnSettingsError = codexRpcError("invalid model");
    await expect(
      adapter.updateSessionModel({
        ...ref,
        model: { providerId: "codex", modelId: "gpt-5", variant: "medium" },
      }),
    ).rejects.toThrow("invalid model");
    await adapter.releaseRuntime("runtime-live");
  });

  test("updates indexed reasoning sections without appending to the last section", async () => {
    const stream = createRuntimeStreamSubscription();
    const events: AgentEvent[] = [];
    const { adapter } = createHarness({
      subscribeEvents: stream.subscribeEvents,
      onLiveSessionMutation: ({ transcriptEvents }) => {
        events.push(...transcriptEvents);
      },
    });
    const ids = { threadId: "resumed", turnId: "running" };
    await adapter.resumeSession({ ...codexStartSessionInput(), externalSessionId: ids.threadId });
    jest.useFakeTimers();
    try {
      stream.emitNotification({
        method: "item/started",
        params: {
          ...ids,
          startedAtMs: 1000,
          item: { type: "reasoning", id: "thought", summary: ["Summary"], content: ["Detail"] },
        },
      });
      const part = { ...ids, itemId: "thought" };
      stream.emitNotification({
        method: "item/reasoning/summaryTextDelta",
        params: { ...part, summaryIndex: 0, delta: " updated" },
      });
      stream.emitNotification({
        method: "item/reasoning/textDelta",
        params: { ...part, contentIndex: 2, delta: "Conclusion" },
      });
      stream.emitNotification({
        method: "item/reasoning/textDelta",
        params: { ...part, contentIndex: 0, delta: " updated" },
      });
      stream.emitNotification({
        method: "item/reasoning/summaryTextDelta",
        params: { ...part, summaryIndex: 1, delta: "Next" },
      });
      await flushCodexAdapterWork();
      const texts = () =>
        events.flatMap((event) =>
          event.type === "assistant_part" && event.part.kind === "reasoning"
            ? [event.part.text]
            : [],
        );
      expect(texts()).toEqual(["Summary\nDetail", "Summary updated\nDetail"]);
      jest.advanceTimersByTime(RUNNING_TOOL_UPDATE_INTERVAL_MS);
      await flushCodexAdapterWork();
      expect(texts()).toEqual([
        "Summary\nDetail",
        "Summary updated\nDetail",
        "Summary updated\nNext\nDetail updated\nConclusion",
      ]);
      expect(events.some((event) => event.type === "assistant_delta")).toBe(false);
    } finally {
      jest.useRealTimers();
      await adapter.releaseRuntime("runtime-live");
    }
  });

  test("restores unfinished items and steers a sleeping turn by its replayed ID", async () => {
    const stream = createRuntimeStreamSubscription();
    const errors: unknown[] = [];
    const transport = new RecordingTransport("runtime-live", false);
    transport.resumeStatus = { type: "active", activeFlags: [] };
    const { adapter } = createHarness({
      transportFactory: () => transport,
      subscribeEvents: stream.subscribeEvents,
      onRuntimeEventQueueFailure: ({ error }) => {
        errors.push(error);
      },
    });
    const ref = { ...codexStartSessionInput(), externalSessionId: "resumed" };
    await adapter.resumeSession(ref);
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(ref, (event) => events.push(event));
    const ids = { threadId: ref.externalSessionId, turnId: "running" };
    const sleep = { type: "sleep", id: "sleep", durationMs: 60000 } as const;
    for (const item of [
      codexAgentMessageItemFixture({ id: "reply", text: "So far", phase: "partial_answer" }),
      { type: "reasoning", id: "thinking", summary: ["Checking"], content: [] },
      { type: "plan", id: "plan", text: "First" },
      {
        type: "fileChange",
        id: "edit",
        status: "inProgress",
        changes: [{ path: "a.txt", kind: { type: "add" }, diff: "hello" }],
      },
      sleep,
    ] as const)
      stream.emitNotification({
        method: "item/started",
        params: { ...ids, item: z.json().parse(item), startedAtMs: 1000 },
      });
    stream.emitNotification({
      method: "item/plan/delta",
      params: { ...ids, itemId: "plan", delta: " step" },
    });
    stream.emitNotification({
      method: "item/agentMessage/delta",
      params: { ...ids, itemId: "reply", delta: " so good" },
    });
    await flushCodexAdapterWork();
    const parts = () =>
      events.flatMap((event) => (event.type === "assistant_part" ? [event.part] : []));
    expect(errors).toEqual([]);
    expect(parts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "text", text: "So far", completed: false }),
        expect.objectContaining({ kind: "reasoning", text: "Checking", completed: false }),
        expect.objectContaining({ kind: "tool", preview: "First step", status: "running" }),
        expect.objectContaining({ kind: "tool", partId: "edit", status: "running" }),
        expect.objectContaining({
          kind: "tool",
          title: "Sleeping for 60 s",
          status: "running",
          preview: expect.stringContaining("steer"),
        }),
      ]),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "assistant_delta", messageId: "reply", delta: " so good" }),
    );
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: ref.externalSessionId,
        parts: [{ kind: "text", text: "Wake up" }],
        delivery: "steer",
      }),
    );
    expect(transport.calls.at(-1)).toMatchObject({
      method: "turn/steer",
      params: { expectedTurnId: "running" },
    });
    stream.emitNotification({
      method: "item/completed",
      params: { ...ids, item: sleep, completedAtMs: 3000 },
    });
    await flushCodexAdapterWork();
    expect(parts().at(-1)).toMatchObject({
      partId: "sleep",
      status: "completed",
      displayLabel: "Sleep ended",
      preview: "Requested 60 s",
      endedAtMs: 3000,
    });
    unsubscribe();
    await adapter.releaseRuntime("runtime-live");
  });
});
