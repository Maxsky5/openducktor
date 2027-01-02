import { selectedRunnerId } from "../../../ports/runner-registry-port";
import { digestHandoffPrefix } from "../shared/handoff-prefix-digest";
import { nativeHandoffAdmission } from "./native-handoff-admission";
import {
  resolveRuntimeProfileId,
  type AgentChatRef,
  type AgentSessionLiveRef,
  type AgentSessionScope,
  type HandoffLink,
  type HandoffNativeSession,
} from "@openducktor/contracts";
import {
  agentSessionRefsEqual,
  compareRuntimeVersion,
  type WorkflowRolePolicy,
  type WorkflowRolePolicyScope,
} from "@openducktor/core";
import { Effect } from "effect";
import {
  createSideChatCommands,
  type SideChatServices,
} from "../../../application/agent-sessions/side-chat-commands";
import { findWorkflowSession } from "../../../application/agent-sessions/task-workflow-session-storage";
import { createRuntimeHandoffCommands } from "../../../application/agent-sessions/runtime-handoff-command";
import { validateTaskSessionWorkflowAvailable } from "../../../application/tasks/support/task-session-workflow-validation";
import type { NodeTaskAssetServices } from "./node-task-asset-services";
import type { TaskWorkflowResolver } from "../../../ports/task-workflow-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { createAgentRuntimeQueryService } from "../../../application/runtimes/agent-runtime-query-service";
import type { WorkspaceSessionUpdatedPublisher } from "../../../application/workspaces/workspace-session-persistence-callbacks";
import { HostValidationError, toHostOperationError } from "../../../effect/host-errors";
import {
  repositoryScopeForSession,
  resolveWorkspaceSessionSystemPrompt,
} from "../../../domain/workspace-sessions/workspace-session-role";
import { createRuntimeHistoryInput } from "../../../application/runtimes/session-runtime-policy";
import type { PrepareRolePolicy } from "../../../application/agent-sessions/task-session-operations";

type CommandDependencies = Parameters<typeof createRuntimeHandoffCommands>[0];

export const stagedHandoffOwners = (
  sessions: {
    agentSessionCommandService: {
      handoff?: Pick<ReturnType<typeof createRuntimeHandoffCommands>, "stagedOwners"> | undefined;
    };
  },
  workspaceId: string,
  runnerId: string,
): import("../../../ports/workspace-session-store-port").RuntimeSessionOwner[] =>
  (sessions.agentSessionCommandService.handoff?.stagedOwners() ?? [])
    .filter(({ chat, target }) => chat.workspaceId === workspaceId && target.runnerId === runnerId)
    .map(({ chat, target }) => ({
      ...(target.sessionScope.subagent && { delegated: true as const }),
      runtimeKind: target.runtimeKind,
      runtimeProfileId: resolveRuntimeProfileId(target.runtimeKind, target.runtimeProfileId),
      externalSessionId: target.externalSessionId,
      ...(chat.kind === "workspace_session"
        ? {
            kind: "workspace" as const,
            sessionId: chat.sessionId,
            archived: false,
            // The owner scope of a chat handoff carries its built-in role.
            roleSnapshotId:
              target.sessionScope.kind === "repository"
                ? (target.sessionScope.builtinRole ?? null)
                : null,
          }
        : { kind: "task" as const, taskId: chat.taskId, role: chat.role }),
    }));

