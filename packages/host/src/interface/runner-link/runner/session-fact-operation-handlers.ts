import type { SESSION_FACT_OPERATIONS } from "@openducktor/contracts/runner-link";
import type { SessionFactJournalPort } from "../../../ports/server-request-port";
import { Effect } from "effect";
import type { AgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service.types";
import type { OperationHandlers } from "../runner-link-operations";

/** Runs the session fact operations of the server on the runner: the persistence faults and the journal cursor. */
export const createSessionFactOperationHandlers = ({
  journal,
  live,
}: {
  journal: SessionFactJournalPort;
  /** The live sessions of the runner. They exist after the live inputs, so they are read later. */
  live: () => Pick<AgentSessionLiveStateService, "reportPersistenceFault">;
}): OperationHandlers<typeof SESSION_FACT_OPERATIONS> => ({
  "sessionFacts.reportPersistenceFault": ({ ref, message }) =>
    live().reportPersistenceFault(ref, message),
  "journal.readCursor": () => Effect.map(journal.lastCursor(), (cursor) => ({ cursor })),
  "journal.seal": () => Effect.map(journal.seal(), (lastCursor) => ({ lastCursor })),
});
