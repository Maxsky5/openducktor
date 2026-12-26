import {
  type ChatCitationStoreApi,
  createChatCitationStore,
} from "../citations/chat-citation-store";
import { getProductionTaskViewSync } from "../queries/task-view-sync";
import {
  createBackgroundOperationStore,
  type BackgroundOperationStore,
} from "../operations/background-operation-store";
import type { HostClient } from "@openducktor/host-client";
import type { SettingsSnapshot, WorkspaceSessionRefInput } from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import {
  type AgentChatDraftStore,
  ChatDraftTooLargeError,
  createAgentChatDraftStore,
} from "../drafts/agent-chat-draft-store";
import { AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES } from "../drafts/agent-chat-draft-storage";
import {
  createQueuedMessageEditDrafts,
  type QueuedMessageEditDrafts,
} from "../drafts/agent-chat-queued-message-drafts";
import {
  createNewWorkspaceSessionDraftStore,
  type NewWorkspaceSessionDraftStore,
} from "../drafts/new-workspace-session-draft-store";
import {
  releaseHostDraftTools,
  releaseSessionDraftTools,
  removeDraftComments,
} from "../drafts/session-draft-tools";
import { updateWorkspaceSessionQueries } from "../queries/workspace-sessions";
import {
  createInlineCommentDraftStore,
  type InlineCommentDraftStoreApi,
  sessionCommentOwnerKey,
} from "../drafts/inline-comment-draft-store";
import { errorMessage } from "../lib/errors";
import type { ScheduleTask } from "../lib/scheduling";
import type { ClientFeedback } from "../platform/client-feedback";
import type { ClientStorage } from "../platform/client-storage";
import type { AttachmentStager } from "../platform/device-file";
import type { HostConnection } from "./host-connection";
import {
  createStartupAttemptStore,
  type StartupAttemptStore,
} from "../sessions/startup/startup-attempt-store";
import {
  adoptStartupPreparedHandoff,
  isStartupPreparedHandoffCurrent,
  releaseStartupPreparationAttempt,
  releaseStartupPreparations,
} from "../sessions/startup/startup-prepared-handoff";
import { releaseStartupTerminalOutput } from "../terminals/use-startup-terminal-output";
import {
  createTaskEditorDraftState,
  type TaskEditorDrafts,
} from "../tasks/create/task-editor-drafts";

export type ClientConnectionOptions = {
  host: HostConnection;
  /** A new query client for this connection only. */
  queryClient: QueryClient;
  /** Device storage for host-scoped drafts. A remote host gets memory storage. */
  storage: ClientStorage;
  /**
   * Device storage for the UI layout of this host, such as the session panels. It keeps the layout
   * after a reload, also for a remote host. The default is `storage`.
   */
  layoutStorage?: ClientStorage;
  /**
   * False when `storage` ends with the connection, such as the memory storage of a remote host.
   * Disposal then drops unsaved drafts, so it does not wait for their attachment uploads. The
   * default is true.
   */
  saveDraftsOnDispose?: boolean;
  feedback: ClientFeedback;
  stageAttachment: AttachmentStager;
  /**
   * Removes the saved panels of a draft that ended without a session. Only a client with session
   * panels in its new session drafts gives it.
   */
  forgetSessionDraftPanels?: (
    connection: ClientConnection,
    draft: WorkspaceSessionRefInput,
  ) => void;
  /** Releases the host transport, such as a remote admission. It must not stop host work. */
  releaseHost?: () => Promise<void>;
  /** Schedules debounced draft writes. The default uses timers. */
  scheduleTask?: ScheduleTask;
};

