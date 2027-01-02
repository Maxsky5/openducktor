import { isUnusedWorkspaceSession, type WorkspaceSession } from "@openducktor/contracts";
import { type AgentModelSelection, type AgentUserMessagePart } from "@openducktor/core";
import { HostInvokeError } from "@openducktor/host-client";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useInterruptedTurnResume } from "@openducktor/frontend-core/sessions/session-view/use-interrupted-turn-resume";
import { hasSettledLatestTurn } from "@openducktor/frontend-core/lib/agent-session-interrupted-turn";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { createOptimisticWrites } from "@openducktor/frontend-core/lib/optimistic-writes";
import type { AgentChatSendTarget } from "@openducktor/frontend-core/sessions/send/use-agent-chat-send";
import { useInFlightWork } from "@openducktor/frontend-core/lib/use-async-activity-tracker";
import { getAgentSessionResumeFailureNotice } from "@openducktor/frontend-core/sessions/agent-runtime-services";
import { useAgentSessionsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { useAgentOperations } from "@/state/app-state-provider";
import { useAgentSession } from "@openducktor/frontend-core/sessions/session-store-hooks";
import {
  workspaceSessionIdentity,
  workspaceSessionTitle,
} from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { updateWorkspaceSessionQueries } from "@openducktor/frontend-core/queries/workspace-sessions";
import type { ActiveWorkspace } from "@/types/state-slices";
import type {
  AgentSessionIdentity,
  AgentMessageSendReceipt,
  AgentMessageSendOptions,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import { matchesAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { GitConflictRequestCancelled } from "@openducktor/frontend-core/git/conflicts/conflict-assistance";
import { startWorkspaceSessionRuntime } from "@openducktor/frontend-core/workspace-sessions/create/launch-workspace-session";
import { useChatSessionPreparation } from "@openducktor/frontend-core/sessions/composer/use-chat-session-preparation";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  useWorkspaceSessionHasStartupAttempt,
  useWorkspaceSessionStartupPending,
  useWorkspaceSessionPendingFirstMessage,
} from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";

const CHAT_UNAVAILABLE =
  "The original session is no longer available. Reopen it to send your draft.";
const CONFLICT_MESSAGE_NOT_ACCEPTED =
  "The agent did not accept a conflict message. Reopen the session and try again.";

export function useWorkspaceSessionChatActions(
  workspace: ActiveWorkspace,
  record: WorkspaceSession,
  isMounted: () => boolean,
  preparationEnabled = true,
  preparationActive = true,
) {
  const host = useHostClient();
  const store = useAgentSessionsContext();
  const operations = useAgentOperations();
  const queryClient = useQueryClient();
  const recordIdentity = workspaceSessionIdentity(record);
  const title = workspaceSessionTitle(record);
  const isCurrentWorkspace = useCallback(
    () => store.getActivitySnapshot().workspaceId === workspace.workspaceId,
    [store, workspace.workspaceId],
  );
  // An existing session queues later sends in the host, so several sends can run at once.
  const activity = useInFlightWork();
  const activityKey = record.id;
  const { hasInFlight } = activity;
  const isSendInFlight = useCallback(() => hasInFlight(activityKey), [hasInFlight, activityKey]);
  const resuming = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const latestRecord = useRef(record);
  const recipientVersion = useRef(0);
  const latestWorkspace = useRef(workspace);
  // The newest draft model while its saves run. A saved record of an earlier save does not replace
  // it, and a failed save changes no record.
  const [pendingDraftModel, setPendingDraftModel] = useState<{
    readonly selection: AgentModelSelection | null;
  } | null>(null);
  // The draft model saves run in order, and the runtime start waits for the newest one.
  const draftModelWrites = useMemo(
    () =>
      createOptimisticWrites<AgentModelSelection | null>({
        show: (selection) => setPendingDraftModel({ selection }),
        readConfirmed: () => latestRecord.current.selectedModel ?? null,
        onIdle: () => setPendingDraftModel(null),
      }),
    [],
  );
  useLayoutEffect(() => {
    const previous = latestRecord.current;
    if (latestWorkspace.current.workspaceId !== workspace.workspaceId)
      recipientVersion.current += 1;
    latestWorkspace.current = workspace;
    if (
      JSON.stringify([
        previous.id,
        previous.runtimeKind,
        previous.externalSessionId,
        previous.executionTarget,
        previous.archivedAt,
      ]) !==
      JSON.stringify([
        record.id,
        record.runtimeKind,
        record.externalSessionId,
        record.executionTarget,
        record.archivedAt,
      ])
    ) {
      recipientVersion.current += 1;
    }
    latestRecord.current = record;
  }, [record, workspace]);

  const reportSendFailure = useCallback(
    (cause: unknown): void => {
      const message = errorMessage(cause);
      if (isMounted()) setError(message);
      else
        toast.error(`Could not send to "${title}"`, {
          description: message,
        });
    },
    [isMounted, title],
  );

  const prepare = useCallback(async () => {
    const draftModelWrite = draftModelWrites.settled();
    if (draftModelWrite) await draftModelWrite.catch(() => undefined);
    await startWorkspaceSessionRuntime({
      host,
      store,
      queryClient,
      workspace: { workspaceId: workspace.workspaceId },
      sessionId: record.id,
    });
  }, [draftModelWrites, host, queryClient, record.id, store, workspace.workspaceId]);
  const hasTrackedStartupAttempt = useWorkspaceSessionHasStartupAttempt(
    workspace.workspaceId,
    record.id,
  );
  const isStartupPending = useWorkspaceSessionStartupPending(workspace.workspaceId, record.id);
  const pendingFirstMessage = useWorkspaceSessionPendingFirstMessage(
    workspace.workspaceId,
    record.id,
  );
  const shouldAutoPrepare =
    preparationEnabled &&
    record.archivedAt === null &&
    !(hasTrackedStartupAttempt && (isStartupPending || record.externalSessionId === null));
  const preparation = useChatSessionPreparation({
    workspaceId: workspace.workspaceId,
    identity: recordIdentity,
    targetKey: JSON.stringify([workspace.workspaceId, record.id]),
    enabled: shouldAutoPrepare,
    isActive: preparationActive,
    prepare,
  });
  // A runtime can save nothing for a chat without a message, so its first reads wait for the start.
  const awaitsReopen =
    isUnusedWorkspaceSession(record) &&
    record.archivedAt === null &&
    !hasTrackedStartupAttempt &&
    !preparation.ready &&
    preparation.error === null;
  const isStarting =
    shouldAutoPrepare && preparationActive && !preparation.ready && preparation.error === null;

  const sendStandaloneMessage = async (
    parts: AgentUserMessagePart[],
    options: AgentMessageSendOptions & { assertCurrent: () => void },
  ): Promise<AgentMessageSendReceipt> => {
    if (isSendInFlight() || resuming.current)
      throw new Error("Wait for the current send or session change to finish.");
    if (!isMounted() || record.archivedAt !== null)
      throw new Error(
        "Select or restore the saved workspace session before asking for assistance.",
      );
    options.assertCurrent();
    const version = recipientVersion.current;
    const endSend = activity.begin(activityKey);
    try {
      const identity = workspaceSessionIdentity(record);
      const assertCurrent = () => {
        options.assertCurrent();
        if (recipientVersion.current !== version || !isMounted() || !isCurrentWorkspace())
          throw new GitConflictRequestCancelled();
        const currentIdentity = workspaceSessionIdentity(latestRecord.current);
        if (
          latestRecord.current.archivedAt !== null ||
          (identity && currentIdentity && !matchesAgentSessionIdentity(currentIdentity, identity))
        )
          throw new GitConflictRequestCancelled();
      };
      assertCurrent();
      if (!preparation.ready || !identity)
        throw new Error("The session is not ready. Reopen it before sending.");
      const sendOptions: AgentMessageSendOptions = {
        sessionScope: { kind: "repository", workspaceId: workspace.workspaceId },
        assertCanSubmit: (session) => {
          assertCurrent();
          if (!matchesAgentSessionIdentity(session, identity))
            throw new GitConflictRequestCancelled();
          options.assertCanSubmit?.(session);
        },
      };
      const receipt = await operations.sendAgentMessage(identity, parts, sendOptions);
      if (!receipt) throw new Error(CONFLICT_MESSAGE_NOT_ACCEPTED);
      return receipt;
    } finally {
      endSend();
    }
  };

  /** Shows a draft model at once and saves it in the background. */
  const saveDraftModel = useCallback(
    (selection: AgentModelSelection): Promise<void> => {
      const shown = latestRecord.current;
      const selectedModel = { ...selection, runtimeKind: shown.runtimeKind };
      return draftModelWrites.write(selectedModel, async () => {
        const saved = await host.workspaceSessionSetDraftModel({
          workspaceId: workspace.workspaceId,
          sessionId: shown.id,
          selectedModel,
        });
        updateWorkspaceSessionQueries(queryClient, workspace.workspaceId, saved);
        return saved.selectedModel ?? null;
      });
    },
    [draftModelWrites, host, queryClient, workspace.workspaceId],
  );

  const updateDraftModel = useCallback(
    async (selection: AgentModelSelection | null): Promise<void> => {
      if (isSendInFlight() || resuming.current) {
        throw new Error("Wait for the current send or session change before changing the model.");
      }
      if (!selection) {
        const message = "Select a model before saving the draft model.";
        setError(message);
        throw new Error(message);
      }
      setError(null);
      try {
        await saveDraftModel(selection);
      } catch (cause: unknown) {
        setError(errorMessage(cause));
        throw cause;
      }
    },
    [saveDraftModel, isSendInFlight],
  );

  const { updateAgentSessionModel } = operations;
  const updateSessionModel = useCallback(
    async (identity: AgentSessionIdentity, selection: AgentModelSelection | null) => {
      // The host runs the changes of a session in order, so a send in progress keeps its model.
      if (resuming.current)
        throw new Error("Wait for the session change to finish before changing the model.");
      await updateAgentSessionModel(identity, selection);
    },
    [updateAgentSessionModel],
  );

  const sendTarget = useCallback(
    ({
      canSend,
      speedBlockedReason = null,
      assertCanSubmit,
    }: {
      canSend: boolean;
      speedBlockedReason?: string | null;
      assertCanSubmit: NonNullable<AgentMessageSendOptions["assertCanSubmit"]>;
    }): AgentChatSendTarget => ({
      onSendStart: () => activity.begin(activityKey),
      capture: () => {
        const version = recipientVersion.current;
        return () => isMounted() && isCurrentWorkspace() && recipientVersion.current === version;
      },
      canSend: (options) =>
        canSend &&
        preparation.ready &&
        !resuming.current &&
        (options?.steersRunningTurn === true || speedBlockedReason === null),
      resolve: async (_parts, options) => {
        setError(null);
        const version = recipientVersion.current;
        const assertCurrentRecipient = () => {
          if (!isMounted() || !isCurrentWorkspace() || recipientVersion.current !== version)
            throw new Error(CHAT_UNAVAILABLE);
        };
        assertCurrentRecipient();
        if (!options?.steersRunningTurn && speedBlockedReason !== null)
          throw new Error(speedBlockedReason);
        const identity = workspaceSessionIdentity(record);
        if (!preparation.ready || !identity)
          throw new Error("The session is not ready. Reopen it before sending.");
        const session = store.getSessionSnapshot(identity);
        if (!session)
          throw new Error(
            "The session is still loading. Wait for it to load, then send your draft.",
          );
        assertCanSubmit(session);
        assertCurrentRecipient();
        return {
          identity,
          sendOptions: {
            sessionScope: { kind: "repository", workspaceId: workspace.workspaceId },
            assertCanSubmit: (session) => {
              assertCurrentRecipient();
              if (!matchesAgentSessionIdentity(session, identity))
                throw new Error(
                  "The send recipient changed. Reopen the original session to send your draft.",
                );
              assertCanSubmit(session);
            },
          },
        };
      },
      onFailure: reportSendFailure,
    }),
    [
      activity,
      activityKey,
      isCurrentWorkspace,
      isMounted,
      preparation.ready,
      record,
      reportSendFailure,
      store,
      workspace.workspaceId,
    ],
  );

  const { continueInterruptedTurn } = operations;
  const resumeTurn = useCallback(
    async (identity: AgentSessionIdentity): Promise<void> => {
      if (isSendInFlight() || resuming.current)
        throw new Error("Wait for the current send or session change before resuming.");
      resuming.current = true;
      try {
        await continueInterruptedTurn(identity);
      } catch (cause) {
        if (!isMounted()) {
          const notice =
            cause instanceof HostInvokeError ? getAgentSessionResumeFailureNotice(cause) : null;
          toast.error(`Could not resume "${title}"`, {
            description: notice?.text ?? errorMessage(cause),
          });
        }
        throw cause;
      } finally {
        resuming.current = false;
      }
    },
    [continueInterruptedTurn, isMounted, title, isSendInFlight],
  );

  const session = useAgentSession(recordIdentity);
  const recordSessionKey = recordIdentity === null ? null : agentSessionIdentityKey(recordIdentity);
  const {
    resume: resumeInterruptedTurn,
    isSessionResuming,
    resumeErrorForSession,
    persistentResumeErrorForSession,
  } = useInterruptedTurnResume(resumeTurn, {
    sessionKey: recordSessionKey,
    isLatestTurnSettled: hasSettledLatestTurn(session?.messages.items ?? []),
  });
  const isResumingSession = recordSessionKey !== null && isSessionResuming(recordSessionKey);
  const resumeSessionError =
    recordSessionKey === null ? null : resumeErrorForSession(recordSessionKey);
  const persistentResumeError =
    recordSessionKey === null ? null : persistentResumeErrorForSession(recordSessionKey);

  return {
    isStarting,
    awaitsReopen,
    isStartupPending,
    pendingFirstMessage,
    error: error ?? preparation.error,
    updateDraftModel,
    pendingDraftModel,
    updateSessionModel,
    sendTarget,
    sendStandaloneMessage,
    isResumingSession,
    resumeSessionError,
    persistentResumeError,
    resumeInterruptedTurn,
    cancelUsageLimitAutoResume: operations.cancelUsageLimitAutoResume,
  };
}
