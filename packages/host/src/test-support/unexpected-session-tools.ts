import { Effect } from "effect";
import type { SessionTools } from "../application/session-directory/session-tools";

const unexpected = () => Effect.die(new Error("This test never runs a session tool."));

/** Session tools for a bridge test that runs no session tool. */
export const unexpectedSessionTools: SessionTools = {
  list: unexpected,
  read: unexpected,
  send: unexpected,
  wait: unexpected,
};
