import { describe, expect, test } from "bun:test";
import {
  codexAppServerRequestParamsSchemas,
  type CodexAppServerRequestResult,
  parseCodexAppServerRequestResult,
} from "@openducktor/contracts";
import { z } from "zod";
import type { AgentEvent } from "@openducktor/core";
import {
  codexRpcError,
  codexSessionRuntimeRef,
  codexStartSessionInput,
  codexTurnFixture,
  codexUserMessageInput,
  createHarness,
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  RecordingTransport,
} from "./codex-app-server-adapter.test-harness";
import { codexCollabAgentToolCallFixture } from "./test-fixtures/codex-protocol";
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
      transport.calls.at(-1)?.params,
    );
    const context = Object.values(turn.additionalContext ?? {})
      .map((entry) => entry.value)
      .join("\n");
    expect(context).toContain("Updated workflow");
    expect(context).not.toContain("Earlier workflow");
    expect(receipt).toEqual({ type: "command_accepted", commandName: "goal" });
    expect(transport.calls.filter((call) => call.method.startsWith("thread/goal/"))).toEqual([]);
    expect(transport.calls.at(-1)).toMatchObject({
      method: "turn/start",
      params: { effort: "persistent", input: [{ type: "text", text: objective }] },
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
    expect(transport.calls.at(-1)).toMatchObject({
      method: "turn/start",
      params: { effort: "persistent" },
    });
    expect(transport.calls.some((call) => call.method === "thread/goal/set")).toBe(false);
    await adapter.releaseRuntime("runtime-live");
  });

  test.each(["applied", "targetUnavailable", "disabled"] as const)(
    "keeps the selection for the next turn after %s",
    async (status) => {
      const transport = new PagedTransport("runtime-live", false);
      if (status === "disabled")
        transport.turnSettingsError = codexRpcError(
          "turn settings updates require the step_model_switching feature",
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
});
