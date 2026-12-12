import type {
  RepoAction,
  RepoActions,
  TerminalOwnedContext,
  StartupStep,
} from "@openducktor/contracts";
import { Data, Deferred, Effect, Option } from "effect";
import type {
  StartedCommandTerminal,
  TerminalCommandResult,
  TerminalCommandService,
} from "../terminals/terminal-command";
import { TERMINAL_LIMITS } from "../terminals/terminal-limits";
import type { TerminalServiceError } from "../terminals/terminal-service-error";
import type { HostOperationErrorAggregate } from "../../effect/host-errors";
import { actionCommandLines, type RepoActionHasNoCommandError } from "./repo-action-command";
import {
  CurrentStartupSteps,
  startupFailure,
  type StartupSteps,
} from "../agent-sessions/session-startup-progress";

const WAIT_LIMIT_MINUTES = 5;

type ActionOutputFields = {
  readonly actionName: string;
  readonly outputTail: readonly string[];
  readonly message: string;
};

/** A waiting action ended with a non-zero status or a signal. */
export class WorktreeActionExitError extends Data.TaggedError("WorktreeActionExitError")<
  ActionOutputFields & { readonly exitCode: number | null; readonly signal: string | null }
> {}

export class WorktreeActionTimeoutError extends Data.TaggedError("WorktreeActionTimeoutError")<
  ActionOutputFields & { readonly cause?: TerminalServiceError }
> {}

/** The terminal of a waiting action closed before its command ended. */
export class WorktreeActionTerminalClosedError extends Data.TaggedError(
  "WorktreeActionTerminalClosedError",
)<ActionOutputFields> {}

/** The terminal process of a waiting action failed before its command ended. */
export class WorktreeActionTerminalFailedError extends Data.TaggedError(
  "WorktreeActionTerminalFailedError",
)<ActionOutputFields & { readonly reason: string }> {}

export class WorktreeActionStartError extends Data.TaggedError("WorktreeActionStartError")<{
  readonly actionName: string;
  readonly message: string;
  readonly cause: RepoActionHasNoCommandError | TerminalServiceError;
}> {}

type WorktreeActionError =
  | WorktreeActionExitError
  | WorktreeActionStartError
  | WorktreeActionTerminalClosedError
  | WorktreeActionTerminalFailedError
  | WorktreeActionTimeoutError;

/** A rollback kept the worktree and its branch, because an action terminal did not stop. */
export class WorktreeKeptForRunningActionsError extends Data.TaggedError(
  "WorktreeKeptForRunningActionsError",
)<{
  readonly worktreePath: string;
  readonly branch: string;
  readonly terminalIds: readonly string[];
  readonly message: string;
  readonly cause: readonly TerminalServiceError[];
}> {}

export type WorktreeActionTerminals = Pick<
  TerminalCommandService,
  "close" | "readOutputTail" | "startCommandInPreparedTarget"
>;

/** The new worktree that a run sets up. */
type WorktreeActionTarget = { worktreePath: string; branch: string };

type WorktreeActionRunInput = {
  context: TerminalOwnedContext;
  actions: RepoActions;
};

export type WorktreeActionRun = {
  /** Runs the worktree-creation actions in list order and waits for the waiting actions. */
  run(
    input: WorktreeActionRunInput,
  ): Effect.Effect<void, WorktreeActionError | HostOperationErrorAggregate>;
  /** The terminals that the run started, in start order. */
  terminalIds(): string[];
  /**
   * Completes when the run ended and each action that it started reported its result. An action
   * that continues in its terminal reports its result when its command ends or its terminal closes.
   */
  readonly results: Effect.Effect<void>;
};

export type WorktreeActionRunner = {
  /**
   * Creates a run before the worktree setup starts. The run records each terminal from the moment
   * it starts, so a rollback can stop it after a failure or an interruption.
   */
  createRun(target: WorktreeActionTarget): WorktreeActionRun;
  /**
   * Stops the terminals `terminalIds` that a run started, before a rollback removes their
   * worktree. When a terminal does not stop, the rollback must keep the worktree and its branch.
   */
  stopTerminals(
    target: WorktreeActionTarget,
    terminalIds: readonly string[],
  ): Effect.Effect<void, WorktreeKeptForRunningActionsError>;
};

