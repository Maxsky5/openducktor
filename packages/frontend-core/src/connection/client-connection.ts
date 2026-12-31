import type { SettingsSnapshot } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import type { QueryClient } from "@tanstack/react-query";
import type { ChatCitationStoreApi } from "../citations/chat-citation-store";
import type { AgentChatDraftStore } from "../drafts/agent-chat-draft-store";
import type { QueuedMessageEditDrafts } from "../drafts/agent-chat-queued-message-drafts";
import type { InlineCommentDraftStoreApi } from "../drafts/inline-comment-draft-store";
import type { NewWorkspaceSessionDraftStore } from "../drafts/new-workspace-session-draft-store";
import type { BackgroundOperationStore } from "../operations/background-operation-store";
import type { ClientFeedback } from "../platform/client-feedback";
import type { ClientStorage } from "../platform/client-storage";
import type { AttachmentStager } from "../platform/device-file";
import type { ChatStarts } from "../sessions/startup/chat-starts";
import type { StartupAttemptStore } from "../sessions/startup/startup-attempt-store";
import type { TaskEditorDrafts } from "../tasks/create/task-editor-drafts";
import type { HostConnection } from "./host-connection";
import type { createRunnerChanges } from "./runner-changes";
import type { createRunnerSelection } from "./runner-selection";

/** Drafts that belong to one host connection. Repository paths alone never identify a host. */
type ClientDrafts = {
  readonly taskEditors: TaskEditorDrafts;
  readonly settings: {
    retained: {
      /** The runner of the runtime or shared file edits. Other edits belong to no runner. */
      runnerId?: string | null;
      baseline: SettingsSnapshot;
      draft: SettingsSnapshot;
    } | null;
  };
  readonly chat: AgentChatDraftStore;
  readonly newWorkspaceSessions: NewWorkspaceSessionDraftStore;
  readonly inlineComments: InlineCommentDraftStoreApi;
  readonly citations: ChatCitationStoreApi;
  readonly queuedMessageEdits: QueuedMessageEditDrafts;
};

/**
 * The client state and lifetime of one host connection. React effects under
 * `ClientConnectionProvider` own the event subscriptions, so a platform unmounts that tree before
 * it disposes the connection.
 */
export type ClientConnection = {
  readonly host: HostConnection;
  readonly queryClient: QueryClient;
  /** Device storage for the state of this host, such as drafts and UI choices. */
  readonly storage: ClientStorage;
  /** Device storage for the UI layout of this host. Only this host reads and writes its keys. */
  readonly layoutStorage: ClientStorage;
  readonly runnerSelection: ReturnType<typeof createRunnerSelection>;
  readonly runnerChanges: ReturnType<typeof createRunnerChanges>;
  readonly feedback: ClientFeedback;
  readonly stageAttachment: AttachmentStager;
  readonly drafts: ClientDrafts;
  readonly backgroundOperations: BackgroundOperationStore;
  readonly startupAttempts: StartupAttemptStore;
  readonly chatStarts: ChatStarts;
  /**
   * Writes every unsaved chat draft, inline comment, and citation now. It rejects with an actionable message
   * when a draft could not be saved. That draft stays in memory.
   */
  saveDrafts(): Promise<void>;
  /**
   * Saves drafts unless `saveDraftsOnDispose` is false, cancels reads, clears the cache, and
   * releases the host transport. It rejects when a step failed, including a draft save. It sends no
   * command that stops admitted host work. It discards unsaved task image uploads before releasing
   * the transport. Drafts that end with the connection also close their terminals and web pages.
   */
  dispose(): Promise<void>;
};

const connectionsByQueryClient = new WeakMap<QueryClient, ClientConnection>();

export const registerClientConnection = (connection: ClientConnection) => {
  const { queryClient } = connection;
  if (connectionsByQueryClient.has(queryClient)) {
    throw new Error("This query client already belongs to another host connection.");
  }
  connectionsByQueryClient.set(queryClient, connection);
  return () => connectionsByQueryClient.delete(queryClient);
};

/** The connection that owns `queryClient`. */
export const connectionOf = (queryClient: QueryClient): ClientConnection => {
  const connection = connectionsByQueryClient.get(queryClient);
  if (!connection) {
    throw new Error(
      "This query client has no open host connection. Create it with createClientConnection.",
    );
  }
  return connection;
};

/** The host client of the connection that owns `queryClient`. */
export const connectionHost = (queryClient: QueryClient): HostClient =>
  connectionOf(queryClient).host.client;
