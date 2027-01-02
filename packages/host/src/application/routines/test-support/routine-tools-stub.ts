import { Effect } from "effect";
import type { RoutineTools } from "../routine-tools";

const unexpected = () => Effect.die(new Error("Unexpected Routine tool call."));

/** Routine tools for a test that calls none of them. */
export const unexpectedRoutineTools: RoutineTools = {
  list: unexpected,
  prepare: unexpected,
  commit: unexpected,
};