/** Runs the actions in terminals of the embedded runner `runnerId`. */
export const createWorktreeActionRunner = (
  terminals: WorktreeActionTerminals,
  runnerId: string,
): WorktreeActionRunner => ({
  stopTerminals: ({ worktreePath, branch }, terminalIds) =>
    Effect.gen(function* () {
      const [, failures] = yield* Effect.partition(
        terminalIds,
        (terminalId) =>
          terminals.close({ runnerId, terminalId, confirmTerminate: true }).pipe(
            // A terminal that exited after its command is already gone from the host.
            Effect.catchIf(
              (failure) => failure.code === "terminal_not_found",
              () => Effect.void,
            ),
            Effect.mapError((failure) => ({ terminalId, failure })),
          ),
        { concurrency: "unbounded" },
      );
      if (failures.length > 0) {
        return yield* new WorktreeKeptForRunningActionsError({
          worktreePath,
          branch,
          terminalIds: failures.map(({ terminalId }) => terminalId),
          message: `Failed to stop worktree action terminals: ${failures.map(({ failure }) => failure.message).join("; ")}\nOpenDucktor kept the worktree at ${worktreePath} and the branch ${branch}, because an action terminal still runs there. Close that terminal or restart OpenDucktor, then remove the worktree and the branch.`,
          cause: failures.map(({ failure }) => failure),
        });
      }
    }),
  createRun: ({ worktreePath }) => {
    const terminalIds: string[] = [];
    // Each started action reports its result once: when its command ends, or when its terminal
    // closes or fails first.
    const counts = { started: 0, received: 0, running: false };
    const allResults = Deferred.makeUnsafe<void>();
    const settled = () => !counts.running && counts.received >= counts.started;
    const checkResults = () => {
      if (settled()) Deferred.doneUnsafe(allResults, Effect.void);
    };

    // Record the terminal in the same step that starts it, so an interruption cannot hide it. The
    // host starts these terminals, so they do not open the terminal panel.
    const startAction = (
      action: RepoAction,
      context: TerminalOwnedContext,
      progress: StartupSteps | undefined,
    ): Effect.Effect<StartedCommandTerminal, WorktreeActionStartError> => {
      const step = worktreeActionStep(action);
      return actionCommandLines(action).pipe(
        Effect.flatMap((commandLines) =>
          Effect.uninterruptible(
            terminals
              .startCommandInPreparedTarget({
                runnerId,
                context,
                workingDir: worktreePath,
                label: action.name,
                commandLines,
                startedBy: "host",
                onResult: (result) => {
                  const succeeded =
                    result.type === "exited" && result.exitCode === 0 && result.signal === null;
                  const outcome: StartupStep = {
                    ...step,
                    state: succeeded ? "completed" : "failed",
                    details: result.outputTail.slice(),
                    action: { ...step.action, result },
                  };
                  if (!succeeded) {
                    let reason: string;
                    if (result.type === "failed") reason = result.message;
                    else if (result.type === "closed")
                      reason = "stopped because its terminal closed before the command ended.";
                    else
                      reason = `exited with code ${result.exitCode ?? "unknown"}${result.signal ? ` and signal ${result.signal}` : ""}.`;
                    outcome.failure = startupFailure(
                      step.id,
                      actionMessage(action.name, reason, result.outputTail),
                    );
                  }
                  progress?.step(outcome);
                  counts.received += 1;
                  checkResults();
                },
              })
              .pipe(
                Effect.tap((started) =>
                  Effect.sync(() => {
                    terminalIds.push(started.response.ref.terminalId);
                    counts.started += 1;
                    progress?.step({
                      ...step,
                      state: "running",
                      details: action.waitBeforeAgentStart
                        ? []
                        : ["Started. Continues in its terminal after the session is ready."],
                      action: {
                        ...step.action,
                        terminal: started.response.ref,
                      },
                    });
                  }),
                ),
              ),
          ),
        ),
        Effect.mapError(
          (cause) =>
            new WorktreeActionStartError({
              actionName: action.name,
              message: `Worktree action "${action.name}" could not start. ${cause.message}`,
              cause,
            }),
        ),
      );
    };

    const timeoutError = (action: RepoAction, terminalId: string) =>
      terminals.readOutputTail(terminalId, TERMINAL_LIMITS.commandOutputTailLines).pipe(
        Effect.match({
          onSuccess: (outputTail) =>
            new WorktreeActionTimeoutError({
              actionName: action.name,
              outputTail,
              message: actionMessage(action.name, TIMEOUT_SUMMARY, outputTail),
            }),
          onFailure: (cause) =>
            new WorktreeActionTimeoutError({
              actionName: action.name,
              outputTail: [],
              cause,
              message: `${actionMessage(action.name, TIMEOUT_SUMMARY, [])} OpenDucktor could not read its last output: ${cause.message}`,
            }),
        }),
        Effect.flatMap(Effect.fail),
      );

    const awaitAction = (
      action: RepoAction,
      started: StartedCommandTerminal,
    ): Effect.Effect<void, WorktreeActionError> =>
      started.result.pipe(
        Effect.timeoutOption(`${WAIT_LIMIT_MINUTES} minutes`),
        Effect.flatMap(
          Option.match({
            onSome: (result) => requireSuccess(action.name, result),
            onNone: () => timeoutError(action, started.response.ref.terminalId),
          }),
        ),
      );

    return {
      terminalIds: () => [...terminalIds],
      results: Effect.suspend(() => (settled() ? Effect.void : Deferred.await(allResults))),
      run: ({ context, actions }) =>
        Effect.gen(function* () {
          counts.running = true;
          const progress = yield* CurrentStartupSteps;
          const configured = actions.items.filter((action) => action.runOnWorktreeCreate);
          progress?.plan(configured.map(pendingActionStep));
          yield* Effect.forEach(
            configured,
            (action) =>
              startAction(action, context, progress).pipe(
                Effect.flatMap((started) =>
                  action.waitBeforeAgentStart ? awaitAction(action, started) : Effect.void,
                ),
                Effect.tapError((failure) =>
                  Effect.sync(() =>
                    progress?.step({
                      id: `action:${action.id}`,
                      label: action.name,
                      state: "failed",
                      failure: startupFailure(`action:${action.id}`, failure.message),
                    }),
                  ),
                ),
              ),
            { discard: true },
          );
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              counts.running = false;
              checkResults();
            }),
          ),
        ),
    };
  },
});

