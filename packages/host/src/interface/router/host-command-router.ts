import {
  backgroundOperationIdSchema,
  type HostCommandInputRecord,
  type HostCommandInvokeArgs,
} from "@openducktor/contracts";
import { Effect, Exit } from "effect";
import type { RuntimeQueryError } from "../../ports/runtime-query-error";
import type { FilesystemListDirectoryError } from "../../application/filesystem/filesystem-service";
import { WorkspaceTextFileWriteError } from "../../application/filesystem/workspace-text-file-service";
import type { TerminalServiceError } from "../../application/terminals/terminal-service-error";
import type { BrowserServiceError } from "../../application/browser/browser-service-error";
import type { TaskPolicyError } from "../../domain/task/task-policy-error";
import type { HostError } from "../../effect/host-errors";
import {
  causeToHostBoundaryError,
  HostOperationError,
  HostResourceError,
  HostValidationError,
  isHostError,
} from "../../effect/host-errors";
import { TaskAssetError } from "../../effect/task-asset-error";
import type { CodexSessionHistoryError } from "../../ports/codex-session-history-error";
import {
  GitProviderCapabilityError,
  GitProviderRepositoryError,
  GitProviderResolutionError,
} from "../../ports/git-provider-errors";
import type { HostCommandArgs } from "../commands/command-inputs";
import { type HostCommandName, parseHostCommandName } from "../commands/host-command-registry";
import type { HostCommandResultMap } from "./host-command-contract-map";

export type HostCommandResult<Command extends HostCommandName = HostCommandName> =
  HostCommandResultMap[Command];
export type { HostCommandArgs } from "../commands/command-inputs";
export type HostCommandHandlerError =
  | BrowserServiceError
  | RuntimeQueryError
  | CodexSessionHistoryError
  | FilesystemListDirectoryError
  | GitProviderCapabilityError
  | GitProviderRepositoryError
  | GitProviderResolutionError
  | HostError
  | TaskAssetError
  | TaskPolicyError
  | TerminalServiceError
  | WorkspaceTextFileWriteError;

export type HostCommandHandlerDefinitions = Partial<
  Record<HostCommandName, (args: HostCommandArgs) => void>
>;
type HostCommandHandler<Command extends HostCommandName> = (
  args: HostCommandArgs,
) => Effect.Effect<HostCommandResult<Command>, HostCommandHandlerError>;
type HostCommandHandlers = {
  [Command in HostCommandName]?: HostCommandHandler<Command>;
};

