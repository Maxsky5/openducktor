import { describe, expect, test } from "bun:test";
import { createElement, createRef, type ReactElement } from "react";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { QueryProvider } from "@/test-utils/query-provider";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import { AgentChatSurface } from "./agent-chat";
import {
  buildEmptyTranscript,
  buildModelSelection,
  buildSessionTranscript,
  buildTodoItem,
  completeThreadModel,
} from "./agent-chat-test-fixtures";
import { buildSession } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";

const renderToStaticMarkup = (element: ReactElement): string =>
  renderMarkup(createElement(QueryProvider, null, element));

const buildModel = () => ({
  chatSettings: createChatSettingsFixture(),
  thread: completeThreadModel({
    transcript: buildSessionTranscript(
      buildSession({
        status: "running" as const,
      }),
    ),
    isSessionWorking: true,
    isInteractionEnabled: true,
    emptyState: {
      title: "Send a message to start a new session automatically.",
    },
    isStarting: false,
    isSending: false,
    canSubmitQuestionAnswers: true,
    isSubmittingQuestionByRequestId: {},
    canReplyToApprovals: true,
    isSubmittingApprovalByRequestId: {},
    approvalReplyErrorByRequestId: {},
    onSubmitQuestionAnswers: async () => {},
    onReplyApproval: async () => {},
    sessionAuxiliaryError: null,
    todoPanelCollapsed: false,
    onToggleTodoPanel: () => {},
    messagesContainerRef: createRef<HTMLDivElement>(),
    scrollToBottomOnSendRef: { current: null } satisfies { current: (() => void) | null },
  }),
  composer: {
    displayedSessionKey: "session-1",
    isInteractionEnabled: true,
    isReadOnly: false,
    readOnlyReason: null,
    citationOwnerKey: null,
    commentOwnerKey: null,
    busySendBlockedReason: null,
    steerBlockedReason: null,
    typedGoalIsCommand: false,
    runningTurnModel: null,
    messageQueue: null,
    goalRow: null,
    goalRowScope: null,
    backgroundTasks: null,
    draftScope: {
      key: "draft-1",
      persistence: null,
    },
    onSend: async () => true,
    isSending: false,
    isStarting: false,
    isSessionWorking: false,
    isWaitingInput: false,
    selectedModelSelection: buildModelSelection(),
    speed: null,
    isSelectionCatalogLoading: false,
    supportsAttachments: true,
    supportsSlashCommands: true,
    supportsFileSearch: true,
    supportsSkillReferences: false,
    supportsSubagentReferences: false,
    slashCommandCatalog: { commands: [] },
    slashCommands: [],
    slashCommandsError: null,
    isSlashCommandsLoading: false,
    isMcpPromptsLoading: false,
    skillCatalog: null,
    skills: [],
    skillsError: null,
    isSkillsLoading: false,
    subagentCatalog: null,
    subagents: [],
    subagentsError: null,
    isSubagentsLoading: false,
    retrySlashCommands: null,
    retrySkills: null,
    retrySubagents: null,
    onCatalogMenuOpen: () => {},
    searchFiles: async () => [],
    pullRequestSource: null,
    sessionMentionScope: null,
    agentOptions: [{ value: "Hephaestus (Deep Agent)", label: "Hephaestus (Deep Agent)" }],
    modelPicker: {
      runtimes: [],
      value: { runtimeKind: "opencode" as const, providerId: "openai", modelId: "gpt-5" },
      selectionPolicy: { kind: "editable" as const },
      favoriteState: {
        favorites: [],
        isLoading: false,
        readError: null,
        isMutationPending: false,
        mutationError: null,
        canMutate: true,
        toggleFavorite: () => {},
        retryRead: () => {},
        retryMutation: () => {},
      },
      onValueChange: () => {},
      onOpenChange: () => {},
    },
    variantOptions: [{ value: "high", label: "high" }],
    onSelectAgent: () => {},
    onSelectVariant: () => {},
    contextUsage: null,
    canStopSession: false,
    isResumingSession: false,
    onStopSession: () => {},
    composerFormRef: createRef<HTMLFormElement>(),
    composerEditorRef: createRef<HTMLDivElement>(),
    onComposerEditorInput: () => {},
    scrollToBottomOnSendRef: { current: null } satisfies { current: (() => void) | null },
  },
});

describe("AgentChatSurface", () => {
  test("renders thread and composer sections", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: buildModel(),
      }),
    );

    expect(html).toContain("Initial response");
    expect(html).toContain("Send message");
  });

  test("renders optional header slot", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        header: createElement("div", null, "Header slot"),
        model: buildModel(),
      }),
    );

    expect(html).toContain("Header slot");
  });

  test("hides the composer when the surface has no composer model", () => {
    const interactiveModel = buildModel();
    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: {
          chatSettings: interactiveModel.chatSettings,
          thread: {
            ...interactiveModel.thread,
            isInteractionEnabled: false,
            canSubmitQuestionAnswers: false,
            canReplyToApprovals: false,
          },
        },
      }),
    );

    expect(html).toContain("Initial response");
    expect(html).not.toContain("Send message");
  });

  test("renders the caller empty state when only transcript routing metadata remains", () => {
    const model = buildModel();
    const { transcript, ...threadFields } = model.thread;
    expect(transcript.target).not.toBeNull();

    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: {
          ...model,
          thread: completeThreadModel({
            ...threadFields,
            transcript: buildEmptyTranscript({ target: transcript.target }),
          }),
        },
      }),
    );

    expect(html).toContain("Send a message to start a new session automatically.");
    expect(html).toContain("Send message");
  });

  test("renders the todo stack immediately above the composer", () => {
    const model = buildModel();
    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: {
          ...model,
          thread: completeThreadModel({
            ...model.thread,
            transcript: buildSessionTranscript(
              buildSession({
                status: "idle",
              }),
            ),
            todos: [buildTodoItem({ content: "Keep todo anchored", status: "in_progress" })],
            sessionAccentColor: "#123456",
          }),
        },
      }),
    );

    expect(html).toContain("agent-chat-bottom-stack");
    expect(html).toContain("Keep todo anchored");
    expect(html).toContain("border-left-color:#123456");
    expect(html.indexOf("agent-chat-bottom-stack")).toBeLessThan(html.indexOf("<form"));
  });

  test("renders session auxiliary errors in the bottom stack above the composer", () => {
    const model = buildModel();
    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: {
          ...model,
          thread: completeThreadModel({
            ...model.thread,
            transcript: buildSessionTranscript(
              buildSession({
                status: "idle",
              }),
            ),
            todos: [buildTodoItem({ content: "Keep todo anchored", status: "in_progress" })],
            sessionAuxiliaryError: "todos unavailable",
          }),
        },
      }),
    );

    expect(html).toContain("todos unavailable");
    expect(html.indexOf("todos unavailable")).toBeLessThan(html.indexOf("<form"));
  });
});