/** The pending steps of the actions that run on worktree creation, in their run order. */
const pendingActionStep = (action: RepoAction) => ({
  ...worktreeActionStep(action),
  state: "pending" as const,
});

export const plannedWorktreeActionSteps = (actions: { items: readonly RepoAction[] }) =>
  actions.items.filter((action) => action.runOnWorktreeCreate).map(pendingActionStep);

const worktreeActionStep = (
  action: RepoAction,
): Pick<StartupStep, "id" | "label"> & { action: NonNullable<StartupStep["action"]> } => ({
  id: `action:${action.id}`,
  label: action.name,
  action: {
    actionId: action.id,
    command: action.command,
    waitBeforeAgentStart: action.waitBeforeAgentStart,
  },
});

const actionMessage = (actionName: string, summary: string, outputTail: readonly string[]) =>
  `Worktree action "${actionName}" ${summary}${
    outputTail.length > 0 ? `\nLast output:\n${outputTail.join("\n")}` : ""
  }`;

const TIMEOUT_SUMMARY = `did not finish within ${WAIT_LIMIT_MINUTES} minutes. Startup is stopping its terminal before cleanup.`;

const requireSuccess = (
  actionName: string,
  result: TerminalCommandResult,
): Effect.Effect<void, WorktreeActionError> => {
  const { outputTail } = result;
  switch (result.type) {
    case "exited":
      // A signal can end the command while node-pty still reports exit code 0.
      if (result.exitCode === 0 && result.signal === null) return Effect.void;
      return Effect.fail(
        new WorktreeActionExitError({
          actionName,
          exitCode: result.exitCode,
          signal: result.signal,
          outputTail,
          message: actionMessage(
            actionName,
            result.signal === null
              ? `exited with code ${result.exitCode ?? "unknown"}.`
              : `stopped with signal ${result.signal}.`,
            outputTail,
          ),
        }),
      );
    case "closed":
      return Effect.fail(
        new WorktreeActionTerminalClosedError({
          actionName,
          outputTail,
          message: actionMessage(
            actionName,
            "stopped because its terminal closed before the command ended.",
            outputTail,
          ),
        }),
      );
    case "failed":
      return Effect.fail(
        new WorktreeActionTerminalFailedError({
          actionName,
          reason: result.message,
          outputTail,
          message: actionMessage(
            actionName,
            `stopped because its terminal failed. ${result.message}`,
            outputTail,
          ),
        }),
      );
  }
};
