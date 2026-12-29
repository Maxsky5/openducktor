import type { AgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service.types";
import { createSessionFactProducer } from "../../../application/agent-sessions/session-fact-producer";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import { createSessionFactOperationHandlers } from "../../../interface/runner-link/runner/session-fact-operation-handlers";
import type { NodeRunnerLiveInputs } from "../../../adapters/runner-link/runner-side/server-live-inputs";

/**
 * The session facts of the runner. Its live sessions detect the facts that the server saves, such
 * as activity and turns, and journal them. A live publication never waits for the server.
 */
export const createSessionFactRunnerServices = (
  link: Pick<ServerLinkPort, "journal">,
  /** The live sessions of the runner. They exist after the live inputs, so they are read later. */
  live: () => Pick<
    AgentSessionLiveStateService,
    "reportPersistenceFault" | "mayNameWorkspaceSession"
  >,
) => {
  const inputs: Pick<NodeRunnerLiveInputs, "persistence"> = {
    persistence: createSessionFactProducer(link.journal.append, (ref) =>
      live().mayNameWorkspaceSession(ref),
    ),
  };
  return {
    inputs,
    operations: createSessionFactOperationHandlers({ journal: link.journal, live }),
  };
};
