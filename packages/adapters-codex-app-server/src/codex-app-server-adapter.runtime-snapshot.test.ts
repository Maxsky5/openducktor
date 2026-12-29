import { describe, expect, mock, test } from "bun:test";
import {
  codexSessionRef,
  codexSessionRuntimeRef,
  codexStartSessionInput,
  createAdapterWithTransport,
  createHarness,
  createHistoryTransport,
  createRuntimeStreamSubscription,
  readLiveSession,
  readPendingQuestion,
  RecordingTransport,
  requestThreadId,
} from "./codex-app-server-adapter.test-harness";
import type { CodexPendingInputState } from "./codex-pending-input-state";
import type { CodexJsonRpcRequest } from "./index";

class ThreadIdOnlyResumeTransport extends RecordingTransport {
  async request(request: CodexJsonRpcRequest) {
    if (request.method === "thread/resume") {
      return {
        threadId: requestThreadId(request.params),
        startedAt: "2026-05-07T00:00:00.000Z",
      };
    }
    return super.request(request);
  }
}

describe("CodexAppServerAdapter runtime snapshots", () => {
  test("keeps real pending input visible after a Codex idle history load", async () => {
    const { subscribeEvents, emitServerRequest } = createRuntimeStreamSubscription();
    const readTurns = mock(async () => []);
    const transport = createHistoryTransport(
      { id: "thread-idle", status: { type: "idle" } },
      readTurns,
    );
    const adapter = createAdapterWithTransport(transport, { subscribeEvents });
    await adapter.resumeSession(codexSessionRuntimeRef("thread-idle"));
    emitServerRequest({
      id: "idle-question",
      method: "item/tool/requestUserInput",
      params: {
        autoResolutionMs: null,
        isBlocking: true,
        itemId: "idle-question-item",
        threadId: "thread-idle",
        turnId: "turn-idle",
        questions: [
          {
            id: "question-1",
            header: "Confirm",
            question: "Continue?",
            isOther: false,
            isSecret: false,
            options: null,
          },
        ],
      },
    });
    const question = await readPendingQuestion(adapter, "thread-idle");

    await adapter.loadSessionHistory(codexSessionRef("thread-idle"));
    expect(readTurns).toHaveBeenCalledTimes(1);

    expect(await readLiveSession(adapter, "thread-idle")).toMatchObject({
      activity: "waiting_for_question",
      pendingQuestions: [expect.objectContaining({ requestId: question.requestId })],
    });
  });

  test("reports a newly started OpenDucktor session", async () => {
    const { adapter } = createHarness();

    const summary = await adapter.startSession(codexStartSessionInput());

    expect((await readLiveSession(adapter, summary.externalSessionId)).title).toBe("BUILD task-1");
  });

  test("resumes an idle Codex thread without marking it running", async () => {
    const { adapter } = createHarness();

    await expect(
      adapter.resumeSession(codexSessionRuntimeRef("thread-idle")),
    ).resolves.toMatchObject({
      externalSessionId: "thread-idle",
      status: "idle",
    });

    expect((await readLiveSession(adapter, "thread-idle")).activity).toBe("idle");
  });

  test("rejects Codex resume responses without a thread status", async () => {
    const transport = new ThreadIdOnlyResumeTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport);

    await expect(adapter.resumeSession(codexSessionRuntimeRef("thread-idle"))).rejects.toThrow(
      "approvalPolicy",
    );
  });

  test("retains completed routed descendants in the live projection until runtime release", async () => {
    const { adapter } = createHarness();
    await adapter.resumeSession(codexSessionRuntimeRef("parent-thread"));
    const adapterState: {
      subagents: {
        upsertLink(input: {
          runtimeId: string;
          parentThreadId: string;
          childThreadId: string;
          itemId: string;
          status: "completed";
        }): void;
      };
      pendingInput: CodexPendingInputState;
    } = adapter;
    adapterState.subagents.upsertLink({
      runtimeId: "runtime-live",
      parentThreadId: "parent-thread",
      childThreadId: "child-thread",
      itemId: "spawn-1",
      status: "completed",
    });
    const pendingQuestion = adapterState.pendingInput.addQuestion({
      runtimeId: "runtime-live",
      threadId: "grandchild-thread",
      nativeRequest: { id: "grandchild-question", method: "item/tool/requestUserInput" },
      request: {
        questions: [{ header: "Proceed", question: "Continue?", options: [] }],
      },
      questionIds: ["question-1"],
      input: { requestId: "grandchild-question" },
      route: {
        runtimeId: "runtime-live",
        parentExternalSessionId: "child-thread",
        childExternalSessionId: "grandchild-thread",
        subagentCorrelationKey: "codex-subagent:child-thread:grandchild-thread",
      },
    });
    adapterState.subagents.upsertLink({
      runtimeId: "runtime-live",
      parentThreadId: "child-thread",
      childThreadId: "grandchild-thread",
      itemId: "spawn-2",
      status: "completed",
    });

    const snapshots = adapter.listLiveSessionSnapshots("runtime-live");
    expect(snapshots).toContainEqual(
      expect.objectContaining({
        activity: "idle",
        parentExternalSessionId: "parent-thread",
        ref: expect.objectContaining({ externalSessionId: "child-thread" }),
      }),
    );
    expect(snapshots).toContainEqual(
      expect.objectContaining({
        activity: "waiting_for_question",
        parentExternalSessionId: "child-thread",
        ref: expect.objectContaining({ externalSessionId: "grandchild-thread" }),
        pendingQuestions: [
          expect.objectContaining({ requestId: pendingQuestion.entry.request.requestId }),
        ],
      }),
    );
  });
});
