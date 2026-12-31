import { createMemoryDraftPersistence } from "../test-support/memory-draft-persistence";
import { runnersListQueryOptions } from "../queries/runners";
import "../test-support/dom-environment";
import { TEST_RUNNER_ID, testRunnerWorkspace } from "../test-support/runner-fixture";
import { handoffNativeSessionOf } from "../lib/agent-session-identity";
import { sideChatDraftScope } from "../drafts/use-saved-chat-draft";
import { describe, expect, mock, test } from "bun:test";
import {
  type AgentChatRef,
  type AgentMessageQueueSnapshot,
  type AgentSessionRecord,
  type SideChat,
  type SideChatStart,
  sideChatStartSchema,
} from "@openducktor/contracts";
import { RemoteConnectionError } from "@openducktor/host-client/remote";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { createAgentMessageQueuesStore } from "./agent-message-queues-store";
import { AgentMessageQueuesContext, HostRuntimeStatusContext } from "./session-contexts";
import { createHostRuntimeStatusContextValue } from "../test-support/shared-test-fixtures";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { createSlashCommandSegment, createTextSegment } from "../drafts/agent-chat-composer-draft";
import { cachedSideChats, sideChatInventoryOptions, updateSideChat } from "../queries/side-chats";
import { applySideChatRecords } from "./agent-orchestrator/session-read-model/side-chat-records";
import { createAgentSessionsStore } from "./agent-sessions-store";
import { workspaceSessionRecord } from "../test-support/workspace-session-fixtures";
import { createWorkspaceSessionChatDraftPersistence } from "./composer/workspace-session-chat-draft";
import { createAgentStudioChatDraftPersistence } from "./composer/agent-studio-chat-draft";
import { useAgentChatComposerDraftState } from "./composer/use-agent-chat-composer-draft-state";
import { useAgentChatComposerSubmit } from "./composer/use-agent-chat-composer-submit";
import { useChatComposerSlashCommands } from "./composer/prompt-input/use-chat-composer-slash-commands";
import {
  addSideChatToDraft,
  sideChatAddress,
  sideChatQuestion,
  sideChatRow,
} from "./side-chat-model";
import { observeSideChatDelivery, sideChatStarts, startSideChat } from "./side-chat-start";
import { useSideChats } from "./side-chats";
import { agentSessionRecordFixture } from "../test-support/agent-session-record-fixture";

const workspace = { workspaceId: "workspace" };
const checkout = testRunnerWorkspace(workspace.workspaceId);
const identity = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId: "parent",
} as const;
const parent: AgentChatRef = {
  ...workspace,
  kind: "task_session",
  taskId: "one",
  role: "build",
  first: handoffNativeSessionOf(identity),
};
const child = agentSessionRecordFixture("child", {
  runtimeKind: "codex",
  workingDirectory: "/repo",
});
const sideChat: SideChat = {
  parent,
  kind: "task_session",
  title: "A question",
  records: [child],
  id: "side",
  used: true,
  readOnly: false,
};
const ref = { ...identity, ...workspace, externalSessionId: "child" };
const target = {
  ...ref,
  sessionScope: {
    kind: "workflow",
    workspaceId: workspace.workspaceId,
    taskId: "one",
    role: "build",
  },
} as const;
const draft = (text: string) => ({ segments: [createTextSegment(text)] });

