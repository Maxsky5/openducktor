import type {
  OperationFailureResponse,
  RunnerOperationName,
} from "@openducktor/contracts/runner-link";
import { Effect, Exit, Result } from "effect";
import {
  CurrentStartupSteps,
  type StartupSteps,
} from "../../../application/agent-sessions/session-startup-progress";
import { HOST_ERRORS, keepOrWrap, type HostError } from "../../../effect/host-errors";
import type { CheckoutReadPort } from "../../../ports/checkout-read-port";
import { GIT_PORT_ERRORS } from "../../../ports/git-port";
import type { RunnerPort } from "../../../ports/runner-port";
import type { ReadOutcome, WorktreeStartPort } from "../../../ports/worktree-start-port";
import { holdOverLink } from "../link-hold";
import { runnerCaller } from "../link-caller";

const asHostError = keepOrWrap(HOST_ERRORS);
const asGitPortError = keepOrWrap(GIT_PORT_ERRORS);

/** Reads a read outcome of the runner: the value, or the typed error of its failure. */
const decodeOutcome = <Encoded, Value>(
  runner: Pick<RunnerPort, "readError">,
  operation: RunnerOperationName,
  outcome: { ok: true; value: Encoded } | { ok: false; error: OperationFailureResponse },
  decode: (value: Encoded) => Value,
): ReadOutcome<Value> =>
  outcome.ok
    ? Result.succeed(decode(outcome.value))
    : Result.fail(asGitPortError(operation, runner.readError(operation, outcome.error)));

const same = <Value>(value: Value): Value => value;

/** A startup event of a runner operation. */
type StartupEvent =
  | { type: "startup_plan"; steps: Parameters<StartupSteps["plan"]>[0] }
  | { type: "startup_step"; step: Parameters<StartupSteps["step"]>[0] }
  | { type: "startup_phase"; phase: Parameters<StartupSteps["phase"]>[0] };

/** Applies a startup event of the runner to the startup steps of the caller. */
const applyStartupEvent = (steps: StartupSteps | undefined, event: StartupEvent) => {
  if (event.type === "startup_plan") steps?.plan(event.steps);
  else if (event.type === "startup_step") steps?.step(event.step);
  else steps?.phase(event.phase);
};

/**
 * Runs a preparation operation and applies its startup steps to the startup of the caller. It
 * returns at `prepared` and fails at `failed`. The operation keeps running after it, so the result
 * steps of the actions that continue in their terminals still reach the startup. An interruption
 * before the outcome cancels the operation, and the runner then rolls back the preparation.
 */
const runPreparation = <Prepared>(
  runner: Pick<RunnerPort, "readError">,
  operation: RunnerOperationName,
  invoke: (
    onEvent: (
      event:
        | StartupEvent
        | { type: "prepared"; prepared: Prepared }
        | { type: "failed"; failure: OperationFailureResponse },
    ) => void,
  ) => Effect.Effect<unknown, HostError>,
): Effect.Effect<Prepared, HostError> =>
  Effect.gen(function* () {
    const steps = yield* CurrentStartupSteps;
    const { held } = yield* holdOverLink(
      "runner",
      operation,
      (outcome: (exit: Exit.Exit<Prepared, HostError>) => void) =>
        invoke((event) => {
          if (event.type === "prepared") outcome(Exit.succeed(event.prepared));
          else if (event.type === "failed")
            outcome(Exit.fail(asHostError(operation, runner.readError(operation, event.failure))));
          else applyStartupEvent(steps, event);
        }),
    );
    return yield* held;
  });

/** The checkout reads of the runner for the server. Each method is one runner operation. */
export const createRemoteCheckoutReads = (runner: RunnerPort): CheckoutReadPort => {
  const call = runnerCaller(runner, GIT_PORT_ERRORS);
  return {
    validateSessionTarget: (repoPath, target, readContext) =>
      call("checkoutReads.validateSessionTarget", { repoPath, target, readContext }),
    validateTaskSessionDirectory: (input) =>
      runnerCaller(runner, HOST_ERRORS)("checkoutReads.validateTaskSessionDirectory", input).pipe(
        Effect.asVoid,
      ),
    readCommonDirectories: (repoPath, peers) =>
      call("checkoutReads.commonDirectories", { repoPath, peers }),
  };
};

/** The worktree starts of the runner for the server. Each method is one runner operation. */
export const createRemoteWorktreeStart = (runner: RunnerPort): WorktreeStartPort => {
  const host = runnerCaller(runner, HOST_ERRORS);
  /** Calls a rollback and applies its startup steps to the startup of the caller. */
  const withSteps = (
    rollback: (onEvent: (event: StartupEvent) => void) => Effect.Effect<null, HostError>,
  ) =>
    Effect.gen(function* () {
      const steps = yield* CurrentStartupSteps;
      yield* rollback((event) => applyStartupEvent(steps, event));
    });
  return {
    resolveTaskWorktree: (input) => host("worktreeStart.resolveTaskWorktree", input),
    resolveTaskTarget: (input) => host("worktreeStart.resolveTaskTarget", input),
    inspectTask: (input) =>
      host("worktreeStart.inspectTask", input).pipe(
        Effect.map(({ worktree, ...inspection }) => {
          const operation = "worktreeStart.inspectTask";
          return {
            ...inspection,
            worktree:
              worktree === null
                ? null
                : decodeOutcome(runner, operation, worktree, (read) =>
                    read.exists
                      ? {
                          exists: true as const,
                          checkout: decodeOutcome(
                            runner,
                            operation,
                            read.checkout,
                            () => undefined,
                          ),
                        }
                      : {
                          exists: false as const,
                          references: read.references.map(({ reference, exists }) => ({
                            reference,
                            exists: decodeOutcome(runner, operation, exists, same),
                          })),
                          branchRefs: decodeOutcome(runner, operation, read.branchRefs, same),
                        },
                  ),
          };
        }),
      ),
    prepareTask: (input) =>
      runPreparation(runner, "worktreeStart.prepareTask", (onEvent) =>
        host("worktreeStart.prepareTask", input, onEvent),
      ),
    rollbackTask: (input) =>
      withSteps((onEvent) => host("worktreeStart.rollbackTask", input, onEvent)),
    inspectWorkspaceRepository: (input) => host("worktreeStart.inspectWorkspaceRepository", input),
    inspectWorkspaceWorktree: (input) =>
      host("worktreeStart.inspectWorkspaceWorktree", input).pipe(
        Effect.map(({ exists, branchRefs }) => ({
          exists,
          branchRefs:
            branchRefs === null
              ? null
              : decodeOutcome(runner, "worktreeStart.inspectWorkspaceWorktree", branchRefs, same),
        })),
      ),
    prepareWorkspace: (input) =>
      runPreparation(runner, "worktreeStart.prepareWorkspace", (onEvent) =>
        host("worktreeStart.prepareWorkspace", input, onEvent),
      ),
    rollbackWorkspace: (input) =>
      withSteps((onEvent) => host("worktreeStart.rollbackWorkspace", input, onEvent)),
    restoreWorkspace: (input) =>
      runPreparation(runner, "worktreeStart.restoreWorkspace", (onEvent) =>
        host("worktreeStart.restoreWorkspace", input, onEvent),
      ),
    rollbackRestoredWorkspace: (input) =>
      host("worktreeStart.rollbackRestoredWorkspace", input).pipe(Effect.asVoid),
  };
};
