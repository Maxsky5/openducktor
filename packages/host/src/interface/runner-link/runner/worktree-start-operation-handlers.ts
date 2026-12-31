import type { HostErrorResponse } from "@openducktor/contracts";
import type {
  CHECKOUT_READ_OPERATIONS,
  SESSION_WORKTREE_OPERATIONS,
  StartupProgressEvent,
  WORKTREE_START_OPERATIONS,
} from "@openducktor/contracts/runner-link";
import { Effect, Result } from "effect";
import {
  CurrentStartupSteps,
  type StartupSteps,
} from "../../../application/agent-sessions/session-startup-progress";
import type {
  MachineWorktreeStart,
  WorktreePreparation,
} from "../../../application/runner-steps/git/worktree-start";
import type { MachineCheckoutReadPort } from "../../../ports/checkout-read-port";
import type { SessionWorktreeRemovalPort } from "../../../ports/session-worktree-removal-port";
import {
  backgroundStepRelay,
  CurrentBackgroundOperation,
} from "../../../application/operation-progress/background-operation-progress";
import type { ReadOutcome } from "../../../ports/worktree-start-port";
import { encodeRunnerLinkError } from "../runner-link-error-codec";
import type { OperationHandlers } from "../runner-link-operations";

/** A read outcome as JSON: the value, or the error response of its failure. */
const encodeOutcome = <Value, Encoded>(
  outcome: ReadOutcome<Value>,
  encode: (value: Value) => Encoded,
): { ok: true; value: Encoded } | { ok: false; error: HostErrorResponse } =>
  Result.isSuccess(outcome)
    ? { ok: true, value: encode(outcome.success) }
    : { ok: false, error: encodeRunnerLinkError(outcome.failure) };

const same = <Value>(value: Value): Value => value;

/** Startup steps that send each change of the work of a runner operation to the server. */
const stepRelay = (send: (event: StartupProgressEvent) => void): StartupSteps => ({
  step: (step) => send({ type: "startup_step", step }),
  plan: (steps) => send({ type: "startup_plan", steps }),
  phase: (phase) => send({ type: "startup_phase", phase }),
});

/** Sends the startup steps of `work` when the server asked for events. */
const withStartupSteps = <A, E>(
  emit: ((event: StartupProgressEvent) => void) | undefined,
  work: Effect.Effect<A, E>,
) =>
  emit === undefined
    ? work
    : work.pipe(Effect.provideService(CurrentStartupSteps, stepRelay(emit)));

/** An event of a worktree preparation. */
type PreparationEvent<Prepared> =
  | StartupProgressEvent
  | { type: "prepared"; prepared: Prepared }
  | { type: "failed"; failure: HostErrorResponse };

/**
 * Runs one preparation. It sends its startup steps, then `prepared` or `failed`, then the result
 * steps of the actions that continue in their terminals, and it ends when each started action has
 * its result. A cancel or a runner stop before the outcome interrupts the preparation, which rolls
 * back. The server always reads the events of a preparation.
 */
export const runPreparation = <Prepared>(
  emit: ((event: PreparationEvent<Prepared>) => void) | undefined,
  preparation: Effect.Effect<WorktreePreparation<Prepared>>,
) =>
  Effect.gen(function* () {
    const { prepared, actionResults } = yield* withStartupSteps(emit, preparation);
    emit?.(
      Result.isSuccess(prepared)
        ? { type: "prepared", prepared: prepared.success }
        : { type: "failed", failure: encodeRunnerLinkError(prepared.failure) },
    );
    yield* actionResults;
    return null;
  });

/**
 * Runs the checkout reads, the worktree starts, and the session worktree removals of the server
 * with the machine steps of the runner. A worktree start sends its startup steps as operation
 * events, and a removal sends its background steps.
 */
export const createWorktreeStartOperationHandlers = ({
  checkoutReads: reads,
  worktreeStart: starts,
  sessionWorktrees,
}: {
  checkoutReads: MachineCheckoutReadPort;
  worktreeStart: MachineWorktreeStart;
  sessionWorktrees: SessionWorktreeRemovalPort;
}): OperationHandlers<
  typeof CHECKOUT_READ_OPERATIONS &
    typeof WORKTREE_START_OPERATIONS &
    typeof SESSION_WORKTREE_OPERATIONS
> => ({
  "checkoutReads.validateSessionTarget": ({ repoPath, target, readContext }) =>
    reads.validateSessionTarget(repoPath, target, readContext),
  "checkoutReads.validateTaskSessionDirectory": (input) =>
    reads.validateTaskSessionDirectory(input).pipe(Effect.as(null)),
  "checkoutReads.commonDirectories": ({ repoPath, peers }) =>
    reads.readCommonDirectories(repoPath, peers),
  "worktreeStart.resolveTaskWorktree": (input) => starts.resolveTaskWorktree(input),
  "worktreeStart.resolveTaskTarget": (input) => starts.resolveTaskTarget(input),
  "worktreeStart.inspectTask": (input) =>
    starts.inspectTask(input).pipe(
      Effect.map(({ worktree, ...inspection }) => ({
        ...inspection,
        worktree:
          worktree === null
            ? null
            : encodeOutcome(worktree, (read) =>
                read.exists
                  ? { exists: true, checkout: encodeOutcome(read.checkout, () => null) }
                  : {
                      exists: false,
                      ...(read.fetch !== undefined && {
                        fetch: encodeOutcome(read.fetch, () => null),
                      }),
                      references: read.references.map(({ reference, exists }) => ({
                        reference,
                        exists: encodeOutcome(exists, same),
                      })),
                      branchRefs: encodeOutcome(read.branchRefs, same),
                    },
              ),
      })),
    ),
  "worktreeStart.prepareTask": (input, _signal, emit) =>
    runPreparation(emit, starts.prepareTask(input)),
  "worktreeStart.rollbackTask": (input, _signal, emit) =>
    withStartupSteps(emit, starts.rollbackTask(input)),
  "worktreeStart.inspectWorkspaceRepository": (input) =>
    starts.inspectWorkspaceRepository(input).pipe(
      Effect.map(({ fetchFailure, ...inspection }) => ({
        ...inspection,
        fetchFailure: fetchFailure ? encodeRunnerLinkError(fetchFailure) : null,
      })),
    ),
  "worktreeStart.inspectWorkspaceWorktree": (input) =>
    starts.inspectWorkspaceWorktree(input).pipe(
      Effect.map(({ exists, branchRefs }) => ({
        exists,
        branchRefs: branchRefs === null ? null : encodeOutcome(branchRefs, same),
      })),
    ),
  "worktreeStart.prepareWorkspace": (input, _signal, emit) =>
    runPreparation(emit, starts.prepareWorkspace(input)),
  "worktreeStart.rollbackWorkspace": (input, _signal, emit) =>
    withStartupSteps(emit, starts.rollbackWorkspace(input)),
  "worktreeStart.restoreWorkspace": (input, _signal, emit) =>
    runPreparation(emit, starts.restoreWorkspace(input)),
  "worktreeStart.rollbackRestoredWorkspace": (input) => starts.rollbackRestoredWorkspace(input),
  "sessionWorktree.readLeftover": (request) => sessionWorktrees.readLeftover(request),
  "sessionWorktree.remove": (removal, _signal, emit) =>
    emit === undefined
      ? sessionWorktrees.removeSessionWorktree(removal)
      : sessionWorktrees
          .removeSessionWorktree(removal)
          .pipe(Effect.provideService(CurrentBackgroundOperation, backgroundStepRelay(emit))),
});
