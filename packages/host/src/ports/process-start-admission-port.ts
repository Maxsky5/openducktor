import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

/**
 * The workspace admission of the processes that a runner starts, such as runtimes and terminals.
 * The server owns the admission: a lifecycle action of a workspace, such as a close, refuses the
 * starts in it.
 */
export type ProcessStartAdmissionPort = {
  /**
   * Runs a process start while the workspace admits it. A lifecycle action of the workspace waits
   * until the start ends.
   */
  readonly run: <A, E, R>(
    workspaceId: string,
    start: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | HostError, R>;
  /**
   * Checks that the workspace admits a process start, and holds no start. Input to a running
   * process, such as a terminal write, ends at once, so it uses this check.
   */
  readonly check: (workspaceId: string) => Effect.Effect<void, HostError>;
};
