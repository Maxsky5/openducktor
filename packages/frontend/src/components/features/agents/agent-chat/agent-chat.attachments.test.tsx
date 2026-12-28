import { QueryProvider } from "@/test-utils/query-provider";
import type { ReactNode } from "react";
import { describe, expect, test } from "bun:test";
import { fireEvent, render as renderView, screen, waitFor } from "@testing-library/react";
import { Activity, createRef } from "react";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import { AgentChatSurface } from "./agent-chat";
import {
  buildModelSelection,
  buildSessionTranscript,
  completeThreadModel,
} from "./agent-chat-test-fixtures";
import { buildSession } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";

const render = (element: ReactNode) => renderView(element, { wrapper: QueryProvider });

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
    emptyState: null,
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
    waitingInputPlaceholder: null,
    selectedModelSelection: buildModelSelection(),
    speed: null,
    selectedModelDescriptor: {
      id: "openai/gpt-5.3-codex",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5.3-codex",
      modelName: "GPT-5.3 Codex",
      variants: ["high"],
      contextWindow: 400_000,
      outputLimit: 128_000,
      attachmentSupport: {
        image: false,
        audio: false,
        video: false,
        pdf: true,
      },
    },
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
    accentColor: undefined,
  },
});

describe("AgentChatSurface attachments", () => {
  test("clears a file drag when its chat hides and accepts the next drag", () => {
    const model = buildModel();
    const chat = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <AgentChatSurface model={model} />
      </Activity>
    );
    const view = render(chat("visible"));
    const transfer = {
      types: ["Files"],
      files: [new File(["pdf"], "brief.pdf", { type: "application/pdf" })],
    };
    try {
      const target = view.getByTestId("agent-chat-drop-target");
      fireEvent.dragEnter(target, { dataTransfer: transfer });
      expect(view.getByText("Drop files to attach them")).toBeTruthy();
      view.rerender(chat("hidden"));
      fireEvent.dragEnd(window);
      view.rerender(chat("visible"));
      expect(view.queryByText("Drop files to attach them")).toBeNull();
      fireEvent.dragEnter(target, { dataTransfer: transfer });
      expect(view.getByText("Drop files to attach them")).toBeTruthy();
      fireEvent.dragLeave(target, { dataTransfer: transfer });
      expect(view.queryByText("Drop files to attach them")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("shows the drag overlay and stages dropped files in the composer", async () => {
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    const { getByTestId } = render(<AgentChatSurface model={buildModel()} />);

    const dropTarget = getByTestId("agent-chat-drop-target");
    fireEvent.dragEnter(dropTarget, {
      dataTransfer: {
        types: ["Files"],
        files: [file],
      },
    });

    await screen.findByText("Drop files to attach them");

    fireEvent.drop(dropTarget, {
      dataTransfer: {
        types: ["Files"],
        files: [file],
      },
    });

    await waitFor(() => {
      expect(screen.queryByText("Drop files to attach them")).toBeNull();
    });
    await screen.findByTitle("brief.pdf");
  });
});
