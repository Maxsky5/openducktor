import { Effect } from "effect";
import type { RoutineApprovals } from "../../../ports/routine-approvals-port";

/** Approvals for a test whose agent changes no Routine. */
export const unexpectedRoutineApprovals: RoutineApprovals = {
  approveCall: () => Effect.die(new Error("Unexpected Routine approval.")),
};
