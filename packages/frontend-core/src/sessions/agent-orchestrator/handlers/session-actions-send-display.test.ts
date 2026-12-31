import { describe, expect, test } from "bun:test";
import { HostInvokeError } from "@openducktor/host-client";
import type { AgentEnginePort, AgentUserMessagePart } from "@openducktor/core";
import { AgentRuntimeTestAdapter } from "../../../test-support/agent-runtime-test-adapter";
import { createAgentMessageQueueSnapshot } from "../../../test-support/agent-message-send-fixture";
import { sessionMessagesToArray } from "../../../test-support/session-message-test-helpers";
import type { AgentSessionFixtureOverrides } from "../../../test-support/shared-test-fixtures";
import { createAgentMessageQueuesStore } from "../../agent-message-queues-store";
import { toBoundRuntimeSessionRef } from "../support/session-runtime-ref";
import { createOpenCodeAgentEngineTestAdapter } from "./opencode-agent-engine.test-support";
import { acceptedUserMessage } from "./session-actions-send.test-support";
import {
  buildSession,
  createSessionActions,
  createSessionsRef,
  getSession,
} from "./session-actions.test-helpers";

type SubmitInput = Parameters<AgentEnginePort["submitUserMessage"]>[0];
type SubmitResult = Awaited<ReturnType<AgentEnginePort["submitUserMessage"]>>;

const HELLO: AgentUserMessagePart[] = [{ kind: "text", text: "Hello" }];

/** A chat whose host answers a send only when the test says so. */
const createChat = (overrides: AgentSessionFixtureOverrides = {}) => {
  const session = buildSession({ status: "idle", historyLoadState: "loaded", ...overrides });
  const sessionsRef = createSessionsRef([session]);
  const messageQueues = createAgentMessageQueuesStore();
  const target = toBoundRuntimeSessionRef("workspace-1", session, "send message");
  const submitted: SubmitInput[] = [];
  const host = Promise.withResolvers<(input: SubmitInput) => SubmitResult>();
  const adapter = createOpenCodeAgentEngineTestAdapter(new AgentRuntimeTestAdapter());
  const calls: string[] = [];
  adapter.submitUserMessage = async (input) => {
    submitted.push(input);
    calls.push("message");
    return (await host.promise)(input);
  };
  adapter.stopSession = async () => {
    calls.push("stop");
  };
  adapter.updateSessionModel = async () => {
    calls.push("model");
  };
  const actions = createSessionActions({ adapter, sessionsRef, messageQueues });
  const { sendAgentMessage } = actions;
  const read = () => getSession(sessionsRef);
  return {
    session,
    target,
    submitted,
    messageQueues,
    read,
    messages: () => sessionMessagesToArray(read()),
    queued: () => messageQueues.getQueue(target)?.entries.map(({ parts }) => parts) ?? [],
    send: (
      ...[parts, options]: Partial<[AgentUserMessagePart[], Parameters<typeof sendAgentMessage>[2]]>
    ) => sendAgentMessage(session, parts ?? HELLO, options),
    /** The calls that reach the runtime, in order. */
    calls,
    stop: () => actions.stopAgentSession(session),
    changeModel: (modelId: string) =>
      actions.updateAgentSessionModel(session, { providerId: "openai", modelId }),
    answer: host.resolve,
    refuse: () =>
      host.reject(
        new HostInvokeError("The runtime refused the message.", {
          kind: "session_operation",
          observation: {
            kind: "submission",
            ref: target,
            submissionId: "refused",
            pending: false,
            nativeOutcome: "refused",
          },
        }),
      ),
  };
};