describe("Side chat inventory", () => {
  test("keeps newer ownership changes and removals during the initial read", async () => {
    const result = Promise.withResolvers<SideChat[]>();
    const list = mock((_workspace: { workspaceId: string }) => result.promise);
    const { queryClient } = createTestClientConnection({ client: { sideChatsList: list } });
    const options = sideChatInventoryOptions(workspace);
    const read = queryClient.fetchQuery(options);
    const change = { type: "side_chat_record_changed", ...checkout } as const;
    updateSideChat(queryClient, { ...change, id: "other", record: null });
    updateSideChat(queryClient, { ...change, id: sideChat.id, record: sideChat });
    result.resolve([
      { ...sideChat, id: "other" },
      { ...sideChat, used: false },
    ]);
    await read;
    await queryClient.fetchQuery(options);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith(workspace);
    expect(cachedSideChats(queryClient, workspace)).toEqual([sideChat]);
  });

  test("keeps both handoff members available to history and out of role summaries", () => {
    const next = {
      ...child,
      externalSessionId: "destination",
      runtimeKind: "claude",
      runtimeProfileId: "claude",
      lastActivityAt: 42,
    } satisfies AgentSessionRecord;
    const chat = {
      ...sideChat,
      records: [
        next,
        {
          ...child,
          handoff: {
            links: [
              {
                runnerId: TEST_RUNNER_ID,
                from: handoffNativeSessionOf(child),
                to: handoffNativeSessionOf(next),
                firstMessageId: "m1",
                partialHistory: false,
              },
            ],
          },
        },
      ],
    };
    const store = createAgentSessionsStore(workspace.workspaceId);
    store.setSessionCollection((current) =>
      applySideChatRecords(current, [chat], workspace.workspaceId),
    );
    expect(store.getActivitySnapshot().sessions).toEqual([]);
    expect(store.getSessionSnapshot(child)?.sideChatId).toBe(chat.id);
    expect(store.getSessionSnapshot(next)?.sideChatId).toBe(chat.id);
    const row = sideChatRow(chat, undefined);
    expect(row).toMatchObject({
      links: [
        {
          runnerId: TEST_RUNNER_ID,
          from: handoffNativeSessionOf(child),
          to: handoffNativeSessionOf(next),
        },
      ],
      runtimeKind: "claude",
      runtimeProfileId: "claude",
      lastActivityAt: 42,
    });
    expect(sideChatAddress(chat)).toMatchObject({ externalSessionId: "destination" });
    expect(sideChatDraftScope(row)).toEqual({ identity: ref, taskId: parent.taskId });
    store.setSessionCollection((current) =>
      applySideChatRecords(current, [], workspace.workspaceId, "other"),
    );
    expect(store.getSessionSnapshot(next)?.sideChatId).toBe(chat.id);
    store.setSessionCollection((current) =>
      applySideChatRecords(current, [], workspace.workspaceId, chat.id),
    );
    expect(store.listSessionSnapshots()).toEqual([]);
  });

  test("adds a workspace side chat reference to its parent draft", async () => {
    const { drafts } = createTestClientConnection({ scheduleTask: () => () => {} });
    const chat: SideChat = {
      kind: "workspace_session",
      parent: { ...workspace, kind: "workspace_session", sessionId: "parent" },
      record: workspaceSessionRecord("child"),
      id: "child",
      used: true,
      readOnly: false,
    };
    await addSideChatToDraft(chat, drafts.chat);
    const parentDraft = createWorkspaceSessionChatDraftPersistence(
      drafts.chat,
      workspace.workspaceId,
      "parent",
    );
    expect(parentDraft.hydrate().segments).toContainEqual(
      expect.objectContaining({ kind: "session_mention", session: sideChatAddress(chat) }),
    );
  });

  test("appends a saved session chip without replacing the current parent text", async () => {
    const { drafts } = createTestClientConnection({ scheduleTask: () => () => {} });
    const persistence = createAgentStudioChatDraftPersistence({
      drafts: drafts.chat,
      workspaceId: workspace.workspaceId,
      taskId: "one",
      session: identity,
    })!;
    persistence.set(draft("My draft"));
    const changed = mock(() => {});
    persistence.subscribeExternalChange!(changed);
    await addSideChatToDraft(sideChat, drafts.chat);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(persistence.hydrate().segments).toMatchObject([
      { text: "My draft" },
      { kind: "session_mention", session: sideChatAddress(sideChat), label: sideChat.title },
      { text: "" },
    ]);
  });
});

