import {
  defaultRuntimeProfileId,
  type AgentSessionControlStartInput,
  type AgentSessionControlSummary,
  type AgentSessionLiveRef,
  type RuntimeProfileId,
  type SessionMcpNotice,
  type SessionMcpServerOverrides,
  type WorkspaceSession,
  type WorkspaceSessionRefInput,
  type WorkspaceSessionStartResult,
} from "@openducktor/contracts";
import type {
  AgentSessionMcpLaunchPlan,
  AgentWorkStartGuard,
  AgentWorkStartOptions,
  WithRuntimeSessionScope,
} from "@openducktor/core";
import {
  type LaunchModelDependencies,
  requireLaunchModel,
} from "../runtimes/runtime-model-selection";
import { Cause, Effect, Exit } from "effect";
import { startupStep, updateStartup } from "../agent-sessions/session-startup-progress";
import { existingCheckoutStepMeta } from "../agent-sessions/worktree-setup-plan";
import { type HostError, HostOperationError, HostValidationError } from "../../effect/host-errors";
import { withStartFolder } from "./workspace-session-folder";
import {
  createWorkspaceSessionRecordReader,
  type WorkspaceSessionRecordReaderDependencies,
  type WorkspaceSessionScope,
} from "./workspace-session-record-reader";
import { runtimeTitle } from "../../domain/workspace-sessions/workspace-session-title";
import {
  repositoryScopeForSession,
  resolveWorkspaceSessionSystemPrompt,
} from "../../domain/workspace-sessions/workspace-session-role";
import { syncsTitleAfterTurn } from "./workspace-session-runtime-title-sync";
import type { CheckoutReadPort } from "../../ports/checkout-read-port";
import type { SessionFoldersPort } from "../../ports/session-folders-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { RuntimeRegistryPort } from "../../ports/runtime-registry-port";
import type { SessionMcpService } from "../agent-assets/session-mcp-service";
import type { AgentSessionLiveMcpLaunchOptions } from "../agent-sessions/agent-session-live-state-service.types";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service";
import type { createWorkspaceSessionOperationGate } from "./workspace-session-operation-gate";
import {
  resolveRuntimeOwnershipScope,
  type RuntimeOwnershipScopeDependencies,
} from "./workspace-session-import-owners";

export type WorkspaceSessionStartDependencies = LaunchModelDependencies &
  WorkspaceSessionRecordReaderDependencies &
  RuntimeOwnershipScopeDependencies & {
    /** Checks the saved target and reads the ownership scope, each in one runner operation. */
    checkoutReads: Pick<CheckoutReadPort, "validateSessionTarget" | "readCommonDirectories">;
    store: Pick<WorkspaceSessionStorePort, "bindRuntimeSession" | "setMcpServerOverrides">;
    runtime: Pick<RuntimeRegistryPort, "requireReady">;
    operationGate: Pick<ReturnType<typeof createWorkspaceSessionOperationGate>, "run">;
    live: Pick<AgentSessionLiveStateService, "startSession" | "releaseSession">;
    sessionMcp: Pick<SessionMcpService, "resolveLenient">;
    sessionFolders: Pick<SessionFoldersPort, "recreate" | "discardEmpty">;
    markTitleSyncPending: (ref: AgentSessionLiveRef) => void;
  };

export type WorkspaceSessionBindOptions = {
  beforeBind?: () => Effect.Effect<void, HostError>;
  onBound?: (
    record: WorkspaceSession,
    session: AgentSessionControlSummary,
  ) => Effect.Effect<void, HostError>;
  workStartGuard?: AgentWorkStartGuard;
  /** Does not report the runtime session to the startup. The caller reports it later. */
  hidden?: boolean;
  mcpPlan?: AgentSessionMcpLaunchPlan | undefined;
};

