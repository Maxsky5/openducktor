import { backgroundOperationIdSchema, type HostCommandInputRecord } from "@openducktor/contracts";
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

/**
 * Runs a host command. The router checks the command name, and the handler checks the args at
 * runtime. A literal command name gives the result type of the command.
 */
export type EffectHostCommandDispatch = {
  <Command extends HostCommandName>(
    command: Command,
    args?: HostCommandInputRecord,
  ): Effect.Effect<HostCommandResult<Command>, HostCommandHandlerError>;
  (
    command: string,
    args?: HostCommandInputRecord,
  ): Effect.Effect<HostCommandResult, HostCommandHandlerError>;
};
export type EffectHostCommandRouter = {
  dispose(): Effect.Effect<void, HostCommandHandlerError>;
  initialize(): Effect.Effect<void, HostCommandHandlerError>;
  dispatch: EffectHostCommandDispatch;
};
export type HostCommandRouter = {
  dispose(): Promise<void>;
  initialize(): Promise<void>;
  dispatch<Command extends HostCommandName>(
    command: Command,
    args?: HostCommandInputRecord,
  ): Promise<HostCommandResult<Command>>;
  dispatch(command: string, args?: HostCommandInputRecord): Promise<HostCommandResult>;
};
export type CreateHostCommandRouterInput = {
  /** A runner accepts only its own commands. A server admits work through its registry. */
  runnerId?: string;
  admit?: <A, E>(
    command: HostCommandName,
    args: HostCommandArgs,
    work: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | HostError>;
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
  admit,
  dispose,
  initialize,
  handlers,
  trackCommand,
  trackBackgroundOperation,
}: CreateHostCommandRouterInput): EffectHostCommandRouter => {
  function dispatch<Command extends HostCommandName>(
    command: Command,
    args?: HostCommandInputRecord,
  ): Effect.Effect<HostCommandResult<Command>, HostCommandHandlerError>;
  function dispatch(
    command: string,
    args?: HostCommandInputRecord,
  ): Effect.Effect<HostCommandResult, HostCommandHandlerError>;
  function dispatch(
    command: string,
    args?: HostCommandInputRecord,
  ): Effect.Effect<HostCommandResult, HostCommandHandlerError> {
    return Effect.gen(function* () {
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
      if (
        runnerId !== undefined &&
        args &&
        Object.hasOwn(args, "runnerId") &&
        args.runnerId !== runnerId
      )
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
      return yield* (admit ? admit(hostCommand, input, tracked) : tracked).pipe(
        Effect.withSpan("host.command", { attributes: { command: hostCommand } }),
      );
    });
  }

  return {
    dispose() {
      return (dispose ? dispose() : Effect.void).pipe(Effect.withSpan("host.dispose"));
    },
    initialize() {
      return (initialize ? initialize() : Effect.void).pipe(Effect.withSpan("host.initialize"));
    },
    dispatch,
  };
};

export const toPromiseHostCommandRouter = (router: EffectHostCommandRouter): HostCommandRouter => {
  function dispatch<Command extends HostCommandName>(
    command: Command,
    args?: HostCommandInputRecord,
  ): Promise<HostCommandResult<Command>>;
  function dispatch(command: string, args?: HostCommandInputRecord): Promise<HostCommandResult>;
  function dispatch(command: string, args?: HostCommandInputRecord): Promise<HostCommandResult> {
    return runBoundary(router.dispatch(command, args));
  }

  return {
    async dispose() {
      await runBoundary(router.dispose());
    },
    async initialize() {
      await runBoundary(router.initialize());
    },
    dispatch,
  };
};
