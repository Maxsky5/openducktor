import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentSessionLiveSnapshot,
  SessionMcpNotice,
  SessionOperationObservation,
  SubmissionAcknowledgement,
  TaskCompletionObservation,
  UsageLimitAutoResume,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";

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
  const mcpNotices = new Map<string, SessionMcpNotice[]>();
  const operations = new Map<string, SessionOperationObservation>();
  const acknowledgements = new Map<string, SubmissionAcknowledgement>();
  const completions = new Map<string, TaskCompletionObservation>();
  const autoResumes = new Map<string, UsageLimitAutoResume>();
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
          observation.workspaceId,
          observation.repoPath,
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
    snapshot: (repoPath: string) => ({
      sessionOperations: [...operations.values()].filter(
        (value) => value.ref.repoPath === repoPath,
      ),
      submissionAcknowledgements: [...acknowledgements.values()].filter(
        (value) => value.ref.repoPath === repoPath,
      ),
      taskCompletions: [...completions.values()].filter((value) => value.repoPath === repoPath),
      usageLimitAutoResumes: [...autoResumes.values()].filter(
        (value) => value.ref.repoPath === repoPath,
      ),
    }),
    hasScheduledAutoResume: (key: string) => {
      const entry = autoResumes.get(key);
      return entry !== undefined && entry.state !== "failed";
    },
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
      return result;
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
