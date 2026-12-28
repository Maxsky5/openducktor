import { requireShared } from "../workspaces/shared-repo-settings-reads";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";
import {
  type TerminalCloseRequest,
  type TerminalContext,
  type TerminalCreateRequest,
  type TerminalCreateResponse,
  type TerminalListFilter,
  type TerminalListResponse,
  type TerminalPreparePathInputRequest,
  type TerminalPreparePathInputResponse,
  type TerminalStartedBy,
  type TerminalSummary,
  type TerminalRestartRequest,
  type TerminalRestartResponse,
  terminalRestartRequestSchema,
  type TerminalActivityMessage,
  terminalCloseRequestSchema,
  terminalCreateRequestSchema,
  terminalListFilterSchema,
  terminalPreparePathInputRequestSchema,
} from "@openducktor/contracts";
import { Effect, type Scope } from "effect";
import type { TerminalGrid, TerminalPtyPort } from "../../ports/terminal-pty-port";
import { createTerminalAdmission, type TerminalAdmissionReservation } from "./terminal-admission";
import type {
  StartedCommandTerminal,
  TerminalCommandRequest,
  TerminalCommandService,
} from "./terminal-command";
import { type TerminalTaskScope, type TerminalWorkspaceSessionScope } from "./terminal-context";
import {
  createTerminalLaunchPolicy,
  type TerminalLaunchEnvironmentPort,
} from "./terminal-launch-policy";
import { TerminalServiceError } from "./terminal-service-error";
import {
  createTerminalSessionEngine,
  type TerminalSessionAttachInput,
  type TerminalWorkspaceActivity,
} from "./terminal-session-engine";
import type { TerminalTitleSettlementScheduler } from "./terminal-title-settler";
import type { ProcessStartAdmissionPort } from "../../ports/process-start-admission-port";
import { createTerminalTargetResolver, type TerminalTargetServices } from "./terminal-target";

const DEFAULT_GRID: TerminalGrid = { columns: 80, rows: 24 };

type TerminalAttachInput = TerminalSessionAttachInput;

export type TerminalListObserver = {
  snapshot(list: TerminalListResponse): void;
  updated(summary: TerminalSummary, revision: number): void;
  removed(terminalId: string, revision: number): void;
};

type TerminalCloseByTaskResult = { closedTerminalIds: string[] };

export type TerminalService = {
  /** The runner that runs the terminals. Each terminal frame of a client names it. */
  readonly runnerId: string;
  readonly hostInstanceId: string;
  create(input: TerminalCreateRequest): Effect.Effect<TerminalCreateResponse, TerminalServiceError>;
  list(filter: TerminalListFilter): Effect.Effect<TerminalListResponse, TerminalServiceError>;
  observeActivity(listener: (message: TerminalActivityMessage) => void): Effect.Effect<() => void>;
  observeList(
    filter: TerminalListFilter,
    observer: TerminalListObserver,
  ): Effect.Effect<() => void, TerminalServiceError>;
  inspectWorkspaceActivity(
    workspaceId: string,
  ): Effect.Effect<TerminalWorkspaceActivity, TerminalServiceError>;
  preparePathInput(
    input: TerminalPreparePathInputRequest,
  ): Effect.Effect<TerminalPreparePathInputResponse, TerminalServiceError>;
  attach(input: TerminalAttachInput): Effect.Effect<void, TerminalServiceError>;
  write(terminalId: string, data: Uint8Array): Effect.Effect<void, TerminalServiceError>;
  resize(terminalId: string, grid: TerminalGrid): Effect.Effect<void, TerminalServiceError>;
  acknowledge(
    terminalId: string,
    attachmentId: string,
    sequenceEnd: number,
  ): Effect.Effect<void, TerminalServiceError>;
  detach(terminalId: string, attachmentId: string): Effect.Effect<void, TerminalServiceError>;
  restart(
    input: TerminalRestartRequest,
  ): Effect.Effect<TerminalRestartResponse, TerminalServiceError>;
  close(input: TerminalCloseRequest): Effect.Effect<TerminalListResponse, TerminalServiceError>;
  closeByTaskScope(
    scope: TerminalTaskScope,
  ): Effect.Effect<TerminalCloseByTaskResult, TerminalServiceError>;
  acquireTaskCleanup(
    scope: TerminalTaskScope,
  ): Effect.Effect<TerminalCloseByTaskResult, TerminalServiceError, Scope.Scope>;
  /** The IDs of the terminals of a Workspace Session or its draft that run a command. */
  listBusyInWorkspaceSession(
    scope: TerminalWorkspaceSessionScope,
  ): Effect.Effect<string[], TerminalServiceError>;
  acquireWorkspaceSessionCleanup(
    scope: TerminalWorkspaceSessionScope,
  ): Effect.Effect<TerminalCloseByTaskResult, TerminalServiceError, Scope.Scope>;
  dispose(): Effect.Effect<void, TerminalServiceError>;
};