export const composeRuntimeHandoff = (deps: {
  sideChatServices: SideChatServices;
  subagents: NonNullable<CommandDependencies["subagents"]>;
  assets: Pick<NodeTaskAssetServices, "workspaceSessionStore" | "runtimeHandoffs" | "taskStore">;
  taskWorkflows: TaskWorkflowResolver;
  /** The role policy that a live session keeps on the runner. */
  readWorkflowRolePolicy: (
    scope: WorkflowRolePolicyScope,
  ) => Effect.Effect<WorkflowRolePolicy, import("../../../effect/host-errors").HostError>;
  prepareRolePolicy: PrepareRolePolicy;
  settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
  runtimeStatus: import("../../../ports/runtime-registry-port").RuntimeRegistryPort["status"];
  runtime: CommandDependencies["runtime"] & {
    loadContext: import("../../../application/agent-sessions/agent-session-live-state-service").AgentSessionLiveStateService["loadContext"];
  };
  /** True while the session has queued messages or a scheduled auto-resume. */
  hasScheduledWork: (
    members: readonly AgentSessionLiveRef[],
  ) => Effect.Effect<boolean, import("../../../effect/host-errors").HostError>;
  queries: CommandDependencies["queries"] &
    Pick<
      ReturnType<typeof createAgentRuntimeQueryService>,
      "loadSessionHistory" | "loadStagedHandoffHistory" | "loadInheritedHistory"
    >;
  resolveParts: CommandDependencies["resolveParts"];
  worktreeReads: CommandDependencies["worktreeReads"];
  readPrefix: CommandDependencies["readPrefix"];
  taskPrompt: ReturnType<
    typeof import("../../../application/agent-sessions/session-turn-preparation").createSessionTurnPreparation
  >["context"];
  publishWorkspace: WorkspaceSessionUpdatedPublisher;
  publishTask: (
    chat: Extract<AgentChatRef, { kind: "task_session" }>,
    records: import("@openducktor/contracts").AgentSessionRecord[],
  ) => Effect.Effect<void, import("../../../effect/host-errors").HostError>;
}) => {
  const { workspaceSessionStore, taskStore, runtimeHandoffs } = deps.assets;
  const noOwner = () =>
    new HostValidationError({
      field: "chat",
      message: "The selected chat is unavailable. Reopen it before switching runtimes.",
    });
  const historyInput = createRuntimeHistoryInput(deps);

  return (
    creation: Pick<
      import("../../../application/agent-sessions/agent-session-live-state-service").AgentSessionLiveControlPort,
      "startSession" | "forkSession"
    >,
    policyFor: (scope: AgentSessionScope) => ReturnType<CommandDependencies["policyFor"]>,
    withRootLock: CommandDependencies["withRootLock"],
  ) => {
    const shared: CommandDependencies = {
      ...deps,
      creation: {
        startSession: (input, inheritFrom) => {
          const scope = input.sessionScope;
          if (scope.kind !== "workflow" || input.delegation) return creation.startSession(input);
          return (
            inheritFrom
              ? deps.readWorkflowRolePolicy({ ...scope, externalSessionId: inheritFrom })
              : deps.prepareRolePolicy(scope)
          ).pipe(Effect.flatMap((rolePolicy) => creation.startSession({ ...input, rolePolicy })));
        },
      },
      policyFor,
      withRootLock,
      requireDestinationAdmission: (kind, runtimeProfileId) =>
        kind === "codex"
          ? deps.runtimeStatus(resolveRuntimeProfileId(kind, runtimeProfileId)).pipe(
              Effect.flatMap((status) => {
                const version = status?.version ?? null;
                // Codex 0.136.0 supports clientUserMessageId on send and returns clientId in history.
                const supported = compareRuntimeVersion(version, "0.136.0");
                return supported?.supported &&
                  (supported.version !== "0.136.0" || !version?.includes("0.136.0-"))
                  ? Effect.void
                  : Effect.fail(
                      new HostValidationError({
                        field: "handoff",
                        message: "Update Codex to 0.136.0 or later to use runtime handoff.",
                      }),
                    );
              }),
            )
          : Effect.void,
      digestPrefix: digestHandoffPrefix,
      admission: nativeHandoffAdmission,
      resolveOwner: (chat) =>
        Effect.gen(function* () {
          if (chat.kind === "workspace_session") {
            const record = yield* workspaceSessionStore.get(chat);
            if (!record.externalSessionId || record.runnerId !== (yield* selectedRunnerId))
              return yield* noOwner();
            const requireWritable = Effect.gen(function* () {
              if (record.archivedAt !== null) return yield* noOwner();
              if (
                record.executionTarget.kind === "session_folder" &&
                record.executionTarget.folderState === "removed"
              )
                return yield* new HostValidationError({
                  field: "workingDirectory",
                  message:
                    "The session folder was deleted. Archive and restore the session before switching runtimes.",
                });
              if (
                record.executionTarget.kind === "local_worktree" &&
                record.executionTarget.worktreeState === "removed"
              )
                return yield* new HostValidationError({
                  field: "workingDirectory",
                  message: "Restore the chat worktree before switching runtimes.",
                });
            });
            const title = record.manualTitle ?? record.generatedTitle;
            return {
              record,
              scope: repositoryScopeForSession(
                chat.workspaceId,
                record.roleSnapshot?.id,
                title || null,
              ),
              requireWritable,
              prepareSend: Effect.succeed(resolveWorkspaceSessionSystemPrompt(record.roleSnapshot)),
              active: {
                runtimeKind: record.runtimeKind,
                runtimeProfileId: resolveRuntimeProfileId(
                  record.runtimeKind,
                  record.runtimeProfileId,
                ),
                workingDirectory: record.executionTarget.workingDirectory,
                externalSessionId: record.externalSessionId,
              },
              links: record.handoff?.links ?? [],
            };
          }
          const { agentSessions } = yield* taskStore.getTaskMetadata(chat);
          const runnerId = yield* selectedRunnerId;
          const equal = (ref: HandoffNativeSession) =>
            agentSessionRefsEqual(
              { ...ref, runnerId, workspaceId: chat.workspaceId },
              { ...chat.first, runnerId, workspaceId: chat.workspaceId },
            );
          const record = agentSessions.find(
            (session) =>
              session.runnerId === runnerId && session.role === chat.role && equal(session),
          );
          if (
            !record ||
            agentSessions.some((session) => session.handoff?.links.some(({ to }) => equal(to)))
          )
            return yield* noOwner();
          const links = record.handoff?.links ?? [];
          const active = links.at(-1)?.to ?? {
            ...chat.first,
            runtimeProfileId: resolveRuntimeProfileId(record.runtimeKind, record.runtimeProfileId),
          };
          const scope = {
            kind: "workflow" as const,
            workspaceId: chat.workspaceId,
            taskId: chat.taskId,
            role: chat.role,
          };
          const requireWritable = Effect.gen(function* () {
            const task = yield* taskStore.getTask(chat);
            if (task.status === "closed") return yield* noOwner();
            yield* validateTaskSessionWorkflowAvailable(
              deps.taskWorkflows.forTask(task),
              task,
              chat.role,
              chat.workspaceId,
            );
          }).pipe(Effect.mapError((cause) => toHostOperationError(cause, "handoff.task")));
          const prepareSend = Effect.gen(function* () {
            const prompt = yield* deps.taskPrompt({
              ...active,
              runnerId,
              workspaceId: chat.workspaceId,
              sessionScope: scope,
            });
            return prompt ?? "";
          }).pipe(Effect.mapError((cause) => toHostOperationError(cause, "handoff.prepare-send")));
          const current = findWorkflowSession(agentSessions, chat.role, active);
          if (!current) return yield* noOwner();
          return {
            record: current,
            scope,
            prepareSend,
            requireWritable,
            active,
            links,
          };
        }).pipe(Effect.mapError((cause) => toHostOperationError(cause, "handoff.owner"))),
      readHistory: (ref) => historyInput(ref).pipe(Effect.flatMap(deps.queries.loadSessionHistory)),
      readStagedHistory: (ref) =>
        historyInput(ref).pipe(Effect.flatMap(deps.queries.loadStagedHandoffHistory)),
      readDestinationBudget: (target, model, contextWindow) =>
        target.runtimeKind === "opencode"
          ? Effect.succeed({ contextWindow, usedTokens: 0 })
          : deps.runtime.loadContext({ ...target, handoffModelId: model.modelId }).pipe(
              Effect.map((usage) => ({
                contextWindow: usage?.contextWindow,
                usedTokens: usage?.totalTokens ?? 0,
              })),
            ),
      ensureNoScheduledWork: (members) =>
        deps.hasScheduledWork(members).pipe(
          Effect.flatMap((scheduled) =>
            scheduled
              ? Effect.fail(
                  new HostValidationError({
                    field: "handoff",
                    message:
                      "Finish or stop delegated work, clear queued messages and cancel scheduled resumes before switching runtimes.",
                  }),
                )
              : Effect.void,
          ),
        ),
      checkActiveMember: (target) =>
        Effect.gen(function* () {
          const scope = target.sessionScope;
          const identity = { workspaceId: scope.workspaceId };
          const isHistorical = (link: HandoffLink) =>
            agentSessionRefsEqual(target, {
              ...link.from,
              runnerId: link.runnerId,
              workspaceId: target.workspaceId,
            });
          const sessions =
            scope.kind === "workflow"
              ? (yield* taskStore.getTaskMetadata({ ...identity, taskId: scope.taskId }))
                  .agentSessions
              : yield* Effect.forEach(
                  (yield* workspaceSessionStore.listRuntimeOwners({
                    ...identity,
                    filter: {
                      runnerId: target.runnerId,
                      runtimeKind: target.runtimeKind,
                      externalSessionIds: [target.externalSessionId],
                    },
                  })).flatMap((owner) => (owner.kind === "workspace" ? [owner.sessionId] : [])),
                  (sessionId) => workspaceSessionStore.get({ ...identity, sessionId }),
                );
          if (sessions.some((session) => session.handoff?.links.some(isHistorical)))
            return yield* new HostValidationError({
              field: "externalSessionId",
              message:
                "This session is a previous runtime of the chat. Reopen the chat to continue with its active runtime.",
            });
        }).pipe(Effect.mapError((cause) => toHostOperationError(cause, "handoff.active-member"))),
      commit: (input) =>
        runtimeHandoffs
          .commit(input)
          .pipe(Effect.mapError((cause) => toHostOperationError(cause, "handoff.commit"))),
      publishOwner: (chat) =>
        Effect.gen(function* () {
          const linked = yield* deps.sideChatServices.store.find(chat);
          if (linked) return yield* deps.sideChatServices.store.publish({ ...chat, id: linked.id });
          yield* chat.kind === "workspace_session"
            ? workspaceSessionStore
                .get(chat)
                .pipe(Effect.flatMap((record) => deps.publishWorkspace(chat.workspaceId, record)))
            : taskStore
                .getTaskMetadata({ ...chat, rootsOnly: true })
                .pipe(Effect.flatMap(({ agentSessions }) => deps.publishTask(chat, agentSessions)));
        }).pipe(Effect.mapError((cause) => toHostOperationError(cause, "handoff.publish"))),
    };
    const sideChats = createSideChatCommands({
      ...shared,
      ...deps.sideChatServices,
      creation,
      readWorkflowRolePolicy: deps.readWorkflowRolePolicy,
      readInheritedHistory: (ref, source) =>
        historyInput(ref).pipe(
          Effect.flatMap((input) => deps.queries.loadInheritedHistory(input, source)),
        ),
      hasPendingHandoff: (chat): boolean => commands.hasUnresolvedHandoff(chat),
    });
    const commands = createRuntimeHandoffCommands({ ...shared, sideChats });
    return commands;
  };
};
