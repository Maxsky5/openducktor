import { createMemoryDraftPersistence } from "@openducktor/frontend-core/test-support/memory-draft-persistence";
import { fireEvent } from "@testing-library/react";
import { createElement, type ComponentProps } from "react";
import { type ChatSettings, DEFAULT_CHAT_SETTINGS } from "@openducktor/contracts";
import { AgentChatComposer as Composer } from "./agent-chat-composer";
import type { AgentChatComposerModel } from "./agent-chat.types";
import { type ComposerCatalog, EMPTY_COMPOSER_CATALOG } from "./composer-editor/composer-catalog";
import { AgentChatSettingsProvider } from "./agent-chat-settings-context";
import { buildModelSelection } from "./agent-chat-test-fixtures";
import type {
  AgentChatMessageQueueAction,
  AgentChatMessageQueueModel,
} from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { createAgentMessageQueueSnapshot } from "@openducktor/frontend-core/test-support/agent-message-send-fixture";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createFavoriteStateFixture } from "@openducktor/frontend-core/test-support/favorite-state-fixture";

const NOOP = (): void => {};

/** A prompt input whose runtime has files and slash commands, and whose catalogs are empty. */
export const buildComposerCatalog = (overrides: PromptInputOverrides = {}): ComposerCatalog => ({
  ...EMPTY_COMPOSER_CATALOG,
  ...overrides,
  support: {
    ...EMPTY_COMPOSER_CATALOG.support,
    supportsAttachments: true,
    runtimeSupportsSlashCommands: true,
    supportsFileSearch: true,
    ...overrides.support,
  },
  slashCommands: {
    ...EMPTY_COMPOSER_CATALOG.slashCommands,
    supportsSlashCommands: true,
    ...overrides.slashCommands,
  },
  skills: { ...EMPTY_COMPOSER_CATALOG.skills, ...overrides.skills },
  subagents: { ...EMPTY_COMPOSER_CATALOG.subagents, ...overrides.subagents },
});

type PromptInputGroup = "support" | "slashCommands" | "skills" | "subagents";
type PromptInputOverrides = Partial<Omit<ComposerCatalog, PromptInputGroup>> & {
  [Group in PromptInputGroup]?: Partial<ComposerCatalog[Group]>;
};

/** The fields of a composer model that a test sets, by group. */
export type ComposerModelOverrides = Partial<
  Pick<AgentChatComposerModel, "displayedSessionKey" | "draftScope" | "readConversationMessages">
> & {
  activity?: Partial<AgentChatComposerModel["activity"]>;
  delivery?: Partial<AgentChatComposerModel["delivery"]>;
  modelControls?: Partial<AgentChatComposerModel["modelControls"]>;
  promptInput?: PromptInputOverrides | undefined;
};

/** The model with other values in some fields. The other groups keep their identity. */
export const patchModel = (
  model: AgentChatComposerModel,
  { activity, delivery, modelControls, promptInput, ...fields }: ComposerModelOverrides,
): AgentChatComposerModel => ({
  ...model,
  ...fields,
  ...(activity && { activity: { ...model.activity, ...activity } }),
  ...(delivery && { delivery: { ...model.delivery, ...delivery } }),
  ...(modelControls && { modelControls: { ...model.modelControls, ...modelControls } }),
  ...(promptInput && {
    promptInput: {
      ...model.promptInput,
      ...promptInput,
      support: { ...model.promptInput.support, ...promptInput.support },
      slashCommands: { ...model.promptInput.slashCommands, ...promptInput.slashCommands },
      skills: { ...model.promptInput.skills, ...promptInput.skills },
      subagents: { ...model.promptInput.subagents, ...promptInput.subagents },
    },
  }),
});

/** The composer of an idle session, with other values in some fields. */
export const buildModel = (overrides: ComposerModelOverrides = {}): AgentChatComposerModel =>
  patchModel(
    {
      displayedSessionKey: "session-1",
      draftScope: { key: "draft-1", persistence: createMemoryDraftPersistence() },
      promptInput: buildComposerCatalog(),
      modelControls: {
        selectedModelSelection: buildModelSelection(),
        selectedModelDescriptor: null,
        speed: null,
        agentOptions: [{ value: "Hephaestus (Deep Agent)", label: "Hephaestus (Deep Agent)" }],
        variantOptions: [{ value: "high", label: "high" }],
        modelPicker: {
          runnerId: null,
          runtimes: [],
          value: { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
          selectionPolicy: { kind: "editable" },
          favoriteState: createFavoriteStateFixture(),
          onValueChange: NOOP,
          onOpenChange: NOOP,
        },
        onSelectAgent: NOOP,
        onSelectVariant: NOOP,
      },
      activity: {
        isInteractionEnabled: true,
        isReadOnly: false,
        readOnlyReason: null,
        isStarting: false,
        isSessionWorking: false,
        isWaitingInput: false,
        waitingInputPlaceholder: null,
        isResumingSession: false,
        canStopSession: false,
        onStopSession: NOOP,
        goalRow: null,
        goalRowScope: null,
        backgroundTasks: null,
        contextUsage: null,
      },
      delivery: {
        messageQueue: null,
        steerBlockedReason: null,
        runningTurnModel: null,
        typedGoalIsCommand: false,
        onSend: async () => true,
        citationOwnerKey: null,
        commentOwnerKey: null,
      },
    },
    overrides,
  );

export const attachFile = (container: HTMLElement, file: File): void => {
  const input = container.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error("Expected hidden attachment input");
  fireEvent.change(input, { target: { files: [file] } });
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
export const queueModel = (texts: string[], onAction: AgentChatMessageQueueModel["onAction"]) =>
  buildModel({
    activity: { isSessionWorking: true },
    delivery: {
      messageQueue: {
        queue: createAgentMessageQueueSnapshot({ target: QUEUE_TARGET, texts }),
        onAction,
        onSaveEdit: async () => {},
      },
    },
  });

/** The submission IDs that a queue action mock steered, in call order. */
export const steeredIds = (onAction: { mock: { calls: [AgentChatMessageQueueAction][] } }) =>
  onAction.mock.calls.map(([action]) => (action.kind === "steer" ? action.submissionId : null));