type CreateTerminalServiceInput = TerminalTargetServices &
  Pick<WorkspaceSettingsService, "readRepoSettings"> & {
    runnerId: string;
    /** The workspace admission of each terminal start and write. */
    processStartAdmission: ProcessStartAdmissionPort;
    ptyPort: TerminalPtyPort;
    launchEnvironment: TerminalLaunchEnvironmentPort;
    now?: () => Date;
    idFactory?: () => string;
    hostInstanceIdFactory?: () => string;
    scheduleTitleSettlement?: TerminalTitleSettlementScheduler;
  };

export const createTerminalService = ({
  readRepoSettings,
  runnerId,
  processStartAdmission,
  filesystem,
  git,
  taskWorktrees,
  workspaceSessions,
  ptyPort,
  launchEnvironment,
  now = () => new Date(),
  idFactory = () => globalThis.crypto.randomUUID(),
  hostInstanceIdFactory = () => globalThis.crypto.randomUUID(),
  scheduleTitleSettlement,
}: CreateTerminalServiceInput): Effect.Effect<TerminalService & TerminalCommandService> =>
  Effect.sync(() => {
    const hostInstanceId = hostInstanceIdFactory();
    const engineInput: Parameters<typeof createTerminalSessionEngine>[0] = {
      runnerId,
      hostInstanceId,
      now,
      ptyPort,
    };
    if (scheduleTitleSettlement) {
      engineInput.scheduleTitleSettlement = scheduleTitleSettlement;
    }
    const engine = createTerminalSessionEngine(engineInput);
    const launch = createTerminalLaunchPolicy({ filesystem, environment: launchEnvironment });
    const variables = (context: TerminalContext) =>
      "workspaceId" in context
        ? readRepoSettings(context.workspaceId).pipe(
            Effect.flatMap((read) => requireShared(read, ["environment"])),
            Effect.map((repo) => repo.environment),
            Effect.mapError(
              (cause) =>
                new TerminalServiceError({
                  code: "invalid_input",
                  operation: "create",
                  message: cause.message,
                  cause,
                }),
            ),
          )
        : Effect.succeed({});
    const admission = createTerminalAdmission({
      countLive: engine.countLive,
      countLiveForContext: engine.countLiveForContext,
    });
    const target = createTerminalTargetResolver({
      filesystem,
      git,
      taskWorktrees,
      workspaceSessions,
    });
    const parseListFilter = (rawFilter: TerminalListFilter) =>
      Effect.sync(() => terminalListFilterSchema.parse(rawFilter));

    // Task contexts bind after target resolution finds their worktree.
    const withCreationReservation = <A>(
      context: TerminalContext,
      use: (reservation: TerminalAdmissionReservation) => Effect.Effect<A, TerminalServiceError>,
      options?: Parameters<typeof admission.beginCreation>[1],
    ): Effect.Effect<A, TerminalServiceError> =>
      Effect.acquireUseRelease(
        admission.beginCreation("taskId" in context ? undefined : context, options),
        use,
        (reservation) => Effect.sync(() => reservation.release()),
      );

    const newSummary = (
      context: TerminalContext,
      label: string,
      initialWorkingDir: string,
      startedBy: TerminalStartedBy,
    ): TerminalSummary => ({
      terminalId: idFactory(),
      label,
      context,
      initialWorkingDir,
      createdAt: now().toISOString(),
      lifecycle: "starting",
      exit: null,
      startedBy,
    });

    // A workspace owner starts processes only while its workspace accepts them.
    const withRepositoryAdmission = <A>(
      context: TerminalContext,
      operation: "create" | "start_command" | "restart",
      start: Effect.Effect<A, TerminalServiceError>,
    ): Effect.Effect<A, TerminalServiceError> => {
      if (!("workspaceId" in context)) return start;
      return processStartAdmission.run(context.workspaceId, start).pipe(
        Effect.mapError((cause) =>
          cause instanceof TerminalServiceError
            ? cause
            : new TerminalServiceError({
                code: "invalid_input",
                operation,
                message: cause.message,
                cause,
              }),
        ),
      );
    };

    const startShellTerminal = (
      reservation: TerminalAdmissionReservation,
      context: TerminalContext,
      workingDir: string,
    ): Effect.Effect<TerminalCreateResponse, TerminalServiceError> =>
      withRepositoryAdmission(
        context,
        "create",
        Effect.gen(function* () {
          yield* reservation.bind(context);
          const plan = yield* launch.shell(
            { runnerId, workingDir, context },
            DEFAULT_GRID,
            yield* variables(context),
          );
          return yield* engine.startShell(newSummary(context, plan.cwd, plan.cwd, "user"), plan);
        }),
      );

    const startCommandTerminal = (
      reservation: TerminalAdmissionReservation,
      request: TerminalCommandRequest,
    ): Effect.Effect<StartedCommandTerminal, TerminalServiceError> =>
      withRepositoryAdmission(
        request.context,
        "start_command",
        Effect.gen(function* () {
          yield* reservation.bind(request.context);
          const plans = yield* launch.command(
            request,
            DEFAULT_GRID,
            request.commandLines,
            request.environment,
          );
          return yield* engine.startCommand(
            newSummary(request.context, request.label, plans.shell.cwd, request.startedBy),
            request,
            plans,
          );
        }),
      );

    const service: TerminalService & TerminalCommandService = {
      runnerId,
      hostInstanceId,
      create: (rawInput) =>
        Effect.gen(function* () {
          const input = terminalCreateRequestSchema.parse(rawInput);
          return yield* withCreationReservation(input.context, (reservation) =>
            Effect.gen(function* () {
              const { context, workingDir } = yield* target.resolve(input);
              return yield* startShellTerminal(reservation, context, workingDir);
            }),
          );
        }),
      startCommand: (request) =>
        withCreationReservation(request.context, (reservation) =>
          Effect.gen(function* () {
            const resolved = yield* target.resolveOwned(request);
            return yield* startCommandTerminal(reservation, { ...request, ...resolved });
          }),
        ),
      startCommandInPreparedTarget: (request) =>
        // The draft of a new session can fill the session limit before its worktree actions start.
        withCreationReservation(
          request.context,
          (reservation) => startCommandTerminal(reservation, request),
          { exceedsSessionLimit: true },
        ),
      readOutputTail: engine.readOutputTail,
      list: (rawFilter) =>
        Effect.gen(function* () {
          const filter = yield* parseListFilter(rawFilter);
          return { hostInstanceId, ...engine.listSnapshot(filter) };
        }),
      observeActivity: (listener) => Effect.sync(() => engine.observeActivity(listener)),
      observeList: (rawFilter, observer) =>
        Effect.gen(function* () {
          const filter = yield* parseListFilter(rawFilter);
          return engine.observeList(filter, {
            ...observer,
            snapshot: (list) => observer.snapshot({ hostInstanceId, ...list }),
          });
        }),
      inspectWorkspaceActivity: engine.inspectWorkspaceActivity,
      preparePathInput: (rawInput) =>
        Effect.gen(function* () {
          const input = terminalPreparePathInputRequestSchema.parse(rawInput);
          const text = yield* engine.preparePathInput(input.terminalId, input.paths);
          return { text };
        }),
      attach: engine.attach,
      write: (terminalId, data) =>
        Effect.gen(function* () {
          const context = engine.getContext(terminalId);
          if (context && "workspaceId" in context) {
            yield* processStartAdmission.check(context.workspaceId).pipe(
              Effect.mapError(
                (cause) =>
                  new TerminalServiceError({
                    code: "invalid_input",
                    operation: "write",
                    message: cause.message,
                    cause,
                    terminalId,
                  }),
              ),
            );
          }
          return yield* engine.write(terminalId, data);
        }),
      restart: (rawInput) =>
        Effect.gen(function* () {
          const input = terminalRestartRequestSchema.parse(rawInput);
          const context = engine.getContext(input.terminalId);
          const restart = engine.restart(input.terminalId, input.expectedCommand);
          yield* context ? withRepositoryAdmission(context, "restart", restart) : restart;
          return { restarted: true as const };
        }),
      resize: engine.resize,
      acknowledge: engine.acknowledge,
      detach: engine.detach,
      close: (rawInput) =>
        Effect.gen(function* () {
          const input = terminalCloseRequestSchema.parse(rawInput);
          const list = yield* engine.close(input.terminalId, input.confirmTerminate);
          return { hostInstanceId, ...list };
        }),
      closeByTaskScope: (scope) =>
        Effect.gen(function* () {
          const closedTerminalIds = yield* engine.closeByTaskScope(scope);
          return { closedTerminalIds };
        }),
      acquireTaskCleanup: (scope) =>
        Effect.gen(function* () {
          const cleanupLease = yield* Effect.acquireRelease(
            Effect.acquireUseRelease(
              admission.beginTaskCleanupPreparation(),
              () => admission.acquireTaskCleanupLease(scope),
              (preparation) => Effect.sync(() => preparation.release()),
            ),
            (lease) => Effect.sync(() => lease.release()),
          );
          yield* cleanupLease.awaitPending;
          const closedTerminalIds = yield* engine.closeByTaskScope(scope);
          return { closedTerminalIds };
        }),
      listBusyInWorkspaceSession: engine.listBusyInWorkspaceSession,
      acquireWorkspaceSessionCleanup: (scope) =>
        Effect.gen(function* () {
          const lease = yield* Effect.acquireRelease(
            admission.acquireWorkspaceSessionCleanupLease(scope),
            (held) => Effect.sync(() => held.release()),
          );
          yield* lease.awaitPending;
          const closedTerminalIds = yield* engine.closeByWorkspaceSession(scope);
          return { closedTerminalIds };
        }),
      dispose: () =>
        Effect.gen(function* () {
          yield* admission.stopAccepting();
          yield* engine.dispose();
        }),
    };
    return service;
  });

export { TerminalServiceError, terminalServiceErrorToFailure } from "./terminal-service-error";
