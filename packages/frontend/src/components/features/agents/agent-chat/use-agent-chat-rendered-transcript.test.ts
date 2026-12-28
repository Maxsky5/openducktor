import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { QueryProvider } from "@/test-utils/query-provider";
import { createElement, createRef, type MutableRefObject, type PropsWithChildren } from "react";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import { AgentChatSettingsProvider } from "./agent-chat-settings-context";
import { presentRegularToolCall } from "./agent-chat-test-fixtures";
import { createToolRunFoldStore } from "./agent-chat-tool-run-folds";

const toolRunFolds = createToolRunFoldStore();
const RUNTIME_PRESENTATION = {
  runtimeKind: "opencode",
  presentToolCall: presentRegularToolCall,
  supportedApprovalReplyOutcomes: null,
  supportsRunningCommandOutput: false,
} as const;
import {
  buildMessage,
  buildSession,
} from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { useAgentChatRenderedTranscript } from "./use-agent-chat-rendered-transcript";

const actEnvironment: typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
} = globalThis;
const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;

beforeEach(() => {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  if (previousActEnvironment === undefined) {
    delete actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    return;
  }
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

const settingsWrapper = ({ children }: PropsWithChildren) =>
  createElement(
    QueryProvider,
    null,
    createElement(
      AgentChatSettingsProvider,
      { value: createChatSettingsFixture({ showThinkingMessages: true }) },
      children,
    ),
  );

describe("getTurnActiveStreamingAssistantMessageId", () => {
  test("rendered transcript assigns the streaming id only to the containing turn", async () => {
    const session = buildSession({
      externalSessionId: "session-rendered-streaming-turn",
      status: "running",
      messages: [
        buildMessage("user", "First question", { id: "user-1" }),
        buildMessage("assistant", "First answer", { id: "assistant-1" }),
        buildMessage("user", "Second question", { id: "user-2" }),
        buildMessage("assistant", "Working", {
          id: "assistant-live",
          meta: { kind: "assistant", isFinal: false },
        }),
      ],
    });
    const displayedSessionKey = agentSessionIdentityKey(session);
    const scrollToBottomOnSendRef: MutableRefObject<(() => void) | null> = { current: null };
    const harness = createHookHarness(
      () =>
        useAgentChatRenderedTranscript({
          transcript: {
            kind: "session",
            session,
            target: session,
            workspaceId: "workspace-1",
            displayedSessionKey,
            shouldResetWindow: false,
            notice: null,
          },
          runtimePresentation: RUNTIME_PRESENTATION,
          messagesContainerRef: createRef<HTMLDivElement>(),
          scrollToBottomOnSendRef,
          toolRunFolds,
        }),
      {},
      { wrapper: settingsWrapper },
    );

    await harness.mount();

    expect(harness.getLatest().renderedTurns).toHaveLength(2);
    expect(harness.getLatest().renderedTurns[0]?.activeStreamingAssistantMessageId).toBeNull();
    expect(harness.getLatest().renderedTurns[1]?.activeStreamingAssistantMessageId).toBe(
      "assistant-live",
    );
    await harness.unmount();
  });

  test("rendered transcript ignores finalized duplicate ids in older turns", async () => {
    const session = buildSession({
      externalSessionId: "session-rendered-streaming-duplicate-id",
      status: "running",
      messages: [
        buildMessage("user", "First question", { id: "user-1" }),
        buildMessage("assistant", "First answer", {
          id: "assistant-live",
          meta: { kind: "assistant", isFinal: true },
        }),
        buildMessage("user", "Second question", { id: "user-2" }),
        buildMessage("assistant", "Working", {
          id: "assistant-live",
          meta: { kind: "assistant", isFinal: false },
        }),
      ],
    });
    const displayedSessionKey = agentSessionIdentityKey(session);
    const scrollToBottomOnSendRef: MutableRefObject<(() => void) | null> = { current: null };
    const harness = createHookHarness(
      () =>
        useAgentChatRenderedTranscript({
          transcript: {
            kind: "session",
            session,
            target: session,
            workspaceId: "workspace-1",
            displayedSessionKey,
            shouldResetWindow: false,
            notice: null,
          },
          runtimePresentation: RUNTIME_PRESENTATION,
          messagesContainerRef: createRef<HTMLDivElement>(),
          scrollToBottomOnSendRef,
          toolRunFolds,
        }),
      {},
      { wrapper: settingsWrapper },
    );

    await harness.mount();

    expect(harness.getLatest().renderedTurns).toHaveLength(2);
    expect(harness.getLatest().renderedTurns[0]?.activeStreamingAssistantMessageId).toBeNull();
    expect(harness.getLatest().renderedTurns[1]?.activeStreamingAssistantMessageId).toBe(
      "assistant-live",
    );
    await harness.unmount();
  });

  test("keeps rendered turns stable across unrelated rerenders of a large running session", async () => {
    const messages = Array.from({ length: 120 }, (_, messageIndex) => {
      const isAssistant = messageIndex % 2 === 1;
      const overrides: Parameters<typeof buildMessage>[2] = {
        id: `message-${messageIndex}`,
      };
      if (isAssistant) {
        overrides.meta = {
          kind: "assistant",
          isFinal: messageIndex < 119,
        };
      }
      return buildMessage(isAssistant ? "assistant" : "user", `Message ${messageIndex}`, overrides);
    });
    const session = buildSession({
      externalSessionId: "session-rendered-large-stability",
      status: "running",
      messages,
    });
    const displayedSessionKey = agentSessionIdentityKey(session);
    const messagesContainerRef = createRef<HTMLDivElement>();
    const scrollToBottomOnSendRef: MutableRefObject<(() => void) | null> = { current: null };
    const harness = createHookHarness(
      (_props: { tick: number }) =>
        useAgentChatRenderedTranscript({
          transcript: {
            kind: "session",
            session,
            target: session,
            workspaceId: "workspace-1",
            displayedSessionKey,
            shouldResetWindow: false,
            notice: null,
          },
          runtimePresentation: RUNTIME_PRESENTATION,
          messagesContainerRef,
          scrollToBottomOnSendRef,
          toolRunFolds,
        }),
      { tick: 0 },
      { wrapper: settingsWrapper },
    );

    await harness.mount();
    await harness.waitFor((state) => state.renderedTurns.length > 0, 2000);
    const initialRenderedTurns = harness.getLatest().renderedTurns;

    await harness.update({ tick: 1 });

    expect(harness.getLatest().renderedTurns).toBe(initialRenderedTurns);
    await harness.unmount();
  });

  test("keeps earlier rendered turn objects stable when a new user turn appends", async () => {
    const firstTurnMessages = [
      buildMessage("user", "First question", { id: "user-1" }),
      buildMessage("assistant", "First answer", {
        id: "assistant-1",
        meta: { kind: "assistant", isFinal: true },
      }),
    ];
    const makeSession = (messages: ReturnType<typeof buildMessage>[], version: number) => ({
      // Preserve message references across updates; buildSession clones its message fixture.
      ...buildSession({
        externalSessionId: "session-turn-stability",
        status: "running",
      }),
      messages: createSessionMessagesState("session-turn-stability", messages, version),
    });
    const messagesContainerRef = createRef<HTMLDivElement>();
    const scrollToBottomOnSendRef: MutableRefObject<(() => void) | null> = { current: null };
    const harness = createHookHarness(
      (props: { session: ReturnType<typeof buildSession> }) =>
        useAgentChatRenderedTranscript({
          transcript: {
            kind: "session",
            session: props.session,
            target: props.session,
            workspaceId: "workspace-1",
            displayedSessionKey: agentSessionIdentityKey(props.session),
            shouldResetWindow: false,
            notice: null,
          },
          runtimePresentation: RUNTIME_PRESENTATION,
          messagesContainerRef,
          scrollToBottomOnSendRef,
          toolRunFolds,
        }),
      { session: makeSession(firstTurnMessages, 1) },
      { wrapper: settingsWrapper },
    );

    await harness.mount();
    const initialFirstTurn = harness.getLatest().renderedTurns[0];
    expect(initialFirstTurn).toBeDefined();

    await harness.update({
      session: makeSession(
        [...firstTurnMessages, buildMessage("user", "Second question", { id: "user-2" })],
        2,
      ),
    });

    expect(harness.getLatest().renderedTurns).toHaveLength(2);
    expect(harness.getLatest().renderedTurns[0]).toBe(initialFirstTurn);
    await harness.unmount();
  });

  test("keeps the earlier messages control until a long earlier page shows its rows", async () => {
    const questions = (page: string, count: number) =>
      Array.from({ length: count }, (_, index) =>
        buildMessage("user", `${page} ${index}`, { id: `${page}-${index}` }),
      );
    const newest = questions("newest", 2);
    const makeSession = (messages: typeof newest, version: number, loadingEarlier: boolean) => ({
      ...buildSession({ externalSessionId: "session-earlier-page", status: "idle" }),
      messages: createSessionMessagesState("session-earlier-page", messages, version),
      historyPagination: {
        hasEarlier: loadingEarlier,
        nextBeforeMessageId: loadingEarlier ? "newest-0" : null,
        loadingEarlier,
        earlierError: null,
      },
    });
    const messagesContainerRef = createRef<HTMLDivElement>();
    const scrollToBottomOnSendRef: MutableRefObject<(() => void) | null> = { current: null };
    const shown: { questions: number; loadingEarlier: boolean | undefined }[] = [];
    const harness = createHookHarness(
      ({ session }: { session: ReturnType<typeof makeSession> }) => {
        const rendered = useAgentChatRenderedTranscript({
          transcript: {
            kind: "session",
            session,
            target: session,
            workspaceId: "workspace-1",
            displayedSessionKey: agentSessionIdentityKey(session),
            shouldResetWindow: false,
            notice: null,
          },
          runtimePresentation: RUNTIME_PRESENTATION,
          messagesContainerRef,
          scrollToBottomOnSendRef,
          toolRunFolds,
        });
        shown.push({
          questions: rendered.userMessageAnchors.length,
          loadingEarlier: rendered.historyPagination?.loadingEarlier,
        });
        return rendered;
      },
      { session: makeSession(newest, 1, true) },
      { wrapper: settingsWrapper },
    );

    await harness.mount();
    // More messages than the transcript adds at once, so their rows show some frames later.
    await harness.update({
      session: makeSession([...questions("earlier", 1200), ...newest], 2, false),
    });
    await harness.waitFor((state) => state.userMessageAnchors.length === 1202);

    expect(harness.getLatest().historyPagination?.loadingEarlier).toBe(false);
    expect(shown).not.toContainEqual({ questions: 2, loadingEarlier: false });
    await harness.unmount();
  });
});
