import { homedir } from "node:os";
import type { ClientConnection } from "@agentclientprotocol/sdk/unstable";
import {
  ANTIGRAVITY_RUNTIME_DESCRIPTOR,
  agentJsonSchemaInstructions,
  readAgentJsonAnswer,
  type AgentSessionLiveRef,
  type RuntimeSessionScope,
  type AntigravityMode,
  type RuntimeInstanceSummary,
} from "@openducktor/contracts";
import {
  GOAL_COMMAND_ACCEPTED,
  type WorkflowRolePolicyResolver,
  readCatalogSurface,
} from "@openducktor/core";
import { Effect } from "effect";
import type { ReadEnvironment } from "../../ports/user-environment-port";
import { toAgentSessionControlSummary } from "../../application/agent-sessions/agent-session-control-summary";
import { redactError } from "../../domain/runtimes/secret-redaction";
import {
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import { toAgentSessionSendError } from "../../ports/agent-session-send-error";
import type {
  PreparedRuntimeLiveSessionAdapter,
  RuntimeLiveSessionLifecyclePort,
} from "../../ports/runtime-live-session-lifecycle-port";
import { createAntigravityAgentAssetAdapter } from "../agent-assets/antigravity-agent-asset-behavior";
import type { AntigravityClientHandlers } from "../antigravity/antigravity-acp-process";
import { AntigravityAgentConnection } from "../antigravity/antigravity-agent-connection";
import { readAntigravityModelCatalog } from "../antigravity/antigravity-models";
import { listAntigravitySessions } from "../antigravity/antigravity-native-sessions";
import type { AntigravityRuntimeSessions } from "../antigravity/antigravity-runtime-sessions";
import { AntigravitySessionController } from "../antigravity/antigravity-session-controller";
import type { WorkflowsMcpReadiness } from "../../application/mcp/workflows/workflows-mcp-readiness";
import { AntigravitySessionRegistry } from "../antigravity/antigravity-session-registry";
import { toAntigravitySkillCatalog } from "../antigravity/antigravity-session-updates";
import { generateAntigravityText } from "../antigravity/antigravity-text-generation";
import type { WorkspaceFileSearch } from "../file-search/workspace-file-search";
import type { OpenDucktorMcpServerConfigResolver } from "../mcp/openducktor-mcp-server-config";
import { toAgentUserMessagePart } from "./agent-user-message-part";
import { createAntigravityLiveSessionProjection } from "./antigravity-live-session-projection";
import {
  type AntigravityReattachRequest,
  createAntigravitySessionImportAdapter,
} from "./antigravity-session-import";
import { toSendControls } from "./antigravity-send-controls";
import {
  unsupportedGeneratedImageOperations,
  unsupportedGeneratedImageSource,
} from "./generated-image-unsupported";
import { toLiveSessionRef } from "./live-session-ref";
import { createEffectRuntimeQueryAdapter } from "./runtime-query-adapter";

type PreparedAntigravityLiveSessionAdapter = Omit<PreparedRuntimeLiveSessionAdapter, "adapter"> & {
  readonly adapter: AgentSessionRuntimeAdapterPort;
  /** The ACP client of the runtime. The starter connects it to the `agy acp` process. */
  readonly acp: {
    readonly handlers: AntigravityClientHandlers;
    readonly attachConnection: (connection: ClientConnection, supportsFork?: boolean) => void;
  };
};

type AntigravityLiveSessionAdapterPreparerOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly redact?: (text: string) => string;
};

export type AntigravityLiveSessionAdapterPreparer = (
  runtime: RuntimeInstanceSummary,
  executablePath: string,
  options?: AntigravityLiveSessionAdapterPreparerOptions,
) => Effect.Effect<PreparedAntigravityLiveSessionAdapter, HostError>;