const runStartAndBind = (
  dependencies: WorkspaceSessionStartDependencies,
  input: WorkspaceSessionRefInput,
  preflight: boolean,
  launch?: WorkspaceSessionBindOptions,
) => {
  const { store, settings, live, runtime, git, operationGate, checkoutReads } = dependencies;
  const { recordFor } = createWorkspaceSessionRecordReader({ settings, git, store });
  /** Starts the runtime session of a saved session and saves its ID. */
  const bind = (
    ref: WorkspaceSessionScope & { sessionId: string },
    session: WorkspaceSession,
    runtimeProfileId: RuntimeProfileId,
    options?: WorkspaceSessionBindOptions,
  ) =>
    Effect.gen(function* () {
      let mcpPlan = options?.mcpPlan;
      let preLaunchMcpNotices: ReadonlyArray<SessionMcpNotice> | undefined;
      let prunedMcpOverrides: { readonly value: SessionMcpServerOverrides | null } | null = null;
      if (mcpPlan === undefined && session.mcpServerOverrides) {
        const resolved = yield* dependencies.sessionMcp.resolveLenient({
          workspaceId: ref.workspaceId,
          runtimeKind: session.runtimeKind,
          runtimeProfileId: session.runtimeProfileId,
          sessionDirectory: session.executionTarget.workingDirectory,
          overrides: session.mcpServerOverrides,
          onRuntimeFailure: "fail",
        });
        if (resolved.notices.length > 0) {
          preLaunchMcpNotices = resolved.notices;
        }
        if (resolved.changed) {
          prunedMcpOverrides = { value: resolved.prunedOverrides ?? null };
        }
        mcpPlan = resolved.plan;
      }
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const startInput: WithRuntimeSessionScope<AgentSessionControlStartInput> &
            AgentWorkStartOptions &
            AgentSessionLiveMcpLaunchOptions = {
            runnerId: session.runnerId,
            workspaceId: ref.workspaceId,
            runtimeKind: session.runtimeKind,
            runtimeProfileId,
            workingDirectory: session.executionTarget.workingDirectory,
            sessionScope: repositoryScopeForSession(
              ref.workspaceId,
              session.roleSnapshot?.id,
              runtimeTitle(session),
            ),
            systemPrompt: resolveWorkspaceSessionSystemPrompt(session.roleSnapshot),
            mcpPlan,
            preLaunchMcpNotices,
          };
          if (options?.workStartGuard) {
            startInput.workStartGuard = options.workStartGuard;
          }
          if (session.selectedModel !== null) startInput.model = session.selectedModel;
          const runtimeSession = yield* startupStep(
            { id: "prepare", label: "Start session" },
            live.startSession(startInput),
          );
          const saved = yield* Effect.exit(
            Effect.gen(function* () {
              if (
                runtimeSession.runtimeKind !== session.runtimeKind ||
                runtimeSession.workingDirectory !== session.executionTarget.workingDirectory
              ) {
                return yield* new HostValidationError({
                  field: "runtimeSession",
                  message: "Runtime returned a different Workspace Session identity or directory.",
                });
              }
              if (options?.beforeBind) {
                yield* options.beforeBind();
              }
              if (prunedMcpOverrides !== null) {
                yield* store.setMcpServerOverrides({
                  ...ref,
                  mcpServerOverrides: prunedMcpOverrides.value,
                });
              }
              const ownershipScope = yield* resolveRuntimeOwnershipScope(
                { settings, checkoutReads },
                { ...ref, runnerId: session.runnerId },
              );
              return yield* startupStep(
                { id: "bind", label: "Save session ID" },
                store.bindRuntimeSession({
                  ...ref,
                  ownershipScope,
                  externalSessionId: runtimeSession.externalSessionId,
                }),
              );
            }),
          );
          if (Exit.isSuccess(saved)) {
            if (!options?.hidden)
              yield* updateStartup((progress) =>
                progress.ownership({
                  state: "saved",
                  target: { kind: "workspace", record: saved.value, runtimeSession },
                }),
              );
            if (options?.onBound) {
              yield* options.onBound(saved.value, runtimeSession);
            }
            if (syncsTitleAfterTurn(session.runtimeKind))
              dependencies.markTitleSyncPending({
                runnerId: session.runnerId,
                workspaceId: ref.workspaceId,
                runtimeKind: session.runtimeKind,
                externalSessionId: runtimeSession.externalSessionId,
                workingDirectory: runtimeSession.workingDirectory,
              });
            return {
              session: saved.value,
              runtimeSession,
            } satisfies WorkspaceSessionStartResult;
          }
          const released = yield* Effect.exit(
            live.releaseSession({
              runnerId: session.runnerId,
              workspaceId: ref.workspaceId,
              runtimeKind: runtimeSession.runtimeKind,
              externalSessionId: runtimeSession.externalSessionId,
              workingDirectory: runtimeSession.workingDirectory,
            }),
          );
          const releaseMessage = Exit.isFailure(released)
            ? `\nLocal runtime release also failed: ${Cause.pretty(released.cause)}`
            : "";
          return yield* new HostOperationError({
            operation: "workspaceSession.start.persist",
            message: `Workspace Session start failed: ${Cause.pretty(saved.cause)}\nRuntime history ${runtimeSession.externalSessionId} was retained.${releaseMessage}`,
            cause: { save: saved.cause, release: released },
          });
        }),
      );
    });
  return operationGate.run(
    input,
    Effect.gen(function* () {
      const { ref, session } = yield* recordFor(input);
      yield* updateStartup((progress) =>
        progress.ownership({ state: "saved", target: { kind: "workspace", record: session } }),
      );
      if (session.archivedAt !== null) {
        return yield* new HostValidationError({
          field: "sessionId",
          message: "Restore this Workspace Session before sending a message.",
        });
      }
      if (session.externalSessionId !== null) {
        return { session, runtimeSession: null } satisfies WorkspaceSessionStartResult;
      }
      const runtimeProfileId =
        session.runtimeProfileId ??
        session.selectedModel?.runtimeProfileId ??
        defaultRuntimeProfileId(session.runtimeKind);
      const target = session.executionTarget;
      if (!preflight) return yield* bind(ref, session, runtimeProfileId, launch);
      const checkoutMeta =
        target.kind === "session_folder"
          ? { id: "checkout", label: "Use session folder", details: [target.workingDirectory] }
          : existingCheckoutStepMeta(
              target.workingDirectory,
              target.kind === "local_repo_root",
              "Reuse existing worktree",
            );
      yield* updateStartup((progress) =>
        progress.plan([
          {
            id: checkoutMeta.id,
            label: checkoutMeta.label,
            state: "pending",
            details: checkoutMeta.details,
          },
          { id: "checks", label: "Check runtime availability", state: "pending" },
          { id: "prepare", label: "Start session", state: "pending" },
        ]),
      );
      const checkAndBind = (options?: WorkspaceSessionBindOptions) =>
        startupStep(
          { id: "checks", label: "Check runtime availability" },
          runtime.requireReady(runtimeProfileId).pipe(
            Effect.andThen(
              requireLaunchModel(
                dependencies,
                {
                  runnerId: session.runnerId,
                  workspaceId: input.workspaceId,
                  runtimeKind: session.runtimeKind,
                  runtimeProfileId,
                  workingDirectory: target.workingDirectory,
                },
                session.selectedModel,
              ),
            ),
          ),
        ).pipe(Effect.andThen(bind(ref, session, runtimeProfileId, options)));
      if (target.kind === "session_folder")
        // A failed first start removed its empty folder, so the retry creates it again.
        return yield* withStartFolder(
          dependencies.sessionFolders,
          startupStep(
            checkoutMeta,
            dependencies.sessionFolders.recreate({ workingDirectory: target.workingDirectory }),
          ),
          (_, setKept) => checkAndBind({ onBound: () => Effect.sync(() => setKept(true)) }),
        );
      yield* startupStep(
        checkoutMeta,
        dependencies.checkoutReads.validateSessionTarget(ref.repoPath, target),
      );
      return yield* checkAndBind();
    }),
  );
};

/** Public `workspace_session_start`: runs target & runtime preflight, then binds a runtime session. */
export const createWorkspaceSessionStart =
  (dependencies: WorkspaceSessionStartDependencies) => (input: WorkspaceSessionRefInput) =>
    runStartAndBind(dependencies, input, true);

/** Internal bind entry point for `workspace_session_launch`, whose preflight already ran. */
export const createWorkspaceSessionBind =
  (dependencies: WorkspaceSessionStartDependencies) =>
  (input: WorkspaceSessionRefInput, options?: WorkspaceSessionBindOptions) =>
    runStartAndBind(dependencies, input, false, options);