describe("/side", () => {
  const snapshot = {
    type: "snapshot" as const,
    isConnectionSnapshot: true,
    ...checkout,
    sessions: [],
    messageQueues: [],
  };
  const uncertainQueue = (submissionId: string): AgentMessageQueueSnapshot => ({
    target,
    pause: null,
    revision: 1,
    entries: [
      {
        state: "acceptance_unknown",
        submissionId,
        queuedAt: child.startedAt,
        parts: [{ kind: "text", text: "question" }],
      },
    ],
  });

  test("only strips a leading typed or selected command", () => {
    const command = createSlashCommandSegment({
      id: "system:side",
      trigger: "side",
      title: "Side chat",
      source: "system",
      hints: ["<question>"],
    });
    expect(
      sideChatQuestion({ segments: [createTextSegment(), command, createTextSegment("  Ask me")] })
        ?.segments,
    ).toMatchObject([{ text: "Ask me" }]);
    expect(sideChatQuestion(draft(" /SIDE\nquestion"))?.segments).toMatchObject([
      { text: "question" },
    ]);
    expect(sideChatQuestion(draft("/sideways"))).toBeNull();
    expect(sideChatQuestion(draft("Explain /side"))).toBeNull();
  });

  test("opens an empty child without sending a question and clears the submitted command", async () => {
    const start = mock(async (_input: SideChatStart) => ({
      sideChat: { ...sideChat, used: false },
      delivery: null,
    }));
    const connection = createTestClientConnection({ client: { sideChatStart: start } });
    const confirm = mock(() => {});
    const open = mock(() => {});
    await startSideChat({
      connection,
      parent,
      expectedActive: identity,
      open,
      draft: sideChatQuestion(draft("/side"))!,
      confirm,
    });
    expect(sideChatStartSchema.parse(start.mock.calls[0]![0])).toEqual({
      sideChatId: expect.any(String),
      parent,
      expectedActive: parent.first,
    });
    expect(open).toHaveBeenCalledWith({ ...sideChat, used: false });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sideChatStarts(connection).getState().size).toBe(0);
  });

  test("keeps a child with uncertain delivery available for recovery until dismissed", async () => {
    const chat = { ...sideChat, used: false };
    const queues = createAgentMessageQueuesStore();
    const discard = mock(async () => undefined);
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: () => true,
        client: {
          sideChatsList: async () => [chat],
          sideChatDiscardUnused: discard,
        },
      }),
    });
    await connection.queryClient.fetchQuery(runnersListQueryOptions());
    await connection.queryClient.fetchQuery(sideChatInventoryOptions(workspace));
    const wrapper = ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>
        <AgentMessageQueuesContext value={queues}>{children}</AgentMessageQueuesContext>
      </ClientConnectionProvider>
    );
    const { result, unmount } = renderHook(
      () =>
        useSideChats({
          parent,
          identity,
          hasMessages: true,
          readOnly: false,
          onOpen: () => {},
        }),
      { wrapper },
    );
    expect(result.current.rows).toHaveLength(0);
    act(() => queues.apply(uncertainQueue("question")));
    expect(result.current.rows[0]?.sideChat).toEqual(chat);
    expect(result.current.blockedReason).toContain("pending");
    await result.current.discard(chat);
    expect(discard).not.toHaveBeenCalled();
    act(() => queues.apply({ target, pause: null, revision: 2, entries: [] }));
    expect(result.current.rows).toHaveLength(0);
    expect(result.current.blockedReason).toBeNull();
    await result.current.discard(chat);
    expect(discard).toHaveBeenCalledWith({ ...workspace, id: chat.id });
    unmount();
  });

  test.each(["accepted", "dismissed"] as const)(
    "keeps the start guard until the command returns when delivery is already %s",
    async (outcome) => {
      const open = mock(() => {});
      const confirm = mock(() => {});
      const queues = createAgentMessageQueuesStore();
      const connection = createTestClientConnection({
        client: {
          sideChatStart: async ({ question }) => {
            const submissionId = question!.submissionId;
            const queue = uncertainQueue(submissionId);
            observeSideChatDelivery(connection, { type: "message_queue_updated", queue });
            queues.apply(queue);
            if (outcome === "accepted") {
              observeSideChatDelivery(connection, {
                type: "submission_acknowledged",
                acknowledgement: { kind: "message", submissionId, messageId: "m1", ref },
              });
            }
            observeSideChatDelivery(connection, snapshot);
            queues.replaceWorkspace(checkout, []);
            expect(sideChatStarts(connection).getState().size).toBe(1);
            expect(confirm).not.toHaveBeenCalled();
            expect(open).not.toHaveBeenCalled();
            return { sideChat, delivery: { kind: "queued", queue } };
          },
        },
      });
      await startSideChat({
        connection,
        parent,
        expectedActive: identity,
        open,
        draft: draft("question"),
        confirm,
        queues,
      });
      expect(open).toHaveBeenCalledTimes(1);
      expect(confirm).toHaveBeenCalledTimes(outcome === "accepted" ? 1 : 0);
      expect(sideChatStarts(connection).getState().size).toBe(0);
      expect(queues.getQueue(ref)).toBeNull();
    },
  );

  async function lostStart(empty = false) {
    const inventory = Promise.withResolvers<SideChat[]>();
    const list = mock(() => inventory.promise);
    const lost = new RemoteConnectionError({
      code: "outcome_unknown",
      message: "The result of side_chat_start was lost.",
      nextAction: "Reconnect.",
    });
    const start = mock(async (_input: SideChatStart) => {
      throw lost;
    });
    const connection = createTestClientConnection({
      client: { sideChatStart: start, sideChatsList: list },
    });
    const open = mock(() => {});
    const confirm = mock(() => {});
    await expect(
      startSideChat({
        connection,
        parent,
        expectedActive: identity,
        open,
        draft: empty ? undefined : draft("question"),
        confirm,
      }),
    ).rejects.toThrow(lost);
    const { question, sideChatId } = start.mock.calls[0]![0];
    const submitted = { ...sideChat, id: sideChatId!, used: !empty };
    const submissionId = question?.submissionId ?? "none";
    const acknowledge = () =>
      observeSideChatDelivery(connection, {
        ...snapshot,
        submissionAcknowledgements: [{ kind: "message", submissionId, messageId: "m1", ref }],
      });
    const read = connection.queryClient.fetchQuery(sideChatInventoryOptions(workspace));
    const finishInventory = async (chat: SideChat | null = submitted) => {
      inventory.resolve(chat ? [chat] : []);
      await read;
    };
    return {
      connection,
      submissionId,
      submitted,
      acknowledge,
      open,
      confirm,
      finishInventory,
      start,
      list,
    };
  }

  test("a snapshot from another runner or workspace cannot settle a lost start", async () => {
    const h = await lostStart();
    await h.finishInventory();
    const otherRunner = "00000000-0000-4000-8000-000000000002";
    observeSideChatDelivery(h.connection, { ...snapshot, runnerId: otherRunner });
    observeSideChatDelivery(h.connection, { ...snapshot, workspaceId: "other" });
    observeSideChatDelivery(h.connection, {
      type: "submission_acknowledged",
      acknowledgement: {
        kind: "message",
        submissionId: h.submissionId,
        messageId: "m1",
        ref: { ...ref, runnerId: otherRunner },
      },
    });
    expect(sideChatStarts(h.connection).getState().size).toBe(1);
    expect(h.open).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
    h.acknowledge();
    expect(h.open).toHaveBeenCalledWith(h.submitted);
  });

  test("a reconnect snapshot without a receipt or queue unlocks a lost start and keeps the draft", async () => {
    const h = await lostStart();
    expect(sideChatStarts(h.connection).getState().size).toBe(1);
    observeSideChatDelivery(h.connection, snapshot);
    expect(sideChatStarts(h.connection).getState().size).toBe(1);
    await h.finishInventory(null);
    expect(sideChatStarts(h.connection).getState().size).toBe(0);
    expect(h.open).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
  });

  test.each(["acknowledgement", "inventory"])(
    "opens an accepted child once when %s arrives first on reconnect",
    async (first) => {
      const h = await lostStart();
      if (first === "acknowledgement") {
        h.acknowledge();
        expect(sideChatStarts(h.connection).getState().size).toBe(1);
        expect(h.confirm).not.toHaveBeenCalled();
        expect(h.open).not.toHaveBeenCalled();
        await h.finishInventory();
      } else {
        await h.finishInventory();
        expect(h.open).not.toHaveBeenCalled();
        h.acknowledge();
      }
      expect(h.open).toHaveBeenCalledWith(h.submitted);
      h.acknowledge();
      updateSideChat(h.connection.queryClient, {
        ...workspace,
        id: h.submitted.id,
        record: h.submitted,
      });
      expect(h.open).toHaveBeenCalledTimes(1);
      expect(h.confirm).toHaveBeenCalledTimes(1);
      expect(sideChatStarts(h.connection).getState().size).toBe(0);
      expect(h.start).toHaveBeenCalledTimes(1);
      expect(h.list).toHaveBeenCalledTimes(1);
    },
  );

  test.each([true, false])(
    "recovers a queued child unless dismissed before inventory, dismissed=%s",
    async (dismissed) => {
      const h = await lostStart();
      observeSideChatDelivery(h.connection, {
        ...snapshot,
        messageQueues: [uncertainQueue(h.submissionId)],
      });
      if (dismissed)
        observeSideChatDelivery(h.connection, {
          type: "message_queue_updated",
          queue: { target, pause: null, revision: 2, entries: [] },
        });
      await h.finishInventory({ ...h.submitted, used: false });
      expect(h.open).toHaveBeenCalledTimes(dismissed ? 0 : 1);
      expect(h.confirm).not.toHaveBeenCalled();
      expect(sideChatStarts(h.connection).getState().size).toBe(dismissed ? 0 : 1);
      if (!dismissed) {
        h.acknowledge();
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.open).toHaveBeenCalledTimes(1);
      }
    },
  );

  test.each(["inventory", "snapshot"])(
    "reopens a saved empty child by ID when %s arrives first",
    async (first) => {
      const h = await lostStart(true);
      await expect(
        startSideChat({ connection: h.connection, parent, expectedActive: identity, open: h.open }),
      ).rejects.toThrow("already starting");
      if (first === "inventory") await h.finishInventory();
      else observeSideChatDelivery(h.connection, snapshot);
      expect(h.open).not.toHaveBeenCalled();
      if (first === "inventory") observeSideChatDelivery(h.connection, snapshot);
      else await h.finishInventory();
      expect(h.open).toHaveBeenCalledWith(h.submitted);
      expect(h.start).toHaveBeenCalledTimes(1);
      expect(sideChatStarts(h.connection).getState().size).toBe(0);
    },
  );

  test("a receipt cannot open another child with the same native ID", async () => {
    const h = await lostStart();
    h.acknowledge();
    await h.finishInventory(sideChat);
    expect(h.open).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
    updateSideChat(h.connection.queryClient, {
      ...workspace,
      id: h.submitted.id,
      record: h.submitted,
    });
    expect(h.open).toHaveBeenCalledWith(h.submitted);
  });

  test.each(["accepted", "dismissed", "read"] as const)(
    "holds only this parent until queued delivery is %s",
    async (outcome) => {
      const start = mock(async ({ question }: SideChatStart) => ({
        sideChat: { ...sideChat, used: false },
        delivery: {
          kind: "acknowledged" as const,
          submissionId: question!.submissionId,
          outcome: "uncertain" as const,
        },
      }));
      const connection = createTestClientConnection({ client: { sideChatStart: start } });
      const confirmed = mock(() => {});
      const open = mock(() => {});
      await startSideChat({
        connection,
        parent,
        expectedActive: identity,
        open,
        draft: draft("question"),
        confirm: confirmed,
      });
      expect(open).toHaveBeenCalledTimes(1);
      expect(confirmed).not.toHaveBeenCalled();
      await expect(
        startSideChat({ connection, parent, expectedActive: identity, open }),
      ).rejects.toThrow("already starting");
      const submissionId = start.mock.calls[0]![0].question!.submissionId;
      const ack = { kind: "message" as const, submissionId, messageId: "m1", ref };
      observeSideChatDelivery(connection, {
        type: "submission_acknowledged",
        acknowledgement: { ...ack, ref: { ...ref, externalSessionId: "other" } },
      });
      expect(confirmed).not.toHaveBeenCalled();
      if (outcome === "read") {
        const event = {
          type: "user_message" as const,
          externalSessionId: ref.externalSessionId,
          sessionRef: ref,
          messageId: ack.messageId,
          message: "question",
          parts: [],
          timestamp: child.startedAt,
        };
        observeSideChatDelivery(connection, {
          type: "transcript_event",
          event: { ...event, state: "pending" },
        });
        expect(confirmed).not.toHaveBeenCalled();
        expect(sideChatStarts(connection).getState().size).toBe(1);
        observeSideChatDelivery(connection, {
          type: "transcript_event",
          event: { ...event, state: "read", submissionId },
        });
      } else if (outcome === "accepted") {
        observeSideChatDelivery(connection, {
          type: "snapshot",
          ...checkout,
          sessions: [],
          messageQueues: [],
          submissionAcknowledgements: [ack],
        });
      } else {
        observeSideChatDelivery(connection, {
          type: "message_queue_updated",
          queue: { target, entries: [], pause: null, revision: 2 },
        });
      }
      expect(confirmed).toHaveBeenCalledTimes(outcome === "dismissed" ? 0 : 1);
      expect(sideChatStarts(connection).getState().size).toBe(0);
    },
  );

  test.each([true, false])(
    "intercepts Steer before sending to a waiting parent, host support %s",
    async (supported) => {
      const start = mock(async (_input: SideChatStart) => {
        throw new Error("Fork failed.");
      });
      const list = mock(async () => []);
      const connection = createTestClientConnection({
        host: createTestHostConnection({
          hasCapability: () => supported,
          client: { sideChatStart: start, sideChatsList: list },
        }),
      });
      await connection.queryClient.fetchQuery(runnersListQueryOptions());
      if (supported) await connection.queryClient.fetchQuery(sideChatInventoryOptions(workspace));
      const onSend = mock(async () => true);
      const reportError = mock(() => {});
      const wrapper = ({ children }: PropsWithChildren) => (
        <ClientConnectionProvider connection={connection}>
          <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
            {children}
          </HostRuntimeStatusContext>
        </ClientConnectionProvider>
      );
      const submitted = draft("/side question");
      const draftPersistence = createMemoryDraftPersistence();
      const { result, unmount } = renderHook(
        () => {
          const sideChats = useSideChats({
            parent,
            identity,
            hasMessages: true,
            readOnly: false,
            onOpen: () => {},
          });
          const { slashCommands } = useChatComposerSlashCommands({
            sideChats,
            goalsAvailable: false,
            loadRuntimeCatalog: async () => {
              throw new Error("No catalog");
            },
            runtimeSupportsSlashCommands: false,
            reusablePrompts: [],
            promptInputRuntime: {
              state: "available",
              scope: "session",
              runtimeRef: {
                ...checkout,
                runtimeKind: "antigravity",
                workingDirectory: "/repo",
              },
            },
          });
          const draftState = useAgentChatComposerDraftState({
            scope: { key: "session", persistence: draftPersistence },
            visibility: { isHidden: () => false, subscribe: () => () => {} },
          });
          const submit = useAgentChatComposerSubmit({
            sideChats,
            draftState,
            draftRef: { current: draftState.draft },
            settingsReady: true,
            sendInputBlocked: true,
            defaultSendDisabled: true,
            model: {
              isSessionWorking: true,
              onSend,
              draftScope: { key: "session" },
              steerBlockedReason: "waiting",
              typedGoalIsCommand: false,
              runningTurnModel: null,
            },
            onDraftReplaced: () => {},
            reportError,
          });
          return { draftState, submit, slashCommands };
        },
        { wrapper },
      );
      act(() => result.current.draftState.commitDraft(submitted));
      await act(() => result.current.submit("steer"));
      expect(list).toHaveBeenCalledTimes(supported ? 1 : 0);
      expect(result.current.slashCommands.map(({ trigger }) => trigger)).toEqual(
        supported ? ["side"] : [],
      );
      expect(onSend).not.toHaveBeenCalled();
      expect(start).toHaveBeenCalledTimes(supported ? 1 : 0);
      if (supported)
        expect(start.mock.calls[0]![0].question?.parts).toEqual([
          { kind: "text", text: "question" },
        ]);
      expect(result.current.draftState.draft).toEqual(submitted);
      expect(reportError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: supported ? "Fork failed." : "This host does not support side chats.",
        }),
      );
      unmount();
    },
  );
});
