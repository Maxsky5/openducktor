import type { DraftDeviceFiles } from "../drafts/draft-files";
import { runnerQueryKeys } from "../queries/runner-keys";
import { createChatCitationStore } from "../citations/chat-citation-store";
import { createChatStarts } from "../sessions/startup/chat-starts";
import { getProductionTaskViewSync } from "../queries/task-view-sync";
import { createBackgroundOperationStore } from "../operations/background-operation-store";
import { type ClientConnection, registerClientConnection } from "./client-connection";
import type { RunnersListResult, WorkspaceSessionRefInput } from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import {
  ChatDraftTooLargeError,
  createAgentChatDraftStore,
} from "../drafts/agent-chat-draft-store";
import { AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES } from "../drafts/agent-chat-draft-storage";
import { createQueuedMessageEditDrafts } from "../drafts/agent-chat-queued-message-drafts";
import { createNewWorkspaceSessionDraftStore } from "../drafts/new-workspace-session-draft-store";
import {
  releaseHostDraftTools,
  releaseSessionDraftTools,
  removeDraftComments,
} from "../drafts/session-draft-tools";
import { applyLaunchedWorkspaceSession } from "../queries/workspace-sessions";
import {
  createInlineCommentDraftStore,
  sessionCommentOwnerKey,
} from "../drafts/inline-comment-draft-store";
import { errorMessage } from "../lib/errors";
import type { ScheduleTask } from "../lib/scheduling";
import type { ClientFeedback } from "../platform/client-feedback";
import { createRunnerSelection, embeddedRunner } from "./runner-selection";
import { createRunnerChanges } from "./runner-changes";
import type { ClientStorage } from "../platform/client-storage";
import type { AttachmentStager } from "../platform/device-file";
import { createStagedFiles } from "../platform/staged-files";
import type { HostConnection } from "./host-connection";
import { createStartupAttemptStore } from "../sessions/startup/startup-attempt-store";
import {
  adoptStartupPreparedHandoff,
  isStartupPreparedHandoffCurrent,
  releaseStartupPreparationAttempt,
  releaseStartupPreparations,
} from "../sessions/startup/startup-prepared-handoff";
import { releaseStartupTerminalOutput } from "../terminals/use-startup-terminal-output";
import { createTaskEditorDraftState } from "../tasks/create/task-editor-drafts";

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
  preferences?: ClientStorage;
  /**
   * False when `storage` ends with the connection, such as the memory storage of a remote host.
   * Disposal then drops unsaved drafts, so it does not wait for their attachment uploads. The
   * default is true.
   */
  saveDraftsOnDispose?: boolean;
  feedback: ClientFeedback;
  stageAttachment: AttachmentStager;
  deviceFiles?: DraftDeviceFiles;
  readStaged?: import("../drafts/transfer-draft").ReadStagedDraft;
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
      feedback.show("warning", "Could not save the message draft", { description: error.message });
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
  preferences = storage,
  saveDraftsOnDispose = true,
  feedback,
  stageAttachment,
  deviceFiles,
  readStaged,
  forgetSessionDraftPanels,
  releaseHost,
  scheduleTask,
}: ClientConnectionOptions): ClientConnection => {
  const startupAttempts = createStartupAttemptStore(host, {
    adopt: (snapshot) => adoptStartupPreparedHandoff(queryClient, snapshot),
    isCurrent: (id, handoff) => isStartupPreparedHandoffCurrent(queryClient, id, handoff),
    release: (id) => releaseStartupPreparationAttempt(queryClient, id),
    onWorkspaceOwnershipSaved: ({ workspaceId, record }) => {
      applyLaunchedWorkspaceSession(queryClient, workspaceId, record);
    },
  });
  const chatDrafts = createAgentChatDraftStore({
    isLegacyRunner: (runnerId) => {
      const list = queryClient.getQueryData<RunnersListResult>(runnerQueryKeys.list);
      return list && embeddedRunner(list)?.runnerId === runnerId;
    },
    storage,
    ...(deviceFiles && { deviceFiles }),
    ...(readStaged && { readStaged }),
    reportPersistenceError: chatDraftPersistenceReporter(feedback),
    ...(scheduleTask && { scheduleTask }),
  });
  const inlineComments = createInlineCommentDraftStore({
    storage,
    ...(scheduleTask && { scheduleTask }),
  });
  const drafts: ClientConnection["drafts"] = {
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
              return await releaseSessionDraftTools(connection, draft);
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
        .map((draft) => releaseHostDraftTools(connection, draft)),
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
    runnerSelection: createRunnerSelection(preferences, feedback),
    runnerChanges: createRunnerChanges(host, queryClient),
    feedback,
    stagedFiles: createStagedFiles(stageAttachment),
    drafts,
    startupAttempts,
    chatStarts: createChatStarts(),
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
        connection.runnerChanges.dispose();
        connection.backgroundOperations.dispose();
        startupAttempts.dispose();
        releaseStartupTerminalOutput(connection);
        releaseStartupPreparations(queryClient);
        drafts.queuedMessageEdits.dispose();
        drafts.settings.retained = null;
        await attempt(() => drafts.taskEditors.dispose());
        await attempt(() => queryClient.cancelQueries());
        await draftsSaved;
        await drafts.chat.dispose();
        drafts.newWorkspaceSessions.dispose();
        drafts.inlineComments.dispose();
        drafts.citations.dispose();
        queryClient.clear();
        unregister();
        if (releaseHost) await attempt(releaseHost);
        if (failures.length > 0) {
          throw new AggregateError(failures, "The host connection did not release all its state.");
        }
      })();
      return disposal;
    },
  };
  const unregister = registerClientConnection(connection);
  return connection;
};
