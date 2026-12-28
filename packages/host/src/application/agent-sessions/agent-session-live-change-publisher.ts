import type { AgentSessionLiveEnvelope, AgentSessionLiveSnapshot } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type {
  AgentSessionComposerPredictionChange,
  AgentSessionLiveAdapterChange,
} from "../../ports/agent-session-live-adapter-port";
import type { createAgentSessionExecutionEpisodes } from "./agent-session-execution-episodes";
import { toAgentSessionLiveEnvelope } from "./agent-session-live-envelope";
import type { CreateAgentSessionLiveStateServiceInput } from "./agent-session-live-state-service.types";
import type { createWorkflowLaunchHold } from "./workflow-launch-hold";

type LiveChangePublisherDependencies = {
  readonly workflowLaunchHold: ReturnType<typeof createWorkflowLaunchHold>;
  readonly executionEpisodes: ReturnType<typeof createAgentSessionExecutionEpisodes>;
  readonly projectSnapshot: (snapshot: AgentSessionLiveSnapshot) => AgentSessionLiveSnapshot;
  readonly publishEnvelopeResult: (
    envelope: AgentSessionLiveEnvelope,
    provenance?: "baseline" | "live",
  ) => Effect.Effect<HostError | null, HostError>;
  readonly batchPublications: CreateAgentSessionLiveStateServiceInput["batchPublications"];
  /** Takes the composer predictions of the runtimes. They never reach clients as envelopes. */
  readonly acceptComposerPrediction: (change: AgentSessionComposerPredictionChange) => void;
};

/**
 * Publishes adapter changes in order, as one batch of publications. A failed fault log of a change
 * does not stop the later changes, and the batch then fails with the first one.
 */
export const createLiveChangePublisher =
  ({
    workflowLaunchHold,
    executionEpisodes,
    projectSnapshot,
    publishEnvelopeResult,
    batchPublications,
    acceptComposerPrediction,
  }: LiveChangePublisherDependencies) =>
  (changes: ReadonlyArray<AgentSessionLiveAdapterChange>): Effect.Effect<void, HostError> => {
    if (changes.length === 0) return Effect.void;
    return batchPublications(
      Effect.gen(function* () {
        let failure: HostError | null = null;
        // Release holds on removal even if an earlier publication fails.
        for (const change of changes) {
          if (change.type === "session_removed") workflowLaunchHold.release(change.ref);
        }
        for (const change of changes) {
          if (change.type === "composer_prediction") {
            acceptComposerPrediction(change);
            continue;
          }
          const projected = workflowLaunchHold.projectChange(change);
          if (!projected) continue;
          // A baseline upsert carries its provenance, so the notifications of the server seed it
          // without an alert.
          const envelope = executionEpisodes.accept(
            projected.type === "session_upsert"
              ? {
                  type: "session_upsert",
                  session: projectSnapshot(projected.snapshot),
                  ...(change.provenance === "baseline" && { provenance: "baseline" as const }),
                }
              : toAgentSessionLiveEnvelope(projected),
          );
          const result = yield* publishEnvelopeResult(envelope, change.provenance);
          failure ??= result;
        }
        if (failure) return yield* Effect.fail(failure);
      }),
    );
  };