/** Drafts that belong to one host connection. Repository paths alone never identify a host. */
type ClientDrafts = {
  readonly taskEditors: TaskEditorDrafts;
  readonly settings: { retained: { baseline: SettingsSnapshot; draft: SettingsSnapshot } | null };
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
  readonly feedback: ClientFeedback;
  readonly stageAttachment: AttachmentStager;
  readonly drafts: ClientDrafts;
  readonly backgroundOperations: BackgroundOperationStore;
  readonly startupAttempts: StartupAttemptStore;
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

// Each entry belongs to one connection. Query functions find their host through their own client.
const connectionsByQueryClient = new WeakMap<QueryClient, ClientConnection>();

/** Repeated saves of one long draft replace this one message. */
const CHAT_DRAFT_TOO_LARGE_FEEDBACK_ID = "chat-draft-too-large";

/**
 * The composer keeps a draft that is too long to save, so the user must know that closing the app
 * loses it. Other draft failures go to the console.
 */
const chatDraftPersistenceReporter =
  (feedback: ClientFeedback) =>
  (error: Error): void => {
    if (!(error instanceof ChatDraftTooLargeError)) {
      console.error(error);
      return;
    }
    const maxKilobytes = Math.floor(AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES / 1024);
    feedback.show("warning", "Draft too long to save", {
      id: CHAT_DRAFT_TOO_LARGE_FEEDBACK_ID,
      description: `The app does not save drafts over ${maxKilobytes} KB. Shorten the draft or send it before you close the app.`,
    });
  };

export const createClientConnection = ({
  host,
  queryClient,
  storage,
  layoutStorage = storage,
  saveDraftsOnDispose = true,
  feedback,
  stageAttachment,
  forgetSessionDraftPanels,
  releaseHost,
  scheduleTask,
}: ClientConnectionOptions): ClientConnection => {
  if (connectionsByQueryClient.has(queryClient)) {
    throw new Error("This query client already belongs to another host connection.");
  }
  const startupAttempts = createStartupAttemptStore(host, {
    adopt: (snapshot) => adoptStartupPreparedHandoff(queryClient, snapshot),
    isCurrent: (id, handoff) => isStartupPreparedHandoffCurrent(queryClient, id, handoff),
    release: (id) => releaseStartupPreparationAttempt(queryClient, id),
    onWorkspaceOwnershipSaved: ({ workspaceId, record }) => {
      updateWorkspaceSessionQueries(queryClient, workspaceId, record);
    },
  });
  const chatDrafts = createAgentChatDraftStore({
    storage,
    stageAttachment,
    reportPersistenceError: chatDraftPersistenceReporter(feedback),
    ...(scheduleTask && { scheduleTask }),
  });
  const inlineComments = createInlineCommentDraftStore({
    storage,
    ...(scheduleTask && { scheduleTask }),
  });
  const drafts: ClientDrafts = {
    taskEditors: createTaskEditorDraftState((workspaceId, assetIds) =>
      host.client.taskAssetDiscardStaged({ workspaceId, assetIds }),
    ),
    settings: { retained: null },
    chat: chatDrafts,
    newWorkspaceSessions: createNewWorkspaceSessionDraftStore({
      storage,
      chatDrafts,
      startupAttempts,
      ...(forgetSessionDraftPanels && {
        tools: {
          releaseExpired: async (draft) => {
            try {
              return await releaseSessionDraftTools({ host, queryClient }, draft);
            } catch (cause) {
              feedback.show("error", "Could not remove an expired draft session", {
                description: errorMessage(cause),
              });
              throw cause;
            }
          },
          forget: (draft) => {
            removeDraftComments(inlineComments, draft);
            forgetSessionDraftPanels(connection, draft);
          },
          refreshComments: (draft) =>
            inlineComments.getState().refreshOwner(sessionCommentOwnerKey(draft)),
        },
      }),
    }),
    inlineComments,
    citations: createChatCitationStore({
      storage,
      ...(scheduleTask && { scheduleTask }),
    }),
    queuedMessageEdits: createQueuedMessageEditDrafts(),
  };
  const saveDrafts = async (): Promise<void> => {
    // All saves start before the first await, so page hide keeps the drafts.
    const results = await Promise.allSettled([
      drafts.chat.saveAll(),
      (async () => drafts.inlineComments.saveAll())(),
      (async () => drafts.citations.saveAll())(),
    ]);
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(
        failures,
        failures.map((failure) => errorMessage(failure)).join(" "),
      );
    }
  };
  /**
   * Closes the terminals and the web pages of the drafts that end with this connection. For a draft
   * that starts, the host first waits for the result of the start.
   */
  const releaseSessionDrafts = async (): Promise<void> => {
    // The transport closes next, so each release ends first, also after another one failed.
    const results = await Promise.allSettled(
      drafts.newWorkspaceSessions
        .draftsWithHostTools()
        .map((draft) => releaseHostDraftTools({ host, queryClient }, draft)),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  };
  let disposal: Promise<void> | null = null;
  const connection: ClientConnection = {
    host,
    queryClient,
    storage,
    layoutStorage,
    feedback,
    stageAttachment,
    drafts,
    startupAttempts,
    backgroundOperations: createBackgroundOperationStore(host, (attempt) => {
      if (
        attempt.progress?.steps.some((step) => step.id === "publish" && step.state === "failed")
      ) {
        void getProductionTaskViewSync(queryClient)
          .refreshManually(attempt.workspace)
          .catch((cause) =>
            feedback.show("error", "Could not refresh tasks", {
              description: `${attempt.workspace.workspaceId}. ${errorMessage(cause)}`,
            }),
          );
      }
    }),
    saveDrafts,
    dispose: () => {
      disposal ??= (async () => {
        const failures: unknown[] = [];
        const attempt = async (step: () => void | Promise<void>) => {
          try {
            await step();
          } catch (cause) {
            failures.push(cause);
          }
        };
        // Page hide runs this. The draft writes start before the first await, so they end before unload.
        const draftsSaved = attempt(saveDraftsOnDispose ? saveDrafts : releaseSessionDrafts);
        connection.backgroundOperations.dispose();
        startupAttempts.dispose();
        releaseStartupTerminalOutput(connection);
        releaseStartupPreparations(queryClient);
        drafts.queuedMessageEdits.dispose();
        drafts.settings.retained = null;
        await attempt(() => drafts.taskEditors.dispose());
        await attempt(() => queryClient.cancelQueries());
        await draftsSaved;
        drafts.chat.dispose();
        drafts.newWorkspaceSessions.dispose();
        drafts.inlineComments.dispose();
        drafts.citations.dispose();
        queryClient.clear();
        connectionsByQueryClient.delete(queryClient);
        if (releaseHost) await attempt(releaseHost);
        if (failures.length > 0) {
          throw new AggregateError(failures, "The host connection did not release all its state.");
        }
      })();
      return disposal;
    },
  };
  connectionsByQueryClient.set(queryClient, connection);
  return connection;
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