/** Runs a command that a client sent. The router checks its name, and the handler its args. */
export type EffectHostCommandDispatch = (
  command: string,
  args?: HostCommandInputRecord,
) => Effect.Effect<HostCommandResult, HostCommandHandlerError>;
/** Runs a command of in-process code. The compiler checks its args against the contract. */
export type EffectHostCommandInvoke = <Command extends HostCommandName>(
  command: Command,
  ...args: HostCommandInvokeArgs<Command>
) => Effect.Effect<HostCommandResult<Command>, HostCommandHandlerError>;
export type EffectHostCommandRouter = {
  dispose(): Effect.Effect<void, HostCommandHandlerError>;
  initialize(): Effect.Effect<void, HostCommandHandlerError>;
  dispatch: EffectHostCommandDispatch;
  invoke: EffectHostCommandInvoke;
};
export type HostCommandRouter = {
  dispose(): Promise<void>;
  initialize(): Promise<void>;
  dispatch(command: string, args?: HostCommandInputRecord): Promise<HostCommandResult>;
  invoke<Command extends HostCommandName>(
    command: Command,
    ...args: HostCommandInvokeArgs<Command>
  ): Promise<HostCommandResult<Command>>;
};
/** The typed view of a dispatch, so a wrapper of the dispatch also wraps each in-process call. */
export const effectHostCommandInvoke = (
  dispatch: EffectHostCommandDispatch,
): EffectHostCommandInvoke => {
  function invoke<Command extends HostCommandName>(
    command: Command,
    ...args: HostCommandInvokeArgs<Command>
  ): Effect.Effect<HostCommandResult<Command>, HostCommandHandlerError>;
  function invoke(
    command: HostCommandName,
    args?: HostCommandInputRecord,
  ): Effect.Effect<HostCommandResult, HostCommandHandlerError> {
    return dispatch(command, args);
  }
  return invoke;
};
/** A router with another dispatch. Its `invoke` runs through the same dispatch. */
export const withHostCommandDispatch = <Router extends EffectHostCommandRouter>(
  router: Router,
  dispatch: EffectHostCommandDispatch,
): Router => ({ ...router, dispatch, invoke: effectHostCommandInvoke(dispatch) });
export type CreateHostCommandRouterInput = {
  /** The embedded runner. A command that names another runner fails. */
  runnerId: string;
  dispose?: () => Effect.Effect<void, HostCommandHandlerError>;
  initialize?: () => Effect.Effect<void, HostCommandHandlerError>;
  handlers: HostCommandHandlers;
  trackBackgroundOperation?: <A, E>(
    command: HostCommandName,
    args: HostCommandArgs,
    operationId: string,
    work: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | HostError>;
  trackCommand?: <A, E>(
    command: string,
    args: HostCommandArgs,
    work: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | HostError>;
};
const backgroundCommands = new Set<HostCommandName>([
  "task_delete",
  "task_reset",
  "task_apply_event",
  "task_close",
  "task_worktree_remove",
  "task_pull_request_link_merged",
  "workspace_session_archive",
]);

const toHostCommandHandlerError = (
  cause: unknown,
  command: HostCommandName,
): HostCommandHandlerError => {
  if (isHostError(cause)) {
    return cause;
  }
  if (
    cause instanceof GitProviderCapabilityError ||
    cause instanceof GitProviderRepositoryError ||
    cause instanceof GitProviderResolutionError
  ) {
    return cause;
  }
  if (cause instanceof TaskAssetError) {
    return cause;
  }
  if (cause instanceof WorkspaceTextFileWriteError) {
    return cause;
  }
  return new HostOperationError({
    operation: "host-command-router.invoke",
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
    details: { command },
  });
};

const runBoundary = async <A>(effect: Effect.Effect<A, HostCommandHandlerError>): Promise<A> => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  throw causeToHostBoundaryError(exit.cause);
};

export const createEffectHostCommandRouter = ({
  runnerId,
  dispose,
  initialize,
  handlers,
  trackCommand,
  trackBackgroundOperation,
}: CreateHostCommandRouterInput): EffectHostCommandRouter => {
  const dispatch: EffectHostCommandDispatch = (command, args) =>
    Effect.gen(function* () {
      const hostCommand = yield* Effect.try({
        try: () => parseHostCommandName(command),
        catch: (cause) =>
          isHostError(cause)
            ? cause
            : new HostResourceError({
                message: cause instanceof Error ? cause.message : String(cause),
                resource: "host-command-name",
                operation: "host-command-router.parse",
                cause,
                details: { command },
              }),
      });
      const handler = handlers[hostCommand];
      if (!handler) {
        return yield* Effect.fail(
          new HostResourceError({
            message: `OpenDucktor TypeScript host command is not registered: ${hostCommand}`,
            resource: "host-command-handler",
            operation: "host-command-router.invoke",
            details: { command: hostCommand },
          }),
        );
      }
      if (args && Object.hasOwn(args, "runnerId") && args.runnerId !== runnerId)
        return yield* new HostValidationError({
          field: "runnerId",
          message: `Runner ${String(args.runnerId)} is not available on this host. Reload the workspace and retry.`,
          details: { command: hostCommand },
        });
      let input = args;
      let operationId: string | undefined;
      if (args && Object.hasOwn(args, "operationId")) {
        const parsed = backgroundOperationIdSchema.safeParse(args.operationId);
        if (!parsed.success || !trackBackgroundOperation || !backgroundCommands.has(hostCommand))
          return yield* new HostValidationError({
            field: "operationId",
            message: `Invalid background operation metadata for ${hostCommand}.`,
          });
        const { operationId: _operationId, ...commandInput } = args;
        input = commandInput;
        operationId = parsed.data;
      }
      const parseHandler = Effect.try({
        try: () => handler(input),
        catch: (cause) => toHostCommandHandlerError(cause, hostCommand),
      });
      const runCommand = (work: Effect.Effect<HostCommandResult, HostCommandHandlerError>) =>
        trackCommand ? trackCommand(hostCommand, input, work) : work;
      const tracked =
        operationId && trackBackgroundOperation
          ? trackBackgroundOperation(
              hostCommand,
              input,
              operationId,
              parseHandler.pipe(Effect.flatten),
            )
          : parseHandler.pipe(Effect.flatMap(runCommand));
      return yield* tracked.pipe(
        Effect.withSpan("host.command", { attributes: { command: hostCommand } }),
      );
    });

  return {
    dispose() {
      return (dispose ? dispose() : Effect.void).pipe(Effect.withSpan("host.dispose"));
    },
    initialize() {
      return (initialize ? initialize() : Effect.void).pipe(Effect.withSpan("host.initialize"));
    },
    dispatch,
    invoke: effectHostCommandInvoke(dispatch),
  };
};

export const toPromiseHostCommandRouter = (router: EffectHostCommandRouter): HostCommandRouter => {
  function invoke<Command extends HostCommandName>(
    command: Command,
    ...args: HostCommandInvokeArgs<Command>
  ): Promise<HostCommandResult<Command>>;
  function invoke(command: HostCommandName, args?: HostCommandInputRecord) {
    return runBoundary(router.dispatch(command, args));
  }

  return {
    async dispose() {
      await runBoundary(router.dispose());
    },
    async initialize() {
      await runBoundary(router.initialize());
    },
    dispatch: (command, args) => runBoundary(router.dispatch(command, args)),
    invoke,
  };
};