export type CreateAntigravityLiveSessionAdapterPreparerInput = {
  readonly liveSessionLifecycle: Pick<RuntimeLiveSessionLifecyclePort, "createRuntimeRegistration">;
  readonly resolveMcpServerConfig: OpenDucktorMcpServerConfigResolver;
  /** The session mode that the runtime setting gives a session scope. */
  readonly resolveSessionMode: (
    sessionScope: RuntimeSessionScope,
  ) => Effect.Effect<AntigravityMode, HostError>;
  readonly resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  readonly directoriesMatch: (left: string, right: string) => Effect.Effect<boolean, HostError>;
  readonly attachmentStageDirectory: string;
  readonly createFileSearch: () => WorkspaceFileSearch;
  readonly readEnv: ReadEnvironment;
  /** The sessions of every running Antigravity runtime of the host. */
  readonly runtimeSessions: AntigravityRuntimeSessions;
  /** The ready calls of `openducktor_workflows` servers, which designer sessions wait for. */
  readonly workflowsReadiness: Pick<WorkflowsMcpReadiness, "watch">;
};

const unsupported = (message: string) =>
  Effect.fail(new HostValidationError({ field: "runtimeKind", message }));

/**
 * Exposes the sessions of one shared `agy acp` process as an OpenDucktor live-session adapter.
 * The controller and the sessions own the native protocol. The projection keeps the ordered live
 * state.
 */
