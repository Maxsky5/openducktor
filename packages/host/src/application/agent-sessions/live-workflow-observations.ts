import type {
  AgentSessionComposerPrediction,
  AgentSessionLiveEnvelope,
  AgentSessionLivePendingApprovalRequest,
  AgentSessionLiveRef,
  AgentSessionLiveSnapshot,
  SessionMcpNotice,
  SessionOperationObservation,
  SubmissionAcknowledgement,
  TaskCompletionObservation,
  RunnerWorkspaceRef,
  UsageLimitAutoResume,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { isInRunnerWorkspace } from "./runner-workspace-scope";

type OperationEnvelope = Extract<
  AgentSessionLiveEnvelope,
  { type: "session_operation_updated" | "submission_acknowledged" | "task_completion_updated" }
>;

/** Retained observations use the live owner's publication coordinator. */
export const createLiveWorkflowObservations = () => {
  const launches = new Map<string, NonNullable<AgentSessionLiveSnapshot["launchFailure"]>>();
  const approvals = new Map<
    string,
    NonNullable<AgentSessionLiveSnapshot["approvalPolicyFailure"]>
  >();
  /** The requests of OpenDucktor itself, such as a Routine change of an agent. */
  const hostApprovals = new Map<string, readonly AgentSessionLivePendingApprovalRequest[]>();
  const mcpNotices = new Map<string, SessionMcpNotice[]>();
  const operations = new Map<string, SessionOperationObservation>();
  const acknowledgements = new Map<string, SubmissionAcknowledgement>();
  const completions = new Map<string, TaskCompletionObservation>();
  const autoResumes = new Map<string, UsageLimitAutoResume>();
  const predictions = new Map<
    string,
    { ref: AgentSessionLiveRef; prediction: AgentSessionComposerPrediction }
  >();
  return {
    accept: (envelope: OperationEnvelope) => {
      if (envelope.type === "session_operation_updated") {
        const observation = envelope.observation;
        const id = observation.kind === "handoff" ? "current" : (observation.submissionId ?? "");
        const key = `${agentSessionRefKey(observation.ref)}\u0000${observation.kind}\u0000${id}`;
        if (
          observation.kind !== "handoff" &&
          !observation.pending &&
          !observation.failure &&
          observation.nativeOutcome !== "uncertain"
        )
          operations.delete(key);
        else operations.set(key, structuredClone(observation));
      } else if (envelope.type === "submission_acknowledged") {
        const ack = envelope.acknowledgement;
        acknowledgements.set(
          `${agentSessionRefKey(ack.ref)}\u0000${ack.submissionId}`,
          structuredClone(ack),
        );
      } else {
        const observation = envelope.observation;
        const key = JSON.stringify([
          observation.runnerId,
          observation.workspaceId,
          observation.taskId,
        ]);
        if (
          observation.phase === "settled" &&
          !observation.failure &&
          observation.uncertainDestinations.length === 0 &&
          ((observation.cleanupCompleted && observation.taskClosed) ||
            (!observation.cleanupCompleted &&
              !observation.taskClosed &&
              observation.confirmedDestinations.length === 0))
        )
          completions.delete(key);
        else completions.set(key, structuredClone(observation));
      }
    },
    snapshot: (scope: RunnerWorkspaceRef) => ({
      sessionOperations: [...operations.values()].filter((value) =>
        isInRunnerWorkspace(value.ref, scope),
      ),
      submissionAcknowledgements: [...acknowledgements.values()].filter((value) =>
        isInRunnerWorkspace(value.ref, scope),
      ),
      taskCompletions: [...completions.values()].filter((value) =>
        isInRunnerWorkspace(value, scope),
      ),
      usageLimitAutoResumes: [...autoResumes.values()].filter((value) =>
        isInRunnerWorkspace(value.ref, scope),
      ),
    }),
    /** Retains the auto-resume entry of a session. Returns false when it did not change. */
    autoResume: (ref: AgentSessionLiveRef, autoResume: UsageLimitAutoResume | null): boolean => {
      const key = agentSessionRefKey(ref);
      if (JSON.stringify(autoResumes.get(key) ?? null) === JSON.stringify(autoResume)) return false;
      if (autoResume === null) autoResumes.delete(key);
      else autoResumes.set(key, structuredClone(autoResume));
      return true;
    },
    project: (snapshot: AgentSessionLiveSnapshot): AgentSessionLiveSnapshot => {
      const result = { ...snapshot };
      const key = agentSessionRefKey(snapshot.ref);
      const launch = launches.get(key);
      const approval = approvals.get(key);
      const notices = mcpNotices.get(key);
      if (launch) result.launchFailure = launch;
      if (approval) result.approvalPolicyFailure = approval;
      if (notices && notices.length > 0) result.mcpNotices = notices;
      const requests = hostApprovals.get(key);
      // The tool call of a request keeps the turn active. An idle session ended that call.
      if (requests && (snapshot.activity !== "idle" || snapshot.foregroundTurnActive === true)) {
        // A publication projects a session that a read already projected.
        const added = new Set(requests.map(({ requestId }) => requestId));
        result.pendingApprovals = [
          ...snapshot.pendingApprovals.filter(({ requestId }) => !added.has(requestId)),
          ...requests,
        ];
        if (snapshot.activity !== "waiting_for_question")
          result.activity = "waiting_for_permission";
      }
      const prediction = predictions.get(key)?.prediction;
      if (prediction) result.composerPrediction = prediction;
      return result;
    },
    /** Keeps the composer prediction of a session. Returns false when it did not change. */
    composerPrediction: (
      ref: AgentSessionLiveRef,
      prediction: AgentSessionComposerPrediction | null,
    ): boolean => {
      const key = agentSessionRefKey(ref);
      const previous = predictions.get(key)?.prediction;
      if (previous?.turnId === prediction?.turnId && previous?.text === prediction?.text)
        return false;
      if (prediction === null) predictions.delete(key);
      else predictions.set(key, { ref, prediction });
      return true;
    },
    composerPredictionRefs: (): AgentSessionLiveRef[] =>
      [...predictions.values()].map(({ ref }) => ref),
    setHostApprovals: (
      ref: AgentSessionLiveRef,
      requests: readonly AgentSessionLivePendingApprovalRequest[],
    ) => {
      if (requests.length === 0) hostApprovals.delete(agentSessionRefKey(ref));
      else hostApprovals.set(agentSessionRefKey(ref), requests);
    },
    setMcpNotices: (
      ref: AgentSessionLiveRef,
      notices: ReadonlyArray<SessionMcpNotice>,
    ): boolean => {
      const key = agentSessionRefKey(ref);
      const next = notices.length > 0 ? notices.map((notice) => ({ ...notice })) : null;
      const previous = mcpNotices.get(key) ?? null;
      if (JSON.stringify(previous) === JSON.stringify(next)) return false;
      if (next === null) mcpNotices.delete(key);
      else mcpNotices.set(key, next);
      return true;
    },
    clearMcpNotices: (ref: AgentSessionLiveRef) => mcpNotices.delete(agentSessionRefKey(ref)),
    approvalFailure: (ref: AgentSessionLiveRef, message: string | null, timestamp: string) => {
      if (message === null) approvals.delete(agentSessionRefKey(ref));
      else
        approvals.set(agentSessionRefKey(ref), {
          messageId: `approval-policy:${crypto.randomUUID()}`,
          message,
          timestamp,
        });
    },
    launchFailure: (
      ref: AgentSessionLiveRef,
      failure: NonNullable<AgentSessionLiveSnapshot["launchFailure"]>,
    ) => launches.set(agentSessionRefKey(ref), failure),
    clearLaunchFailure: (ref: AgentSessionLiveRef) => launches.delete(agentSessionRefKey(ref)),
  };
};
