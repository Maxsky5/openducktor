import type {
  ATTACHMENT_OPERATIONS,
  QUEUE_ATTACHMENT_OPERATIONS,
  TERMINAL_OPERATIONS,
} from "@openducktor/contracts/runner-link";
import { Effect, type Scope } from "effect";
import type { LocalAttachmentService } from "../../../application/attachments/local-attachment-service";
import type { TerminalCommandService } from "../../../application/terminals/terminal-command";
import type {
  TerminalService,
  TerminalServiceError,
} from "../../../application/terminals/terminal-service";
import type { OperationHandlers } from "../runner-link-operations";
import type { QueueAttachments } from "../../../ports/queue-attachment-port";

/**
 * Runs the terminal operations of the server. A cleanup call holds its cleanup until the server
 * cancels it or the link closes, so new terminals of the owner wait until then.
 */
const createTerminalOperationHandlers = (
  terminals: TerminalService & TerminalCommandService,
): OperationHandlers<typeof TERMINAL_OPERATIONS> => {
  const hold = (
    cleanup: Effect.Effect<{ closedTerminalIds: string[] }, TerminalServiceError, Scope.Scope>,
    emit: ((held: { closedTerminalIds: string[] }) => void) | undefined,
  ) =>
    Effect.scoped(
      cleanup.pipe(
        Effect.tap((held) => Effect.sync(() => emit?.(held))),
        // The cancel of the call or the closed link interrupts this wait and ends the cleanup.
        Effect.andThen(Effect.never),
      ),
    );
  return {
    "terminals.inspectWorkspaceActivity": ({ workspaceId }) =>
      terminals.inspectWorkspaceActivity(workspaceId),
    "terminals.acquireTaskCleanup": (scope, _signal, emit) =>
      hold(terminals.acquireTaskCleanup(scope), emit),
    "terminals.acquireWorkspaceSessionCleanup": (scope, _signal, emit) =>
      hold(terminals.acquireWorkspaceSessionCleanup(scope), emit),
  };
};

/**
 * Runs the terminal, local attachment, and saved queue attachment operations of the server on the
 * runner.
 */
export const createWorkspaceToolOperationHandlers = (
  terminals: TerminalService & TerminalCommandService,
  attachments: Pick<LocalAttachmentService, "resolve">,
  queueFiles: QueueAttachments,
): OperationHandlers<
  typeof ATTACHMENT_OPERATIONS & typeof QUEUE_ATTACHMENT_OPERATIONS & typeof TERMINAL_OPERATIONS
> => ({
  "attachments.resolve": (input) => attachments.resolve(input),
  "queueAttachments.keep": ({ entry, parts }) => queueFiles.keep(entry, parts),
  "queueAttachments.verify": ({ parts }) => queueFiles.verify(parts),
  "queueAttachments.materialize": ({ parts }) => queueFiles.materialize(parts),
  "queueAttachments.prune": ({ entry, parts }) => queueFiles.prune(entry, parts),
  "queueAttachments.removeWorkspace": ({ workspaceId }) => queueFiles.removeWorkspace(workspaceId),
  "queueAttachments.list": () => queueFiles.list(),
  "queueAttachments.sweep": ({ saved }) => queueFiles.sweep(saved),
  ...createTerminalOperationHandlers(terminals),
});
