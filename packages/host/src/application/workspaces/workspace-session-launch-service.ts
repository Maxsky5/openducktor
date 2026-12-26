import { requireCheckout } from "../../domain/workspace-checkout";
import { requireLaunchModel } from "../runtimes/runtime-model-selection";
import { requireShared } from "./shared-repo-settings-reads";
import {
  defaultRuntimeProfileId,
  type AgentSessionControlSendInput,
  type AgentSessionUserMessagePart,
  type SessionMcpServerOverrides,
  type StartupStep,
  type WorkspaceSession,
  type WorkspaceSessionExecutionTarget,
  type WorkspaceSessionLaunchRequest,
  type WorkspaceSessionLaunchResult,
  type WorkspaceSessionRoleSnapshot,
} from "@openducktor/contracts";
import { type AgentSessionMcpLaunchPlan, goalCommandBlockedReason } from "@openducktor/core";
import { chatNamingWorkText, resolveBuiltinWorkspaceSessionRole } from "@openducktor/workflows";
import { Clock, Effect } from "effect";
import { checkoutBranch } from "../../domain/task/task-branch-policy";
import { visibleMessageText } from "../../domain/workspace-sessions/workspace-session-title";
import { repositoryScopeForSession } from "../../domain/workspace-sessions/workspace-session-role";
import { HostResourceError, HostValidationError } from "../../effect/host-errors";
import type { RuntimeRegistryPort } from "../../ports/runtime-registry-port";
import type { SessionLaunchRuntimePort } from "../../ports/session-launch-runtime-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import { createSessionLaunchService } from "../agent-sessions/session-launch-service";
import {
  newSessionMessageProblem,
  sessionGoalCommandOf,
} from "../agent-sessions/session-message-system-command";
import {
  finalizeStartup,
  startupStep,
  updateStartup,
} from "../agent-sessions/session-startup-progress";
import type { resolveSessionMessageParts } from "../attachments/resolve-session-message-parts";
import { branchNamingStep, nameBranch } from "../naming/branch-naming";
import type { NamingService } from "../naming/naming-service";
import {
  fallbackWorkspaceSessionBranch,
  type WorkspaceSessionNaming,
} from "./workspace-session-naming";
import type { WorkspaceSessionUpdatedPublisher } from "./workspace-session-persistence-callbacks";
import {
  createReservedSessionLaunches,
  rememberLaunch,
} from "./workspace-session-reserved-launches";
import type { SessionMcpService } from "../agent-assets/session-mcp-service";
import { createWorkspaceSessionRecordReader } from "./workspace-session-record-reader";
import {
  createWorkspaceSessionBind,
  type WorkspaceSessionStartDependencies,
} from "./workspace-session-start";
import {
  withWorkspaceSessionTarget,
  type WorkspaceSessionDestination,
  type WorkspaceSessionTargetBranchNaming,
  type WorkspaceSessionTargetCreationDependencies,
} from "./workspace-session-target";
import type { WorkspaceSettingsService } from "./workspace-settings-model";
import { workspaceSessionDestinationSettings } from "./shared-setting-needs";

export type WorkspaceSessionLaunchDependencies = WorkspaceSessionStartDependencies &
  WorkspaceSessionTargetCreationDependencies & {
    git: WorkspaceSessionStartDependencies["git"] &
      WorkspaceSessionTargetCreationDependencies["git"];
    store: WorkspaceSessionStartDependencies["store"] & Pick<WorkspaceSessionStorePort, "create">;
    settings: WorkspaceSessionStartDependencies["settings"] &
      Pick<WorkspaceSettingsService, "readRepoSettings" | "listCustomAgentRoles">;
    chatNaming: Pick<WorkspaceSessionNaming, "registerCreated">;
    naming: NamingService;
    resolveParts: (
      parts: Parameters<typeof resolveSessionMessageParts>[0],
    ) => ReturnType<typeof resolveSessionMessageParts>;
    runtime: WorkspaceSessionStartDependencies["runtime"] & Pick<RuntimeRegistryPort, "status">;
    commands: Pick<SessionLaunchRuntimePort, "sendUserMessage">;
    live: WorkspaceSessionStartDependencies["live"] &
      Pick<SessionLaunchRuntimePort, "holdWorkflowLaunch" | "stopSession" | "reportLaunchFailure">;
    sessionMcp: Pick<SessionMcpService, "resolveStrict" | "resolveLenient">;
    publishUpdated: WorkspaceSessionUpdatedPublisher;
    /** The embedded runner, which runs the new sessions. */
    runnerId: string;
  };