describe("the shown send", () => {
  test("shows the message and the running session before the host answers", async () => {
    const chat = createChat();
    const receipt = chat.send();

    expect(chat.messages()).toMatchObject([
      { role: "user", content: "Hello", meta: { kind: "user", state: "read" } },
    ]);
    expect(chat.read().status).toBe("running");

    chat.answer((input) => ({
      kind: "accepted",
      acceptedMessage: acceptedUserMessage(input, "native-message"),
    }));
    expect((await receipt)?.outcome).toBe("accepted");
    expect(chat.messages()).toMatchObject([
      { id: "native-message", content: "Hello", meta: { kind: "user", state: "read" } },
    ]);
    expect(chat.messages()[0]?.meta).not.toHaveProperty("unconfirmed");
    expect(chat.read()).toMatchObject({ status: "running", pendingSubmissionId: undefined });
  });

  test("a refused send gives the chat its earlier state back", async () => {
    const chat = createChat();
    const receipt = chat.send();
    expect(chat.messages()).toHaveLength(1);

    chat.refuse();
    await expect(receipt).rejects.toThrow("The runtime refused the message.");
    expect(chat.messages().filter(({ role }) => role === "user")).toEqual([]);
    expect(chat.read()).toMatchObject({ status: "idle", pendingSubmissionId: undefined });
  });

  test("a message for a busy session shows in the queue and not in the transcript", async () => {
    const chat = createChat({ status: "running", foregroundTurnActive: true });
    const receipt = chat.send();

    expect(chat.queued()).toEqual([HELLO]);
    expect(chat.messages()).toEqual([]);

    chat.answer(() => ({
      kind: "queued",
      queue: createAgentMessageQueueSnapshot({ target: chat.target, texts: ["Hello"] }),
    }));
    expect((await receipt)?.outcome).toBe("queued");
    expect(chat.queued()).toEqual([HELLO]);
    expect(chat.messages()).toEqual([]);
  });

  test("a message behind a paused queue does not show the idle session as running", async () => {
    const chat = createChat();
    chat.messageQueues.apply(
      createAgentMessageQueueSnapshot({
        target: chat.target,
        texts: ["Earlier"],
        pause: { message: "Stopped." },
      }),
    );
    const receipt = chat.send();
    expect(chat.queued()).toEqual([[{ kind: "text", text: "Earlier" }], HELLO]);
    expect(chat.read().status).toBe("idle");

    chat.answer(() => ({
      kind: "queued",
      queue: createAgentMessageQueueSnapshot({
        target: chat.target,
        revision: 2,
        texts: ["Earlier", "Hello"],
      }),
    }));
    expect((await receipt)?.outcome).toBe("queued");
    expect(chat.queued()).toHaveLength(2);
  });

  test("a queue that the client did not expect takes the message from the transcript", async () => {
    const chat = createChat();
    const receipt = chat.send();
    expect(chat.messages()).toHaveLength(1);

    chat.answer(() => ({
      kind: "queued",
      queue: createAgentMessageQueueSnapshot({ target: chat.target, texts: ["Hello"] }),
    }));
    await receipt;
    expect(chat.messages()).toEqual([]);
    expect(chat.queued()).toEqual([HELLO]);
    expect(chat.read().status).toBe("idle");
  });

  test("a steer shows in the transcript of the running turn", async () => {
    const chat = createChat({ status: "running", foregroundTurnActive: true });
    const receipt = chat.send(HELLO, { mode: "steer" });

    expect(chat.queued()).toEqual([]);
    expect(chat.messages()).toMatchObject([{ content: "Hello", meta: { state: "pending" } }]);

    chat.answer((input) => ({
      kind: "accepted",
      acceptedMessage: acceptedUserMessage(input, "native-steer"),
    }));
    await receipt;
    expect(chat.messages()).toMatchObject([{ id: "native-steer", meta: { state: "read" } }]);
  });

  test("shows the message while its files upload, and sends the uploaded files", async () => {
    const chat = createChat();
    const uploaded = Promise.withResolvers<AgentUserMessagePart[] | null>();
    const attachment = {
      id: "a",
      name: "brief.pdf",
      kind: "pdf",
      mime: "application/pdf",
    } as const;
    const receipt = chat.send(
      [...HELLO, { kind: "attachment", attachment: { ...attachment, path: "" } }],
      { prepareParts: () => uploaded.promise },
    );

    expect(chat.messages()).toHaveLength(1);
    expect(chat.submitted).toEqual([]);

    const parts: AgentUserMessagePart[] = [
      ...HELLO,
      { kind: "attachment", attachment: { ...attachment, path: "/staged/brief.pdf" } },
    ];
    uploaded.resolve(parts);
    chat.answer((input) => ({ kind: "accepted", acceptedMessage: acceptedUserMessage(input) }));
    await receipt;
    expect(chat.submitted.map((input) => input.parts)).toEqual([parts]);
  });

  test("a message that the chat cannot prepare goes away without a send", async () => {
    const chat = createChat();
    const receipt = chat.send(HELLO, { prepareParts: async () => null });
    expect(chat.messages()).toHaveLength(1);

    expect(await receipt).toBeNull();
    expect(chat.messages()).toEqual([]);
    expect(chat.read().status).toBe("idle");
    expect(chat.submitted).toEqual([]);
  });

  test("a later message waits for the files of an earlier one", async () => {
    const chat = createChat();
    const uploaded = Promise.withResolvers<AgentUserMessagePart[] | null>();
    const first = chat.send(HELLO, { prepareParts: () => uploaded.promise });
    const followUp: AgentUserMessagePart[] = [{ kind: "text", text: "Then" }];
    const second = chat.send(followUp);
    await Promise.resolve();
    expect(chat.submitted).toEqual([]);

    uploaded.resolve(HELLO);
    chat.answer((input) => ({ kind: "accepted", acceptedMessage: acceptedUserMessage(input) }));
    await Promise.all([first, second]);
    expect(chat.submitted.map(({ parts }) => parts)).toEqual([HELLO, followUp]);
  });

  test.each([
    ["an idle session", { status: "idle", foregroundTurnActive: false }],
    ["a busy session", { status: "running", foregroundTurnActive: true }],
  ] as const)("Stop takes back each message that still waits in %s", async (_name, overrides) => {
    const chat = createChat(overrides);
    const uploaded = Promise.withResolvers<AgentUserMessagePart[] | null>();
    const first = chat.send(HELLO, { prepareParts: () => uploaded.promise });
    const second = chat.send([{ kind: "text", text: "Then" }]);
    await chat.stop();

    expect(await Promise.all([first, second])).toEqual([null, null]);
    uploaded.resolve(HELLO);
    await Promise.resolve();
    // Without a turn, the host has nothing to stop, and the chat shows no stop.
    const isBusy = overrides.status === "running";
    expect(chat.calls).toEqual(isBusy ? ["stop"] : []);
    expect(chat.read().status).toBe(isBusy ? "stopped" : "idle");
    expect(chat.messages().filter(({ role }) => role === "user")).toEqual([]);
    expect(chat.queued()).toEqual([]);

    // The user can send again after the stop.
    chat.answer((input) => ({ kind: "accepted", acceptedMessage: acceptedUserMessage(input) }));
    expect((await chat.send())?.outcome).toBe("accepted");
  });

  test("a failed upload reports at once and keeps the order of the other messages", async () => {
    const chat = createChat();
    const uploaded = Promise.withResolvers<AgentUserMessagePart[] | null>();
    const first = chat.send(HELLO, { prepareParts: () => uploaded.promise });
    const failed = chat.send([{ kind: "text", text: "Bad file" }], {
      prepareParts: async () => {
        throw new Error("Upload failed.");
      },
    });
    const last: AgentUserMessagePart[] = [{ kind: "text", text: "Last" }];
    const third = chat.send(last);
    await expect(failed).rejects.toThrow("Upload failed.");
    expect(chat.submitted).toEqual([]);

    uploaded.resolve(HELLO);
    chat.answer((input) => ({ kind: "accepted", acceptedMessage: acceptedUserMessage(input) }));
    await Promise.all([first, third]);
    expect(chat.submitted.map(({ parts }) => parts)).toEqual([HELLO, last]);
  });

  test("two messages that cannot go give an idle session its state back", async () => {
    const chat = createChat({ foregroundTurnActive: false });
    const uploaded = Promise.withResolvers<AgentUserMessagePart[] | null>();
    const prepareParts = () => uploaded.promise;
    const sends = [chat.send(HELLO, { prepareParts }), chat.send(HELLO, { prepareParts })];
    expect(chat.read().status).toBe("running");
    uploaded.resolve(null);

    expect(await Promise.all(sends)).toEqual([null, null]);
    expect(chat.read()).toMatchObject({
      status: "idle",
      foregroundTurnActive: false,
      pendingSubmissionId: undefined,
      pendingUserMessageStartedAt: undefined,
    });
  });

  test("a model change waits until the earlier message left", async () => {
    const chat = createChat();
    const uploaded = Promise.withResolvers<AgentUserMessagePart[] | null>();
    const receipt = chat.send(HELLO, { prepareParts: () => uploaded.promise });
    const changed = chat.changeModel("later-model");
    expect(chat.read().selectedModel?.modelId).toBe("later-model");

    uploaded.resolve(HELLO);
    chat.answer((input) => ({ kind: "accepted", acceptedMessage: acceptedUserMessage(input) }));
    await Promise.all([receipt, changed]);
    expect(chat.calls).toEqual(["message", "model"]);
  });

  test("a queued message that nobody can confirm stays in the transcript", async () => {
    const chat = createChat({ status: "running", foregroundTurnActive: true });
    const receipt = chat.send();
    chat.answer(({ submissionId }) => ({
      kind: "acknowledged",
      outcome: "uncertain",
      submissionId,
    }));
    expect((await receipt)?.outcome).toBe("uncertain");
    expect(chat.queued()).toEqual([]);
    expect(chat.messages()).toMatchObject([{ content: "Hello" }]);
  });

  test("a send that the chat refuses at once shows nothing", async () => {
    const chat = createChat();
    const receipt = chat.send(HELLO, {
      assertCanSubmit: () => {
        throw new Error("Select a model.");
      },
    });
    expect(chat.messages()).toEqual([]);
    await expect(receipt).rejects.toThrow("Select a model.");
  });
});
