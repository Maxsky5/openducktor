import { createHostEventBus } from "../events/host-event-bus";
import { withTimeout } from "../infrastructure/with-timeout";
import type { SecretRedactor } from "../domain/runtimes/secret-redaction";

// A sample owns one host and one parent session. Subscribe before startup so fast turns cannot be lost.
export function observeTurn(profileId: string, redact: SecretRedactor) {
  const ready = Promise.withResolvers<Error | null>();
  const done = Promise.withResolvers<Error | string>();
  function fail(message: string) {
    const error = new Error(redact(message));
    ready.resolve(error);
    done.resolve(error);
  }
  const eventBus = createHostEventBus({ report: ({ cause }) => fail(String(cause)) });
  let answer = "";
  eventBus.subscribe("openducktor://agent-session-live-event", ({ payload }) => {
    if (payload.type === "fault") fail(payload.message);
    if (payload.type === "session_upsert") {
      const approval = payload.session.pendingApprovals[0];
      if (approval)
        fail("The turn needs approval for " + (approval.tool?.name ?? approval.requestType));
      if (payload.session.pendingQuestions.length) fail("The turn needs a user answer.");
    }
    if (payload.type !== "transcript_event") return;
    const event = payload.event;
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
      if (event.turnOutcome === "completed") done.resolve(answer);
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
