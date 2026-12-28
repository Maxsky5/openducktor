import { fireEvent } from "@testing-library/react";
import { createElement, createRef, type ComponentProps } from "react";
import { type ChatSettings, DEFAULT_CHAT_SETTINGS } from "@openducktor/contracts";
import { AgentChatComposer as Composer } from "./agent-chat-composer";
import { AgentChatSettingsProvider } from "./agent-chat-settings-context";
import { buildModelSelection } from "./agent-chat-test-fixtures";
import type {
  AgentChatMessageQueueAction,
  AgentChatMessageQueueModel,
} from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { createAgentMessageQueueSnapshot } from "@openducktor/frontend-core/test-support/agent-message-send-fixture";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

export const buildModel = () => ({
  displayedSessionKey: "session-1",
  isInteractionEnabled: true,
  isReadOnly: false,
  readOnlyReason: null,
  citationOwnerKey: null,
  commentOwnerKey: null,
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
  onSend: SHARED_CALLBACKS.onSend,
  isSending: false,
  isStarting: false,
  isSessionWorking: false,
  isWaitingInput: false,
  waitingInputPlaceholder: null,
  selectedModelSelection: buildModelSelection(),
  speed: null,
  selectedModelDescriptor: null,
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
    runnerId: null,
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
  onSelectAgent: SHARED_CALLBACKS.onSelectAgent,
  onSelectVariant: SHARED_CALLBACKS.onSelectVariant,
  accentColor: undefined,
  contextUsage: null,
  canStopSession: false,
  isResumingSession: false,
  onStopSession: SHARED_CALLBACKS.onStopSession,
  composerFormRef: createRef<HTMLFormElement>(),
  composerEditorRef: createRef<HTMLDivElement>(),
  onComposerEditorInput: SHARED_CALLBACKS.onComposerEditorInput,
  scrollToBottomOnSendRef: { current: null } satisfies { current: (() => void) | null },
});

type TestStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

export const createMemoryStorage = (spies?: { getItem?: (key: string) => void }): TestStorage => {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    key: (index) => Array.from(store.keys())[index] ?? null,
    getItem: (key) => {
      spies?.getItem?.(key);
      return store.get(key) ?? null;
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
};

export const getEditorRoot = (container: HTMLElement): HTMLElement => {
  const editorRoot = container.querySelector('[contenteditable="true"]');
  if (!(editorRoot instanceof HTMLElement)) {
    throw new Error("Expected editable composer root");
  }
  return editorRoot;
};

export const attachFile = (container: HTMLElement, file: File): void => {
  const input = container.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error("Expected hidden attachment input");
  fireEvent.change(input, { target: { files: [file] } });
};

export const typeIntoComposer = (container: HTMLElement, value: string): void => {
  const editable = getLastTextSegment(container);
  editable.textContent = value;
  const textNode = editable.firstChild;
  if (textNode) {
    const range = document.createRange();
    range.setStart(textNode, value.length);
    range.collapse(true);
    const selection = globalThis.getSelection?.();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  fireEvent.input(editable);
};

const SHARED_CALLBACKS = {
  onSend: async () => true,
  onSelectAgent: () => {},
  onSelectVariant: () => {},
  onStopSession: () => {},
  onComposerEditorInput: () => {},
};

const getLastTextSegment = (container: HTMLElement): HTMLElement => {
  const textSegments = Array.from(container.querySelectorAll("[data-text-segment-id]"));
  const editable = textSegments.at(-1);
  if (!(editable instanceof HTMLElement)) {
    throw new Error("Expected editable composer text segment");
  }

  return editable;
};

export function AgentChatComposer({
  settings = DEFAULT_CHAT_SETTINGS,
  ...props
}: ComponentProps<typeof Composer> & { settings?: ChatSettings | null }) {
  return createElement(
    AgentChatSettingsProvider,
    { value: settings },
    createElement(Composer, props),
  );
}

const QUEUE_TARGET = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "codex",
  workingDirectory: "/repo",
  externalSessionId: "session-1",
  sessionScope: { kind: "repository", workspaceId: "workspace-1" },
} as const;

/** A working session whose queue holds one queued message, "submission-<text>", per text. */
export const queueModel = (texts: string[], onAction: AgentChatMessageQueueModel["onAction"]) => ({
  ...buildModel(),
  isSessionWorking: true,
  messageQueue: {
    queue: createAgentMessageQueueSnapshot({ target: QUEUE_TARGET, texts }),
    onAction,
    onSaveEdit: async () => {},
  },
});

/** The submission IDs that a queue action mock steered, in call order. */
export const steeredIds = (onAction: { mock: { calls: [AgentChatMessageQueueAction][] } }) =>
  onAction.mock.calls.map(([action]) => (action.kind === "steer" ? action.submissionId : null));
