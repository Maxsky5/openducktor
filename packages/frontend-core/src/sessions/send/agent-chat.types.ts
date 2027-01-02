import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import type {
  AgentMessageQueueAction,
  AgentMessageQueueSnapshot,
  AgentMessageSubmitMode,
  AgentSessionUsageLimit,
  OdtToolName,
  RuntimeApprovalReplyOutcome,
  RuntimeKind,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import type {
  AgentChatComposerAttachment,
  OutgoingComposerDraft,
} from "../../drafts/agent-chat-composer-draft";
import type {
  ModelPickerFavoriteState,
  ModelPickerRuntime,
  ModelPickerSelectionPolicy,
  ModelPickerValue,
} from "../model-selection/model-picker-model";
import type { AgentChatSendResult } from "./agent-chat-send-result";

export type AgentChatEmptyStateModel = {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
};

export type AgentChatTranscriptNoticeAction = {
  label: string;
  onAction: () => void;
  disabled?: boolean;
  isPending?: boolean;
};

export type AgentChatTranscriptNotice = {
  kind:
    | "runtime_waiting"
    | "session_loading"
    | "session_failed"
    | "session_history_warning"
    | "runtime_blocked"
    | "catalog_warning";
  severity: "loading" | "error";
  title: string;
  description: string;
  details?: Array<{ label: string; value: string }>;
  action?: AgentChatTranscriptNoticeAction;
};

export type AgentChatTaskToolName = "create_task" | "search_tasks" | "update_task";

export type AgentChatToolCallPresentation =
  | { kind: "regular"; displayName: string }
  /** `odtTool` is the ODT tool of the call, or null for a workflow tool of a runtime. */
  | { kind: "workflow"; displayName: string; odtTool: OdtToolName | null }
  | { kind: "artifact"; displayName: string; operation: "set" | "delete" }
  | { kind: "task"; displayName: string; taskTool: AgentChatTaskToolName }
  /** A call that creates or changes a Routine. Its result shows a card. */
  | { kind: "routine"; displayName: string }
  /** An `odt_browser_*` call. `action` is the browser action, such as `click`. */
  | { kind: "browser"; displayName: string; action: string };

export type AgentChatRuntimePresentation = {
  runtimeKind: RuntimeKind | null;
  presentToolCall: (toolName: string, displayLabel?: string) => AgentChatToolCallPresentation;
  supportedApprovalReplyOutcomes: readonly RuntimeApprovalReplyOutcome[] | null;
  /** The runtime sends the output of a shell command while the command runs. */
  supportsRunningCommandOutput: boolean;
};

export type AgentChatInterruptedTurnResumeModel = {
  isPending: boolean;
  error: string | null;
  onResume: () => void;
  usageLimit?: AgentSessionUsageLimit | undefined;
  /** The host-planned resume of the latest usage-limit stop. */
  autoResume?: import("@openducktor/contracts").UsageLimitAutoResume | undefined;
  /** Cancels the planned resume of one stop of the session. */
  onCancelAutoResume: (stopId: string) => Promise<void>;
};

export type AgentChatPendingSendAttachment = Pick<
  AgentChatComposerAttachment,
  "kind" | "mime" | "name"
>;

export type AgentChatPendingSendGroupKey = "review_comments" | "browser_annotations" | "citations";

/** Items, such as review comments, that the next regular message carries after the user text. */
export type AgentChatPendingSendGroup = {
  key: AgentChatPendingSendGroupKey;
  count: number;
  accessibleLabel: string;
  /** A save problem. Send stays available. */
  warning?: string;
  /** Files that the next message adds. Send checks them like composer attachments. */
  attachments?: {
    items: AgentChatPendingSendAttachment[];
    /** Tells the user how to send the items without these files. */
    removalHint: string;
  };
};

export type AgentChatModelPicker = {
  /** The runner of the session, or of the draft. */
  runnerId: string | null;
  runtimes: ModelPickerRuntime[];
  value: ModelPickerValue | null;
  selectionPolicy: ModelPickerSelectionPolicy;
  favoriteState: ModelPickerFavoriteState;
  onValueChange: (value: ModelPickerValue) => void;
  onOpenChange: (open: boolean) => void;
};

/** Queue actions that need no new content. A save carries an edited draft instead. */
export type AgentChatMessageQueueAction = Exclude<AgentMessageQueueAction, { kind: "save_edit" }>;

export type AgentChatMessageQueueModel = {
  queue: AgentMessageQueueSnapshot | null;
  onAction: (action: AgentChatMessageQueueAction) => Promise<void>;
  /** `editId` names the edit that the host reserved, so a stale Save cannot end a newer edit. */
  onSaveEdit: (
    edit: { readonly submissionId: string; readonly editId: string },
    draft: OutgoingComposerDraft,
  ) => Promise<void>;
};

/** The send state and actions that a chat composer reads. */
export type AgentChatSend = {
  /** The first message of a chat whose session starts, until its transcript shows it. */
  pendingFirstMessage: AgentChatComposerDraft | null;
  handoff?: ReturnType<typeof import("./runtime-handoff").useRuntimeHandoff> | undefined;
  messageQueue: AgentChatMessageQueueModel | null;
  /** Why the session cannot steer the running turn now, or null when it can. */
  steerBlockedReason: string | null;
  runningTurnModel: AgentModelCatalog["models"][number] | null;
  canSend?: boolean;
  /** True when the composer sends a typed `/goal` as the command. When false, it sends the text. */
  typedGoalIsCommand: boolean;
  /** Sends the draft as it is. The composer submit turns a typed `/goal` into the command first. */
  onSend: (
    draft: OutgoingComposerDraft,
    mode: AgentMessageSubmitMode,
  ) => Promise<AgentChatSendResult>;
};
