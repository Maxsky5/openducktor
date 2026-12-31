import { rememberManualLaunch } from "../../queries/runners";
import { resolveDraftSessionReferences } from "../../drafts/session-link-paste";
import type { SessionMentionScope } from "../../sessions/composer/session-mentions";
import type {
  FirstMessageComment,
  RunnerWorkspaceRef,
  StartupOwnership,
  WorkspaceSession,
  WorkspaceSessionLaunchRequest,
  WorkspaceSessionLaunchResult,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import type { AgentDeliveryAvailability, AgentUserMessagePart } from "@openducktor/core";
import type { ClientConnection } from "../../connection/client-connection";
import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import {
  draftHasMeaningfulContent,
  joinComposerDrafts,
} from "../../drafts/agent-chat-composer-message-parts";
import { sessionCommentOwnerKey } from "../../drafts/inline-comment-draft-store";
import { workspaceSessionDraftTitle } from "../../drafts/new-workspace-session-draft-store";
import { invalidateRepoBranchesQuery } from "../../queries/git";
import { invalidateTerminalList } from "../../queries/terminals";
import { workspaceSessionWorktreesQueryOptions } from "../../queries/workspace-sessions";
import type { AgentSessionsStore } from "../../sessions/agent-sessions-store";
import { requireNewSessionCommandAllowed } from "../../sessions/composer/system-slash-command-guard";
import { promoteTypedGoalCommand } from "../../sessions/goals/goal-send-rules";
import {
  type AgentChatSendDraftInput,
  createAgentChatSendAttachmentStager,
  prepareSubmissionDraft,
  submissionScope,
  resolveAgentChatSendDraftParts,
} from "../../sessions/send/agent-chat-send-draft";
import { installStartupSessionRepair } from "../../sessions/startup/repair-startup-session";
import {
  findDraftStartupAttempt,
  savedWorkspaceRecordOf,
  startupIsPending,
} from "../../sessions/startup/startup-navigation";
import {
  observeStartupPreparation,
  releaseStartupPreparationAttempt,
} from "../../sessions/startup/startup-prepared-handoff";
import { projectWorkspaceSessionResult } from "./launch-workspace-session";
import type { WorkspaceSessionDraftValidation } from "./workspace-session-draft-validation";
import { workspaceSessionValidationError } from "./workspace-session-worktree-rules";

type SavedWorkspaceOwnershipTarget = Extract<
  Extract<StartupOwnership, { state: "saved" }>["target"],
  { kind: "workspace" }
>;

/**
 * Whether the draft of a launch still exists. The new-session draft store keeps the drafts of the
 * Sessions page, and the user can discard one during the launch. A caller that keeps its draft in
 * memory, such as the workflow editor chat, omits it.
 */
type DraftAliveCheck = { isDraftAlive?: () => boolean };

export type WorkspaceSessionDraftLaunchArgs = DraftAliveCheck & {
  connection: ClientConnection;
  sessions: AgentSessionsStore;
  /** The checkout of the workspace on the runner that runs the new session. */
  checkout: RunnerWorkspaceRef;
  draftId: string;
  /** The text that the user wrote. It gives the title, the first bubble, and a recovered draft. */
  submittedComposer: AgentChatComposerDraft;
  request: WorkspaceSessionLaunchRequest;
  onSavedRecord?: (record: WorkspaceSession, startupAttemptId: string) => void;
  onBoundRecord?: (record: WorkspaceSession, startupAttemptId: string) => void;
  onPreSaveError?: (error: Error) => void;
};

export type WorkspaceSessionDraftLaunchOutcome = {
  startupAttemptId: string;
  result: WorkspaceSessionLaunchResult | null;
  error: Error | null;
};

export type SubmitWorkspaceSessionDraftArgs = Omit<WorkspaceSessionDraftLaunchArgs, "request"> & {
  /** The text with the pending items, such as diff comments. The host gets this message. */
  messageComposer?: AgentChatComposerDraft | undefined;
  /** The session takes the ID of the draft, so the panels of the draft stay with it. */
  reserveSessionId?: boolean | undefined;
  reusablePrompts: AgentChatSendDraftInput["reusablePrompts"];
  modelDescriptor: AgentChatSendDraftInput["modelDescriptor"];
  supportsAttachments: boolean;
  /** The goal availability of the selected runtime, or null without a runtime. */
  goals: AgentDeliveryAvailability | null;
  /** The session mention scope of the composer, or null without session mentions. */
  sessionMentionScope: SessionMentionScope | null;
  buildLaunchRequest: WorkspaceSessionDraftValidation["buildLaunchRequest"];
  /** Changes the first message parts before the launch, as `useAgentChatSend` does for a send. */
  decorateParts?: (parts: AgentUserMessagePart[]) => AgentUserMessagePart[];
};

/**
 * Puts the text of a first message that was not sent in the composer of its session. A composer
 * with text keeps it. Returns the version of the draft that it wrote, or null.
 */
export const preserveUnsentDraft = (
  connection: Pick<ClientConnection, "drafts">,
  workspaceId: string,
  sessionId: string,
  submittedComposer: AgentChatComposerDraft,
  sourceRunnerId?: string,
): number | null => {
  const identity = {
    workspaceId,
    workspaceSessionId: sessionId,
    ...(sourceRunnerId && { sourceRunnerId }),
  };
  if (draftHasMeaningfulContent(connection.drafts.chat.hydrate(identity, null))) return null;
  return connection.drafts.chat.set(identity, null, submittedComposer);
};

/**
 * Gives a first message that the runtime did not take back to the composer of its session, before
 * the text that the user wrote during the start.
 */
const returnUnsentMessage = (
  connection: Pick<ClientConnection, "drafts">,
  workspaceId: string,
  record: Pick<WorkspaceSession, "id" | "runnerId">,
  submittedComposer: AgentChatComposerDraft,
): void => {
  connection.drafts.chat.update(
    { workspaceId, workspaceSessionId: record.id, sourceRunnerId: record.runnerId },
    null,
    (written) => joinComposerDrafts(submittedComposer, written),
  );
};

/** The text of the user with the files that the send read, so a failed start gives them back. */
const withReadFiles = (
  composer: AgentChatComposerDraft,
  { attachments: read }: AgentChatComposerDraft,
): AgentChatComposerDraft =>
  composer.attachments?.length
    ? {
        ...composer,
        attachments: composer.attachments.map(
          (attachment) => read?.find(({ id }) => id === attachment.id) ?? attachment,
        ),
      }
    : composer;

/** The diff comments that the running send of a draft locked. A `/goal` locks none. */
const commentsBeingSent = (
  { drafts }: ClientConnection,
  draft: WorkspaceSessionRefInput,
): FirstMessageComment[] =>
  drafts.inlineComments
    .getState()
    .readOwner(sessionCommentOwnerKey(draft))
    .flatMap(({ id, text, status }) => (status === "submitting" ? [{ id, text }] : []));

/**
 * Stages draft attachments, re-checks draft existence and the system commands that a new session
 * cannot start with, builds the launch request, and submits through `launchWorkspaceSessionDraft`.
 * Returns `null` when the draft has no sendable parts, was discarded during staging, or fails
 * request validation.
 */
export async function submitWorkspaceSessionDraft({
  messageComposer,
  reserveSessionId = false,
  reusablePrompts,
  modelDescriptor,
  supportsAttachments,
  goals,
  sessionMentionScope,
  buildLaunchRequest,
  decorateParts,
  ...launch
}: SubmitWorkspaceSessionDraftArgs): Promise<WorkspaceSessionDraftLaunchOutcome | null> {
  const { connection, draftId, checkout, submittedComposer, isDraftAlive } = launch;
  if (isDraftAlive && !isDraftAlive()) return null;
  const initial = buildLaunchRequest({ draftId, parts: [] });
  if (!initial) return null;
  if (initial.runnerId !== checkout.runnerId || initial.workspaceId !== checkout.workspaceId)
    throw new Error("The checkout changed. Review the draft before sending it.");
  const captured = await prepareSubmissionDraft(
    connection,
    submissionScope(checkout.runnerId, sessionMentionScope),
    messageComposer ?? submittedComposer,
  );
  const draft = !sessionMentionScope?.directory
    ? captured
    : await resolveDraftSessionReferences({
        queryClient: connection.queryClient,
        scope: sessionMentionScope.directory,
        draft: captured,
      });
  const resolvedParts = await resolveAgentChatSendDraftParts({
    // A typed `/goal` counts as the command, so the check below refuses it without goals.
    draft: promoteTypedGoalCommand(draft),
    reusablePrompts,
    modelDescriptor,
    supportsAttachments,
    stageAttachment: createAgentChatSendAttachmentStager(
      connection.stagedFiles.stage,
      checkout.runnerId,
    ),
    onInvalidAttachment: (reason) => {
      throw new Error(reason);
    },
  });
  if (!resolvedParts || resolvedParts.length === 0) return null;
  if (isDraftAlive && !isDraftAlive()) return null;
  requireNewSessionCommandAllowed(resolvedParts, goals);
  const parts = decorateParts ? decorateParts(resolvedParts) : resolvedParts;
  const request: WorkspaceSessionLaunchRequest = {
    ...initial,
    parts,
    ...(reserveSessionId && {
      sessionId: draftId,
      firstMessageComments: commentsBeingSent(connection, {
        workspaceId: checkout.workspaceId,
        sessionId: draftId,
      }),
    }),
  };
  return launchWorkspaceSessionDraft({
    ...launch,
    submittedComposer: withReadFiles(submittedComposer, captured),
    request,
  });
}

/**
 * Submits a frontend new-session draft through `workspace_session_launch`, retiring the draft
 * on host save confirmation and installing edit/retry or post-save repair actions on failure.
 */
export async function launchWorkspaceSessionDraft(
  args: WorkspaceSessionDraftLaunchArgs,
): Promise<WorkspaceSessionDraftLaunchOutcome> {
  const {
    connection,
    sessions,
    checkout,
    draftId,
    submittedComposer,
    request,
    isDraftAlive,
    onSavedRecord,
    onBoundRecord,
    onPreSaveError,
  } = args;
  const { queryClient, startupAttempts } = connection;
  const label = workspaceSessionDraftTitle({ composer: submittedComposer }, submittedComposer);

  if (isDraftAlive && !isDraftAlive()) {
    return {
      startupAttemptId: "",
      result: null,
      error: new Error("This draft was discarded before the session started."),
    };
  }
  const existingAttempt = findDraftStartupAttempt(startupAttempts.getSnapshot(), draftId);
  if (existingAttempt && startupIsPending(existingAttempt)) {
    throw new Error("This draft is already starting.");
  }

  const startupAttemptId =
    existingAttempt?.id ??
    startupAttempts.begin({
      origin: {
        workspaceId: request.workspaceId,
        runnerId: checkout.runnerId,
        scope: { kind: "workspace", draftId },
      },
      label,
      presentation: "inline",
      instructionRequired: true,
      submittedComposer,
    });
  if (existingAttempt) {
    startupAttempts.setSubmittedComposer(startupAttemptId, submittedComposer);
  }

  let notifiedSaved = false;
  let notifiedBound = false;
  const notifyRecord = (saved: WorkspaceSession): void => {
    if (!notifiedSaved) {
      notifiedSaved = true;
      // The user can write the next message while the session starts, and can close the draft view.
      connection.drafts.chat.move(
        { workspaceId: request.workspaceId, workspaceSessionId: draftId },
        { workspaceId: request.workspaceId, workspaceSessionId: saved.id },
      );
      onSavedRecord?.(saved, startupAttemptId);
    }
    if (!notifiedBound && saved.externalSessionId !== null) {
      notifiedBound = true;
      onBoundRecord?.(saved, startupAttemptId);
    }
  };

  const handlePreSaveFailure = (err: Error): void => {
    startupAttempts.setRecoveryActions(startupAttemptId, [
      {
        kind: "edit_choices",
        label: "Edit choices",
        run: () => {
          startupAttempts.release(startupAttemptId);
        },
      },
      {
        kind: "retry",
        label: "Retry",
        run: async () => {
          await launchWorkspaceSessionDraft(args);
        },
      },
    ]);
    onPreSaveError?.(err);
  };

  const stopObservingAttempt = startupAttempts.subscribe(() => {
    const current = startupAttempts.getAttempt(startupAttemptId);
    const saved = savedWorkspaceRecordOf(current);
    if (saved) notifyRecord(saved);
  });

  try {
    releaseStartupPreparationAttempt(queryClient, startupAttemptId);
    const result = await startupAttempts.operation(
      startupAttemptId,
      (startup) => connection.host.client.workspaceSessionLaunch({ ...request, startup }),
      {
        beforeDispatch: () => observeStartupPreparation(queryClient, checkout, startupAttemptId),
      },
    );

    if (result.record) {
      const savedTarget: SavedWorkspaceOwnershipTarget = {
        kind: "workspace",
        record: result.record,
      };
      if (result.session) savedTarget.runtimeSession = result.session;
      startupAttempts.setSaved(startupAttemptId, { state: "saved", target: savedTarget });
      projectWorkspaceSessionResult(result, sessions, queryClient);
      void invalidateTerminalList(queryClient, {
        kind: "workspace_session",
        workspaceId: request.workspaceId,
        sessionId: result.record.id,
      }).catch((cause) => console.error("Cannot refresh workspace session terminals.", cause));
      if (request.location === "local_worktree") {
        void invalidateRepoBranchesQuery(queryClient, checkout).catch((cause) =>
          console.error("Cannot refresh workspace session branches.", cause),
        );
      }
      notifyRecord(result.record);
    }

    if (result.status === "completed") {
      await startupAttempts.complete(startupAttemptId);
      rememberManualLaunch(queryClient, checkout);
      return { startupAttemptId, result, error: null };
    }

    const failureMessage =
      result.failure?.message ??
      (result.status === "canceled" ? "Session start canceled." : "Could not start the session.");
    startupAttempts.recordFailure(startupAttemptId, failureMessage, true);

    if (!result.record) {
      const err = new Error(failureMessage);
      handlePreSaveFailure(err);
      return { startupAttemptId, result, error: err };
    }

    if (result.unsentInstruction && result.unsentInstruction.length > 0) {
      returnUnsentMessage(connection, request.workspaceId, result.record, submittedComposer);
    }

    if (result.record.externalSessionId === null) {
      installStartupSessionRepair(queryClient, sessions, startupAttemptId);
    } else {
      startupAttempts.setRecoveryActions(startupAttemptId, []);
    }

    return { startupAttemptId, result, error: new Error(failureMessage) };
  } catch (cause) {
    const err = cause instanceof Error ? cause : new Error(String(cause));
    if (workspaceSessionValidationError(err)) {
      void invalidateRepoBranchesQuery(queryClient, checkout);
    }
    if (request.location === "existing_worktree") {
      void queryClient.invalidateQueries({
        queryKey: workspaceSessionWorktreesQueryOptions(request).queryKey,
      });
    }
    startupAttempts.recordFailure(startupAttemptId, err.message, true);
    const settled = startupAttempts.getAttempt(startupAttemptId);
    const saved = savedWorkspaceRecordOf(settled);
    if (settled && saved) {
      const confirmedNotSent =
        settled.instruction?.state === "not_sent" ||
        (settled.instruction === undefined &&
          !settled.recoveryBlocked &&
          (settled.status.phase === "failed" || settled.status.phase === "canceled"));
      if (request.parts.length > 0 && confirmedNotSent) {
        returnUnsentMessage(connection, request.workspaceId, saved, submittedComposer);
      }
      if (saved.externalSessionId === null) {
        installStartupSessionRepair(queryClient, sessions, startupAttemptId);
      } else {
        startupAttempts.setRecoveryActions(startupAttemptId, []);
      }
    } else {
      handlePreSaveFailure(err);
    }
    return { startupAttemptId, result: null, error: err };
  } finally {
    stopObservingAttempt();
  }
}