const SESSION_TAIL_STEPS = [
  { id: "prepare", label: "Start session", state: "pending" as const },
  { id: "instruction", label: "Send first message", state: "pending" as const },
] as const;

/** Creates a deferred workspace session, starts its runtime, and delivers its first message. */
export const createWorkspaceSessionLaunchService = (deps: WorkspaceSessionLaunchDependencies) => {
  const { recordFor } = createWorkspaceSessionRecordReader(deps);
  const bindSession = createWorkspaceSessionBind(deps);
  const savedSessionIdByDraftKey = new Map<string, string>();
  const launches = createSessionLaunchService<
    WorkspaceSessionLaunchRequest,
    WorkspaceSessionLaunchResult
  >({
    runtime: deps.live,
    initial: (request) =>
      Effect.succeed({
        workspaceId: request.workspaceId,
        status: "completed" as const,
      }),
    key: (request) => JSON.stringify([request.workspaceId, "draft", request.draftId]),
    run: (attempt) =>
      Effect.gen(function* () {
        const request = attempt.request;
        yield* attempt.checkCanceled();
        const draftKey = JSON.stringify([request.workspaceId, request.draftId]);
        const savedDraftSessionId = savedSessionIdByDraftKey.get(draftKey);
        // The saved record of a reserved ID also finds the session of an earlier host run.
        const knownSessionId = request.sessionId ?? savedDraftSessionId;
        if (knownSessionId !== undefined) {
          const existing = yield* recordFor({
            workspaceId: request.workspaceId,
            sessionId: knownSessionId,
          }).pipe(Effect.catchTag("HostResourceError", () => Effect.succeed(null)));
          if (existing !== null) {
            attempt.ownershipSaved();
            attempt.setResultFields({
              sessionId: existing.session.id,
              record: existing.session,
            });
            yield* updateStartup((progress) =>
              progress.ownership({
                state: "saved",
                target: { kind: "workspace", record: existing.session },
              }),
            );
            return yield* invalid(
              "This draft already created a workspace session. Inspect the saved session before starting or sending again.",
            );
          }
          if (savedDraftSessionId !== undefined)
            return yield* invalid(
              "This draft was already used to create a workspace session. Start a new draft instead.",
            );
        }
        const config = yield* requireShared(
          yield* deps.settings.readRepoSettings(request.workspaceId),
          workspaceSessionDestinationSettings(request),
        );
        const builtinRole = resolveBuiltinWorkspaceSessionRole(request.customAgentRoleId);
        const roles =
          request.customAgentRoleId === null || builtinRole
            ? []
            : yield* deps.settings.listCustomAgentRoles();
        const role =
          builtinRole ?? roles.find((candidate) => candidate.id === request.customAgentRoleId);
        if (request.customAgentRoleId !== null && !role) {
          return yield* new HostResourceError({
            resource: request.customAgentRoleId,
            operation: "workspaceSession.launch",
            message:
              "The selected Custom Agent Role no longer exists. Select another Role or No Role.",
          });
        }
        const roleSnapshot: WorkspaceSessionRoleSnapshot | null = role
          ? { id: role.id, name: role.name, systemPrompt: role.systemPrompt }
          : null;
        const runtimeProfileId =
          request.runtimeProfileId ??
          request.selectedModel?.runtimeProfileId ??
          defaultRuntimeProfileId(request.runtimeKind);
        const runtime = yield* startupStep(
          { id: "checks", label: "Check runtime availability" },
          Effect.gen(function* () {
            const ready = yield* deps.runtime.requireReady(runtimeProfileId);
            yield* attempt.checkCanceled();
            yield* requireLaunchModel(
              deps,
              {
                runnerId: deps.runnerId,
                workspaceId: request.workspaceId,
                runtimeKind: request.runtimeKind,
                runtimeProfileId,
                workingDirectory: (yield* requireCheckout(config)).repoPath,
              },
              request.selectedModel,
            );
            return ready;
          }),
        );
        const parts = yield* deps.resolveParts(request.parts);
        const goal = yield* firstGoalOf(parts);
        if (goal) {
          // Check the runtime before the launch creates a worktree or saves a session.
          const status = yield* deps.runtime.status(runtimeProfileId);
          const problem = goalCommandBlockedReason(
            goal,
            runtime.descriptor,
            status?.version ?? null,
          );
          if (problem) return yield* invalid(problem);
        }
        yield* attempt.checkCanceled();

        const sessionId = request.sessionId ?? crypto.randomUUID();
        const destination: WorkspaceSessionDestination =
          request.location === "local_repo_root"
            ? { location: "local_repo_root" }
            : request.location === "existing_worktree"
              ? { location: "existing_worktree", existingWorktree: request.existingWorktree }
              : { location: "local_worktree", worktree: request.worktree };

        const needsAutoBranch =
          request.location === "local_worktree" &&
          request.worktree.mode === "from_name" &&
          request.worktree.branchName === null;
        const messageText = goal ? goal.objective : visibleMessageText(parts);
        const namingConfig = messageText ? config : { ...config, namingModel: undefined };
        const branchNaming: WorkspaceSessionTargetBranchNaming | undefined = needsAutoBranch
          ? {
              step: branchNamingStep(namingConfig, true) ?? {
                id: "naming",
                label: "Choose branch name",
              },
              resolve: (branchRefs) => {
                const step = branchNamingStep(namingConfig, true) ?? {
                  id: "naming",
                  label: "Choose branch name",
                };
                return startupStep(
                  step,
                  nameBranch(
                    { naming: deps.naming, branchRefs },
                    {
                      repoConfig: namingConfig,
                      workText: chatNamingWorkText(messageText),
                      reserved: [checkoutBranch(request.targetBranch)],
                      fallback: fallbackWorkspaceSessionBranch(config.branchPrefix, messageText),
                      withTitle: true,
                    },
                  ),
                  (result): Partial<Omit<StartupStep, "id" | "label" | "state">> => {
                    const details = result.notice
                      ? [result.branch, result.notice]
                      : [result.branch];
                    return result.notice ? { details, warning: result.notice } : { details };
                  },
                );
              },
            }
          : undefined;

        const saveRecord = (
          executionTarget: WorkspaceSessionExecutionTarget,
          generatedTitle: string | null,
          mcpServerOverrides: SessionMcpServerOverrides | undefined,
        ) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const session: WorkspaceSession = {
              id: sessionId,
              runnerId: deps.runnerId,
              runtimeKind: request.runtimeKind,
              runtimeProfileId,
              externalSessionId: null,
              executionTarget,
              roleSnapshot,
              selectedModel: request.selectedModel
                ? { ...request.selectedModel, runtimeProfileId }
                : null,
              generatedTitle,
              manualTitle: null,
              targetBranch: request.targetBranch,
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
            };
            if (mcpServerOverrides) {
              session.mcpServerOverrides = mcpServerOverrides;
            }
            return yield* startupStep(
              { id: "save", label: "Save session" },
              deps.store
                .create({
                  workspaceId: request.workspaceId,
                  session,
                })
                .pipe(
                  Effect.tapError(() =>
                    updateStartup((progress) => progress.ownership({ state: "unknown" })),
                  ),
                ),
            );
          });

        const targetInput: Parameters<typeof withWorkspaceSessionTarget>[1] = {
          owner: { workspaceId: request.workspaceId, sessionId },
          destination,
          repoConfig: config,
          targetBranch: request.targetBranch,
          tailSteps: SESSION_TAIL_STEPS,
        };
        if (branchNaming) {
          targetInput.branchNaming = branchNaming;
        }
        let resolvedMcpPlan: AgentSessionMcpLaunchPlan | undefined;
        const saved = yield* withWorkspaceSessionTarget(
          deps,
          targetInput,
          (executionTarget, retainTarget, generatedTitle) =>
            Effect.gen(function* () {
              yield* attempt.checkCanceled();
              const resolvedMcp = request.mcpServerOverrides
                ? yield* deps.sessionMcp.resolveStrict({
                    workspaceId: request.workspaceId,
                    runtimeKind: request.runtimeKind,
                    runtimeProfileId: request.runtimeProfileId,
                    sessionDirectory: executionTarget.workingDirectory,
                    overrides: request.mcpServerOverrides,
                  })
                : { effectiveOverrides: undefined, plan: undefined };
              resolvedMcpPlan = resolvedMcp.plan;
              const created = yield* saveRecord(
                executionTarget,
                generatedTitle,
                resolvedMcp.effectiveOverrides,
              );
              rememberLaunch(savedSessionIdByDraftKey, draftKey, created.id);
              retainTarget();
              attempt.ownershipSaved();
              attempt.keepInstruction(request.parts);
              attempt.setResultFields({ sessionId: created.id, record: created });
              if (created.selectedModel) attempt.setResultFields({ model: created.selectedModel });
              if (!needsAutoBranch) {
                deps.chatNaming.registerCreated({
                  workspaceId: request.workspaceId,
                  sessionId: created.id,
                });
              }
              yield* updateStartup((progress) =>
                progress.ownership({
                  state: "saved",
                  target: { kind: "workspace", record: created },
                }),
              );
              yield* deps.publishUpdated(request.workspaceId, created);
              return created;
            }),
        );

        yield* attempt.checkCanceled();
        const bindOptions: Parameters<typeof bindSession>[1] = {
          beforeBind: attempt.checkCanceled,
          onBound: (boundRecord, summary) => {
            attempt.setResultFields({ record: boundRecord });
            if (boundRecord.selectedModel) {
              attempt.setResultFields({ model: boundRecord.selectedModel });
            }
            return attempt.createdSession(request.workspaceId, summary, { hold: true });
          },
          workStartGuard: { assertCurrent: attempt.assertCurrent },
        };
        if (resolvedMcpPlan) {
          bindOptions.mcpPlan = resolvedMcpPlan;
        }
        const started = yield* bindSession(
          { workspaceId: request.workspaceId, sessionId: saved.id },
          bindOptions,
        );
        const boundRecord = started.session;
        if (!boundRecord.externalSessionId) {
          return yield* invalid("The host did not save a runtime session identity.");
        }
        const ref = {
          runnerId: boundRecord.runnerId,
          workspaceId: request.workspaceId,
          runtimeKind: boundRecord.runtimeKind,
          workingDirectory: boundRecord.executionTarget.workingDirectory,
          externalSessionId: boundRecord.externalSessionId,
        };
        const sessionScope = repositoryScopeForSession(
          request.workspaceId,
          boundRecord.roleSnapshot?.id,
        );
        yield* deps.publishUpdated(request.workspaceId, boundRecord);
        yield* finalizeStartup(ref);

        const input: AgentSessionControlSendInput = {
          ...ref,
          sessionScope,
          parts,
          delivery: "new_turn",
        };
        yield* attempt.send(request.parts, (options) =>
          deps.commands.sendUserMessage(input, options),
        );
        attempt.setResultFields({
          record: (yield* recordFor({ workspaceId: request.workspaceId, sessionId: saved.id }))
            .session,
        });
      }),
  });
  const reserved = createReservedSessionLaunches();
  const admit: typeof launches.admit = (request) =>
    launches.admit(request).pipe(Effect.tap(({ settled }) => reserved.track(request, settled)));
  return {
    ...launches,
    admit,
    launch: (request: WorkspaceSessionLaunchRequest) =>
      admit(request).pipe(Effect.flatMap((handle) => handle.settled)),
    firstMessageComments: reserved.firstMessageComments,
    releaseDraft: reserved.releaseDraft,
  };
};

export type WorkspaceSessionLaunchService = ReturnType<typeof createWorkspaceSessionLaunchService>;
const invalid = (message: string) =>
  new HostValidationError({ field: "workspaceSessionLaunch", message });

/**
 * The goal that a `/goal <objective>` first message sets, or `null` for another message. It
 * refuses a system command that a new session cannot start with.
 */
const firstGoalOf = (parts: AgentSessionUserMessagePart[]) =>
  Effect.gen(function* () {
    const problem = newSessionMessageProblem(parts);
    if (problem) return yield* invalid(problem);
    const command = yield* sessionGoalCommandOf(parts);
    return command?.kind === "set" ? command : null;
  });
