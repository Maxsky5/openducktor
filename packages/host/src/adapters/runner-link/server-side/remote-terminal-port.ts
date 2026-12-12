import { Effect } from "effect";
import {
  TerminalServiceError,
  type TerminalService,
} from "../../../application/terminals/terminal-service";
import { keepOr } from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import { holdOverLink } from "../link-hold";

/** The terminals of the runner that server use cases reach: activity checks and cleanups. */
export type RemoteTerminalPort = Pick<
  TerminalService,
  "inspectWorkspaceActivity" | "acquireTaskCleanup" | "acquireWorkspaceSessionCleanup"
>;

// A terminal error of the runner keeps its class, so task cleanup still reads the terminals that
// it closed. Another failure, such as a broken link, becomes a terminal protocol error.
const asTerminalError = (operation: TerminalServiceError["operation"]) =>
  keepOr(
    TerminalServiceError,
    (failure) =>
      new TerminalServiceError({
        code: "protocol_error",
        operation,
        message: failure.message,
        cause: failure,
      }),
  );

/** The terminals that a terminal cleanup of the runner closed. */
type HeldCleanup = { closedTerminalIds: string[] };

/**
 * The terminals of the runner for the server. A cleanup is one held call: the runner keeps new
 * terminals of the owner out until the scope of the caller closes and cancels the call.
 */
export const createRemoteTerminalPort = (runner: RunnerPort): RemoteTerminalPort => {
  const cleanup = (
    operation: "terminals.acquireTaskCleanup" | "terminals.acquireWorkspaceSessionCleanup",
    errorOperation: TerminalServiceError["operation"],
    call: (held: (value: HeldCleanup) => void) => Effect.Effect<unknown, Error>,
  ) =>
    Effect.acquireRelease(holdOverLink("runner", operation, call), ({ release }) => release).pipe(
      Effect.map(({ held }) => held),
      Effect.mapError(asTerminalError(errorOperation)),
    );
  return {
    inspectWorkspaceActivity: (workspaceId) =>
      runner
        .invoke("terminals.inspectWorkspaceActivity", { workspaceId })
        .pipe(Effect.mapError(asTerminalError("list"))),
    acquireTaskCleanup: ({ workspaceId, taskIds }) =>
      cleanup("terminals.acquireTaskCleanup", "close_by_task", (held) =>
        runner.invoke("terminals.acquireTaskCleanup", { workspaceId, taskIds }, { onEvent: held }),
      ),
    acquireWorkspaceSessionCleanup: ({ workspaceId, sessionId }) =>
      cleanup("terminals.acquireWorkspaceSessionCleanup", "close_by_workspace_session", (held) =>
        runner.invoke(
          "terminals.acquireWorkspaceSessionCleanup",
          { workspaceId, sessionId },
          { onEvent: held },
        ),
      ),
  };
};