export const createAntigravityLiveSessionAdapterPreparer =
  ({
    liveSessionLifecycle,
    resolveMcpServerConfig,
    resolveSessionMode,
    resolveWorkflowRolePolicy,
    directoriesMatch,
    attachmentStageDirectory,
    createFileSearch,
    readEnv,
    runtimeSessions,
    workflowsReadiness,
  }: CreateAntigravityLiveSessionAdapterPreparerInput): AntigravityLiveSessionAdapterPreparer =>
  (runtime, executablePath, options) => {
    if (!runtime.runtimeProfileId) {
      return Effect.fail(
        new HostValidationError({
          field: "runtime.runtimeProfileId",
          message: `Antigravity runtime '${runtime.runtimeId}' is missing its runtime profile ID.`,
          details: { runtimeId: runtime.runtimeId },
        }),
      );
    }
    const runtimeProfileId = runtime.runtimeProfileId;
    const processEnv = options?.env ? Effect.succeed(options.env) : readEnv;
    return Effect.map(processEnv, (env) => {
      const runtimeId = runtime.runtimeId;
      const binding = liveSessionLifecycle.createRuntimeRegistration({
        runtimeId,
        runtimeKind: "antigravity",
        runtimeProfileId,
      });
      const projection = createAntigravityLiveSessionProjection({ runtimeId, binding });
      const fileSearch = createFileSearch();
      const redact = options?.redact ?? ((text: string) => text);
      const redactCause = (cause: unknown): Error => redactError(cause, redact);
      const connection = new AntigravityAgentConnection(undefined, redact);
      const sessions = new AntigravitySessionRegistry();
      const controller = new AntigravitySessionController({
        connection,
        sessions,
        attachmentStageDirectory,
        resolveWorkflowRolePolicy,
        publish: projection.publish,
        workflowsReadiness,
      });
      runtimeSessions.add(runtimeId, { controller, sessions });

      const sessionError =
        (operation: string, ref: Pick<AgentSessionLiveRef, "externalSessionId">) =>
        (cause: unknown) =>
          toHostOperationError(redactCause(cause), operation, {
            runtimeId,
            externalSessionId: ref.externalSessionId,
          });
      const runtimeError = (operation: string) => (cause: unknown) =>
        toHostOperationError(redactCause(cause), operation, { runtimeId });

      const run = <Value>(
        operation: string,
        ref: Pick<AgentSessionLiveRef, "externalSessionId">,
        task: () => Promise<Value>,
      ) => Effect.tryPromise({ try: task, catch: sessionError(operation, ref) });

      /** Antigravity lists only sessions with messages. Keep the list to detect reused fork IDs. */
      const readNativeSession = (ref: AgentSessionLiveRef, operation: string) =>
        Effect.gen(function* () {
          const listed = yield* run(operation, ref, () => listAntigravitySessions(connection));
          const entry =
            listed.find((session) => session.sessionId === ref.externalSessionId) ?? null;
          if (entry && !(yield* directoriesMatch(entry.cwd, ref.workingDirectory))) {
            return yield* new HostValidationError({
              field: "workingDirectory",
              message: `Antigravity session '${ref.externalSessionId}' belongs to '${entry.cwd}', not '${ref.workingDirectory}'.`,
            });
          }
          return { entry, listed };
        });

      /** Opens a saved session in its saved directory. A session that is open stays as it is. */
      const reattach = (input: AntigravityReattachRequest, operation: string) =>
        Effect.gen(function* () {
          const open = sessions.find(input);
          if (open) return open.summary();
          const { entry: nativeSession } = yield* readNativeSession(input, operation);
          const managedMcpServer = yield* resolveMcpServerConfig(input.workspaceId);
          const mode = yield* resolveSessionMode(input.sessionScope);
          return yield* run(operation, input, () =>
            controller.reattachSession({ ...input, nativeSession, managedMcpServer, mode }),
          );
        });

      // Each live session in a directory uses its file search index.
      const releaseUnusedFileSearch = (workingDirectory: string) =>
        Effect.sync(() => {
          const inUse = sessions
            .snapshots()
            .some((snapshot) => snapshot.ref.workingDirectory === workingDirectory);
          if (!inUse) fileSearch.release(workingDirectory);
        });

      /** Loads the file search index first. A failed open releases an index that no session uses. */
      const withFileSearch = <Value>(
        workingDirectory: string,
        operation: string,
        open: Effect.Effect<Value, HostError>,
      ) =>
        Effect.try({
          // A file search index that cannot load fails the open, as it does for Claude.
          try: () => fileSearch.prewarm(workingDirectory),
          catch: runtimeError(operation),
        }).pipe(
          Effect.andThen(open),
          Effect.tapError(() => releaseUnusedFileSearch(workingDirectory)),
        );

      const queries = createEffectRuntimeQueryAdapter({
        resolveSessionParent: () => Effect.succeed(null),
        loadRuntimeCatalog: (input) =>
          Effect.tryPromise(async () => {
            const modelCatalogInput: Parameters<typeof readAntigravityModelCatalog>[0] = {
              executablePath,
              env,
              cwd: homedir(),
            };
            if (options?.redact) {
              modelCatalogInput.redact = options.redact;
            }
            const [models, slashCommands, skills] = await Promise.all([
              readCatalogSurface(() => readAntigravityModelCatalog(modelCatalogInput)),
              // Antigravity sends the command list only inside a session.
              readCatalogSurface(async () =>
                projection.directorySlashCommands(input.workingDirectory),
              ),
              // Antigravity lists its skills as slash commands.
              readCatalogSurface(async () =>
                toAntigravitySkillCatalog(
                  projection.directorySlashCommands(input.workingDirectory),
                ),
              ),
            ]);
            return { runtime: ANTIGRAVITY_RUNTIME_DESCRIPTOR, models, slashCommands, skills };
          }),
        searchFiles: (input) => Effect.tryPromise(() => fileSearch.search(input)),
        // A session that this runtime holds returns its live projection with no native call.
        loadSessionHistory: (input) =>
          Effect.suspend(() => {
            const live = sessions.find(input);
            if (live) return Effect.succeed(live.history(input.limit));
            return readNativeSession(input, "antigravity-live-session.load-history").pipe(
              Effect.andThen(
                run("antigravity-live-session.load-history", input, () =>
                  controller.replayHistory(input),
                ),
              ),
            );
          }),
        loadSessionTodos: () => Effect.succeed([]),
        loadSessionDiff: () =>
          Effect.fail(new Error("Antigravity does not provide session diffs.")),
        loadFileStatus: () => Effect.fail(new Error("Antigravity does not provide file status.")),
        loadSessionMcpServers: () => Effect.succeed({ availability: "not_live" as const }),
      });

      const sessionImport = createAntigravitySessionImportAdapter({
        connection,
        readNativeSession: (ref, operation) =>
          readNativeSession(ref, operation).pipe(Effect.map(({ entry }) => entry)),
        reattach: (input, operation) => reattach(input, operation).pipe(Effect.asVoid),
        redact,
      });

      const releaseRuntime = () =>
        Effect.sync(() => {
          if (projection.released) return [];
          const refs = projection.release();
          controller.releaseRuntime("The Antigravity runtime stopped.");
          fileSearch.dispose();
          runtimeSessions.delete(runtimeId);
          return refs;
        });

      const adapter: AgentSessionRuntimeAdapterPort = {
        supportsSessionControl: true,
        sideChatFork: (source) =>
          Effect.sync(() => {
            if (!connection.supportsFork) return null;
            const session = sessions.find(source);
            if (!source.active && !session?.running) return {};
            const end = source.completedTurnEndId;
            return end && session?.forks.hasCursor(end) ? { activeForkMessageId: end } : null;
          }),
        binding,
        textGeneration: {
          generate: (input) =>
            Effect.tryPromise({
              try: (signal) => generateAntigravityText(connection, sessions, input, signal),
              catch: runtimeError("antigravity-live-session.generate-text"),
            }),
          generateJson: (input) =>
            Effect.tryPromise({
              try: async (signal) =>
                readAgentJsonAnswer(
                  "Antigravity",
                  await generateAntigravityText(
                    connection,
                    sessions,
                    { ...input, instructions: agentJsonSchemaInstructions(input) },
                    signal,
                  ),
                  input.answerSchema,
                ),
              catch: runtimeError("antigravity-live-session.generate-json"),
            }),
        },
        agentAssets: createAntigravityAgentAssetAdapter({ readEnv }),
        sessionImport,
        queries,
        ...unsupportedGeneratedImageOperations,
        resolveGeneratedImageSource: unsupportedGeneratedImageSource,
        resolveCallerBinding: (callerBindingId) =>
          Effect.sync(() => sessions.resolveCallerBinding(callerBindingId)),
        listSnapshots: () => Effect.sync(() => projection.listSnapshots()),
        readSnapshot: (ref) => Effect.sync(() => projection.readSnapshot(ref)),
        loadContext: (input) =>
          Effect.suspend(() => {
            const session = sessions.find(input);
            return input.handoffModelId && session
              ? session.waitForHandoffContext()
              : Effect.succeed(session?.contextUsage ?? null);
          }),
        resolvePendingApproval: (input) =>
          Effect.try({
            try: () => {
              const ref = toLiveSessionRef(input);
              return {
                owner: ref,
                root: ref,
                request: sessions.require(ref).pendingApproval(input.requestId),
              };
            },
            catch: sessionError("antigravity-live-session.resolve-pending-approval", input),
          }),
        replyApproval: (input, options) =>
          run("antigravity-live-session.reply-approval", input, async () => {
            options?.onIssued?.();
            await sessions.require(input).replyApproval(input.requestId, input.outcome);
          }),
        replyQuestion: (input) =>
          run("antigravity-live-session.reply-question", input, async () =>
            sessions.require(input).replyQuestion(input.requestId, input.answers),
          ),
        settleRuntimeTranscript: () =>
          Effect.sync(() => controller.settleRuntime("The Antigravity runtime stopped.")),
        releaseRuntime,
        startSession: (input) =>
          withFileSearch(
            input.workingDirectory,
            "antigravity-live-session.start-session",
            Effect.gen(function* () {
              const managedMcpServer = yield* resolveMcpServerConfig(input.workspaceId);
              const mode = yield* resolveSessionMode(input.sessionScope);
              return yield* Effect.tryPromise({
                try: () => controller.startSession({ ...input, managedMcpServer, mode }),
                catch: runtimeError("antigravity-live-session.start-session"),
              });
            }),
          ).pipe(
            Effect.flatMap((summary) =>
              toAgentSessionControlSummary(
                summary,
                input.runnerId,
                "antigravity-live-session.start-session",
              ),
            ),
          ),
        resumeSession: (input) =>
          input.resumeMode === "continue_interrupted_turn"
            ? unsupported(
                "Antigravity cannot continue an interrupted turn. Send a new message instead.",
              )
            : withFileSearch(
                input.workingDirectory,
                "antigravity-live-session.resume-session",
                reattach(
                  {
                    ...toLiveSessionRef(input),
                    sessionScope: input.sessionScope,
                    systemPrompt: input.systemPrompt,
                    model: input.model,
                  },
                  "antigravity-live-session.resume-session",
                ),
              ).pipe(
                Effect.flatMap((summary) =>
                  toAgentSessionControlSummary(
                    summary,
                    input.runnerId,
                    "antigravity-live-session.resume-session",
                  ),
                ),
              ),
        continueInterruptedTurn: () =>
          unsupported(
            "Antigravity cannot continue an interrupted turn. Send a new message instead.",
          ),
        forkSession: (input) =>
          withFileSearch(
            input.workingDirectory,
            "antigravity-live-session.fork-session",
            Effect.gen(function* () {
              if (!connection.supportsFork || input.runtimeHistoryAnchor)
                return yield* unsupported(
                  "The selected Antigravity profile cannot fork at this point.",
                );
              const source: AgentSessionLiveRef = {
                runnerId: input.runnerId,
                workspaceId: input.workspaceId,
                runtimeKind: "antigravity",
                workingDirectory: input.sourceWorkingDirectory ?? input.workingDirectory,
                externalSessionId: input.parentExternalSessionId,
              };
              const operation = "antigravity-live-session.fork-session";
              const { listed } = yield* readNativeSession(source, operation);
              const knownIds = new Set(listed.map((session) => session.sessionId));
              const managedMcpServer = yield* resolveMcpServerConfig(input.workspaceId);
              const mode = yield* resolveSessionMode(input.sessionScope);
              const summary = yield* run(operation, source, () =>
                controller.forkSession({ ...input, source, knownIds, managedMcpServer, mode }),
              );
              return yield* toAgentSessionControlSummary(summary, input.runnerId, operation);
            }),
          ),
        sendUserMessage: (input, options) =>
          Effect.tryPromise({
            try: () =>
              sessions.require(toLiveSessionRef(input)).send({
                ...toSendControls(input, options),
                parts: input.parts.map(toAgentUserMessagePart),
                delivery: input.delivery,
                handoff: input.handoff,
                resolvedQuestionRequestIds: input.resolvedQuestionRequestIds,
              }),
            catch: (cause) =>
              toAgentSessionSendError(cause) ??
              sessionError("antigravity-live-session.send-user-message", input)(cause),
          }),
        controlGoal: (input, options) => {
          const { command } = input;
          if (command.kind === "pause" || command.kind === "resume")
            return Effect.fail(
              new HostValidationError({
                field: "command",
                message: `Antigravity cannot ${command.kind} a goal.`,
              }),
            );
          return Effect.tryPromise({
            try: () =>
              sessions
                .require(toLiveSessionRef(input))
                .controlGoal(command, toSendControls(input, options)),
            catch: (cause) =>
              toAgentSessionSendError(cause) ??
              sessionError("antigravity-live-session.control-goal", input)(cause),
          }).pipe(Effect.as(GOAL_COMMAND_ACCEPTED));
        },
        updateSessionModel: (input) =>
          run("antigravity-live-session.update-session-model", input, () =>
            sessions.require(toLiveSessionRef(input)).selectModel(input.model),
          ),
        updateSessionTitle: () => unsupported("Antigravity cannot rename a session."),
        stopSession: (input) =>
          run("antigravity-live-session.stop-session", input, () =>
            controller.stopSession(toLiveSessionRef(input)),
          ),
        // ACP reports no background tasks, so no task of this runtime can run.
        stopBackgroundTask: () => Effect.void,
        releaseSession: (input) =>
          run("antigravity-live-session.release-session", input, () =>
            controller.releaseSession(toLiveSessionRef(input)),
          ).pipe(Effect.andThen(releaseUnusedFileSearch(input.workingDirectory))),
      };

      return {
        adapter,
        acp: {
          handlers: sessions.handlers,
          attachConnection: (acpConnection, supportsFork) =>
            connection.attach(acpConnection, supportsFork),
        },
        startForwarding: projection.startForwarding,
        discard: () => releaseRuntime().pipe(Effect.asVoid),
      } satisfies PreparedAntigravityLiveSessionAdapter;
    });
  };
