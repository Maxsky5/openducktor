import { Effect } from "effect";
import { HostValidationError } from "../effect/host-errors";
import type { ProcessStartAdmissionPort } from "../ports/process-start-admission-port";

/**
 * A process start admission in memory. Each workspace admits starts until a test closes it.
 * `calls` keeps each admission in order, such as `run:repo` and `check:repo`.
 */
export const createInMemoryProcessStartAdmission = () => {
  const closed = new Set<string>();
  const calls: string[] = [];
  const admit = (call: "run" | "check", workspaceId: string) =>
    Effect.suspend(() => {
      calls.push(`${call}:${workspaceId}`);
      return closed.has(workspaceId)
        ? Effect.fail(
            new HostValidationError({
              message: `Workspace is closed: ${workspaceId}. Reopen it before using it.`,
              field: "workspaceId",
            }),
          )
        : Effect.void;
    });
  const port: ProcessStartAdmissionPort = {
    run: (workspaceId, start) => admit("run", workspaceId).pipe(Effect.andThen(start)),
    check: (workspaceId) => admit("check", workspaceId),
  };
  return {
    ...port,
    calls,
    close: (workspaceId: string) => {
      closed.add(workspaceId);
    },
    reopen: (workspaceId: string) => {
      closed.delete(workspaceId);
    },
  };
};
