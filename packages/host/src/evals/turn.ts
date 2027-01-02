import type { AgentSessionLiveReplyApprovalInput } from "@openducktor/contracts";
import { createHostEventBus } from "../events/host-event-bus";
import { withTimeout } from "../infrastructure/with-timeout";
import type { SecretRedactor } from "../domain/runtimes/secret-redaction";

export type AgentSessionLiveReplyTarget = Omit<AgentSessionLiveReplyApprovalInput, "outcome">;
export type TurnOutcome = { answer: string; nativeSubagents: number };

// A sample owns one host and one parent session. Subscribe before startup so fast turns cannot be lost.
export function observeTurn(
  profileId: string,
  redact: SecretRedactor,
  /** Answers a request to change a Routine. Without it, each approval request fails the turn. */
  onRoutineRequest?: (request: AgentSessionLiveReplyTarget) => void,
) {
  const ready = Promise.withResolvers<Error | null>();
  const done = Promise.withResolvers<Error | TurnOutcome>();
  function fail(message: string) {
    const error = new Error(redact(message));
    ready.resolve(error);
    done.resolve(error);
  }
  const eventBus = createHostEventBus({ report: ({ cause }) => fail(String(cause)) });
  let answer = "";
  const children = new Set<string>();
  const launches = new Set<string>();
  const answered = new Set<string>();
  eventBus.subscribe("openducktor://agent-session-live-event", ({ payload }) => {
    if (payload.type === "fault") fail(payload.message);
    if (payload.type === "session_upsert") {
      const { ref, parentExternalSessionId } = payload.session;
      if (parentExternalSessionId) children.add(ref.externalSessionId);
      const requests = payload.session.pendingApprovals;
      for (const { requestId, routineReview } of requests) {
        if (!onRoutineRequest || !routineReview || answered.has(requestId)) continue;
        answered.add(requestId);
        onRoutineRequest({ ...ref, requestId });
      }
      const approval = requests.find(({ requestId }) => !answered.has(requestId));
      if (approval)
        fail("The turn needs approval for " + (approval.tool?.name ?? approval.requestType));
      if (payload.session.pendingQuestions.length) fail("The turn needs a user answer.");
    }
    if (payload.type !== "transcript_event") return;
    const event = payload.event;
    // A native subagent finishes its own turn before the parent answers.
    if (children.has(event.externalSessionId)) return;
    if (event.type === "assistant_part") {
      const { part } = event;
      // A launch that the runtime refused has no child session.
      if (part.kind === "subagent" && part.externalSessionId) launches.add(part.externalSessionId);
      // Antigravity reports a native subagent as an ordinary tool call.
      if (part.kind === "tool" && part.tool === "invoke_subagent" && part.status === "completed")
        launches.add(part.callId);
    }
    if (event.type === "assistant_message") answer = event.message;
    if (
      event.type === "session_error" ||
      event.type === "turn_error" ||
      event.type === "session_finished"
    )
      fail(event.message);
    if (
      event.type === "session_turn_finished" ||
      (event.type === "session_idle" && event.turnOutcome)
    ) {
      if (event.turnOutcome === "completed")
        done.resolve({ answer, nativeSubagents: launches.size });
      else fail("The turn ended with " + event.turnOutcome);
    }
  });
  eventBus.subscribe("openducktor://runtime-changed", ({ payload }) => {
    if (payload.type !== "runtime_profile_changed" || payload.profile.id !== profileId) return;
    const { status } = payload.profile;
    if (status?.state === "ready") ready.resolve(null);
    if (status?.state === "error") fail(status.failure?.message ?? "Runtime startup failed.");
  });
  return {
    eventBus,
    fail,
    async waitForRuntime() {
      const failure = await withTimeout(
        ready.promise,
        30000,
        "Runtime startup exceeded 30 seconds.",
      );
      if (failure) throw failure;
    },
    async waitForAnswer() {
      const outcome = await withTimeout(
        done.promise,
        120000,
        "The workspace turn exceeded 120 seconds.",
      );
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
}
