import { readRunnerId, type RunnerIdSource } from "../../ports/runner-registry-port";
import {
  resolveRuntimeProfileId,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type AgentSessionRecord,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { resolveOwnedSessionRoot } from "../agent-sessions/session-owner-resolution";
import { Effect } from "effect";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { RuntimeRegistryCallsPort } from "../../ports/runtime-registry-port";
import type {
  TaskActivityGuardPort,
  TaskActivityCleanupResult,
  TaskActivityGuardTaskSessions,
} from "../../ports/task-activity-guard-port";

export type CreateRuntimeTaskActivityGuardInput = {
  runnerId: RunnerIdSource;
  runtimeRegistry: RuntimeRegistryCallsPort;
  withOwnerCleanup?: import("../subagents/subagent-coordinator").SubagentCoordinator["withOwnerCleanup"];
  hasUnresolvedTaskHandoff: (input: { workspaceId: string; taskId: string }) => boolean;
  sessionService: Pick<AgentSessionLiveStateService, "list" | "releaseSession" | "stopSession">;
  readSessionRootRefs: (
    scope: import("@openducktor/contracts").RunnerWorkspaceRef,
  ) => Effect.Effect<
    import("@openducktor/contracts").AgentSessionAuthorizedRoot[],
    import("../../effect/host-errors").HostError
  >;
};

type LiveSession = {
  runnerId: string;
  externalSessionId: string;
  role: string;
  runtimeKind: AgentSessionRecord["runtimeKind"];
  runtimeProfileId: RuntimeProfileId;
  workingDirectory: string;
};

type TaskSessionMember = Pick<
  AgentSessionRecord,
  | "runnerId"
  | "externalSessionId"
  | "role"
  | "runtimeKind"
  | "runtimeProfileId"
  | "workingDirectory"
>;

/** The record and each later runtime of its handoff chat. Each of them can have a live session. */
const handoffChatMembers = (record: AgentSessionRecord): TaskSessionMember[] => [
  record,
  ...(record.handoff?.links ?? []).map(({ runnerId, to }) => ({
    runnerId,
    externalSessionId: to.externalSessionId,
    role: record.role,
    runtimeKind: to.runtimeKind,
    runtimeProfileId: to.runtimeProfileId,
    workingDirectory: to.workingDirectory,
  })),
];

const collectLiveSessions = (
  runtimeRegistry: RuntimeRegistryCallsPort,
  sessions: TaskSessionMember[],
) =>
  Effect.gen(function* () {
    const liveSessions: LiveSession[] = [];
    for (const session of sessions) {
      const externalSessionId = session.externalSessionId.trim();
      if (!externalSessionId) {
        continue;
      }
      const runtimeProfileId = resolveRuntimeProfileId(
        session.runtimeKind,
        session.runtimeProfileId,
      );
      const probe = yield* runtimeRegistry.probeSessionStatus({
        runtimeKind: session.runtimeKind,
        runtimeProfileId,
        externalSessionId,
        workingDirectory: session.workingDirectory,
      });
      if (!probe.supported) {
        return yield* Effect.fail(
          new HostOperationError({
            operation: "runtimeTaskActivityGuard.probeSessionStatus",
            message: `Runtime ${session.runtimeKind} cannot check session ${externalSessionId} before task cleanup.`,
            details: {
              externalSessionId,
              role: session.role,
              runtimeKind: session.runtimeKind,
              runtimeProfileId,
            },
          }),
        );
      }
      if (probe.hasLiveSession) {
        liveSessions.push({
          runnerId: session.runnerId,
          externalSessionId,
          role: session.role.trim(),
          runtimeKind: session.runtimeKind,
          runtimeProfileId,
          workingDirectory: session.workingDirectory,
        });
      }
    }
    return liveSessions;
  });

type TaskSessionMembers = {
  workspaceId: string;
  taskSessions: Array<{ taskId: string; sessions: TaskSessionMember[] }>;
};

const collectTaskLiveSessions = (
  runtimeRegistry: RuntimeRegistryCallsPort,
  input: TaskSessionMembers & { operation: string; failureContext: string },
) =>
  Effect.gen(function* () {
    const liveSessions: LiveSession[] = [];
    for (const task of input.taskSessions) {
      const taskLiveSessions = yield* collectLiveSessions(runtimeRegistry, task.sessions).pipe(
        Effect.mapError(
          (error) =>
            new HostOperationError({
              operation: input.operation,
              message: `Failed checking live runtime state before ${input.failureContext} (${task.taskId}): ${
                error instanceof Error ? error.message : String(error)
              }`,
              cause: error,
            }),
        ),
      );
      liveSessions.push(...taskLiveSessions);
    }
    return liveSessions;
  });

const stopLiveSessionRecords = (
  runtimeRegistry: RuntimeRegistryCallsPort,
  sessionService: Pick<AgentSessionLiveStateService, "list" | "releaseSession">,
  workspaceId: string,
  operation: string,
  liveSessions: LiveSession[],
) =>
  Effect.gen(function* () {
    let stoppedSessionCount = 0;
    for (const session of liveSessions) {
      yield* runtimeRegistry
        .stopSession({
          runtimeKind: session.runtimeKind,
          runtimeProfileId: session.runtimeProfileId,
          externalSessionId: session.externalSessionId,
          workingDirectory: session.workingDirectory,
        })
        .pipe(
          Effect.mapError((cause) => {
            const completedStopMessage =
              stoppedSessionCount > 0
                ? ` after stopping ${stoppedSessionCount} earlier live agent session${stoppedSessionCount === 1 ? "" : "s"}`
                : "";
            return new HostOperationError({
              operation,
              message: `Failed stopping live ${session.role} session ${session.externalSessionId}${completedStopMessage}: ${
                cause instanceof Error ? cause.message : String(cause)
              }`,
              cause,
              details: {
                externalSessionId: session.externalSessionId,
                role: session.role,
                runtimeKind: session.runtimeKind,
                stoppedSessionCount,
              },
            });
          }),
        );
      stoppedSessionCount += 1;
      yield* sessionService
        .releaseSession({
          runnerId: session.runnerId,
          workspaceId,
          runtimeKind: session.runtimeKind,
          workingDirectory: session.workingDirectory,
          externalSessionId: session.externalSessionId,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new HostOperationError({
                operation,
                message: `Stopped session ${session.externalSessionId}, but failed releasing its live state: ${cause instanceof Error ? cause.message : String(cause)}`,
                cause,
                details: {
                  externalSessionId: session.externalSessionId,
                  role: session.role,
                  runtimeKind: session.runtimeKind,
                  stoppedSessionCount,
                },
              }),
          ),
        );
    }
    return stoppedSessionCount;
  });

const childrenFirst = (
  liveSessions: LiveSession[],
  snapshots: AgentSessionLiveSnapshot[],
  workspaceId: string,
) => {
  const live = new Map(
    liveSessions.map((session) => [agentSessionRefKey({ workspaceId, ...session }), session]),
  );
  const children = new Map<string, AgentSessionLiveRef[]>();
  for (const snapshot of snapshots) {
    if (!snapshot.parentExternalSessionId) continue;
    const parentKey = agentSessionRefKey({
      ...snapshot.ref,
      externalSessionId: snapshot.parentExternalSessionId,
    });
    const siblings = children.get(parentKey) ?? [];
    siblings.push(snapshot.ref);
    children.set(parentKey, siblings);
  }
  const visited = new Set<string>();
  const ordered: LiveSession[] = [];
  const visit = (ref: AgentSessionLiveRef) => {
    const key = agentSessionRefKey(ref);
    if (visited.has(key)) return;
    visited.add(key);
    for (const child of children.get(key) ?? []) visit(child);
    const session = live.get(key);
    if (session) ordered.push(session);
  };
  for (const session of liveSessions) visit({ workspaceId, ...session });
  return ordered;
};

export const createRuntimeTaskActivityGuard = ({
  runnerId: runner,
  runtimeRegistry,
  hasUnresolvedTaskHandoff,
  withOwnerCleanup,
  sessionService,
  readSessionRootRefs,
}: CreateRuntimeTaskActivityGuardInput): TaskActivityGuardPort => {
  const ensureNoUnresolvedHandoff: TaskActivityGuardPort["ensureNoUnresolvedHandoff"] = (ref) =>
    Effect.suspend(() =>
      hasUnresolvedTaskHandoff(ref)
        ? Effect.fail(
            new HostValidationError({
              field: "taskId",
              message: `Task ${ref.taskId} has an unresolved runtime handoff. Use Check delivery in its Agent Studio chat, then retry.`,
              details: ref,
            }),
          )
        : Effect.void,
    );
  const collectOwnedSessions = (records: TaskActivityGuardTaskSessions, operation: string) =>
    Effect.gen(function* () {
      const input: TaskSessionMembers = {
        workspaceId: records.workspaceId,
        taskSessions: records.taskSessions.map(({ taskId, sessions }) => ({
          taskId,
          sessions: sessions.flatMap(handoffChatMembers),
        })),
      };
      const liveSessions = yield* collectTaskLiveSessions(runtimeRegistry, {
        ...input,
        operation,
        failureContext: "checking task sessions",
      });
      const { workspaceId } = input;
      const runnerId = yield* readRunnerId(runner);
      const roots = yield* readSessionRootRefs({ runnerId, workspaceId });
      const sessions = yield* sessionService.list({ runnerId, workspaceId });
      const affected = new Set(
        input.taskSessions.flatMap((task) =>
          task.sessions.map((session) => agentSessionRefKey({ workspaceId, ...session })),
        ),
      );
      const probed = new Set(affected);
      const ownedSnapshots: AgentSessionLiveSnapshot[] = [];
      for (const session of sessions) {
        if (
          !input.taskSessions.some((task) =>
            task.sessions.some(
              (record) =>
                record.runtimeKind === session.ref.runtimeKind &&
                record.workingDirectory === session.ref.workingDirectory,
            ),
          )
        )
          continue;
        const root = yield* resolveOwnedSessionRoot({ ref: session.ref, roots, sessions });
        if (!affected.has(agentSessionRefKey(root))) continue;
        ownedSnapshots.push(session);
        if (session.statusUnavailableReason)
          return yield* new HostOperationError({
            operation,
            message: `Cannot establish safe activity for linked session ${session.ref.externalSessionId}: ${session.statusUnavailableReason}`,
          });
        const key = agentSessionRefKey(session.ref);
        if (probed.has(key)) continue;
        probed.add(key);
        const childProfileId = resolveRuntimeProfileId(
          session.ref.runtimeKind,
          session.runtimeProfileId ?? root.runtimeProfileId,
        );
        const probe = yield* runtimeRegistry.probeSessionStatus({
          runtimeKind: session.ref.runtimeKind,
          runtimeProfileId: childProfileId,
          externalSessionId: session.ref.externalSessionId,
          workingDirectory: session.ref.workingDirectory,
        });
        if (!probe.supported)
          return yield* new HostOperationError({
            operation,
            message: `The runtime cannot check linked child session ${session.ref.externalSessionId}. Stop its owned session tree before completion.`,
          });
        if (probe.hasLiveSession) {
          liveSessions.push({
            ...session.ref,
            runtimeProfileId: childProfileId,
            role: root.sessionScope.kind === "workflow" ? root.sessionScope.role : "repository",
          });
        }
      }
      return { liveSessions, ownedSnapshots };
    }).pipe(
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation,
            message: cause.message,
            cause,
          }),
      ),
    );
  return {
    ensureNoUnresolvedHandoff,
    countLiveSessions(input) {
      return collectOwnedSessions(input, "runtimeTaskActivityGuard.countLiveSessions").pipe(
        Effect.map(({ liveSessions }) => ({ liveSessionCount: liveSessions.length })),
      );
    },
    cleanupTaskSessions(input) {
      return Effect.gen(function* () {
        const { workspaceId } = input;
        for (const { taskId } of input.taskSessions) {
          yield* ensureNoUnresolvedHandoff({ workspaceId, taskId });
        }
        const operation = "runtimeTaskActivityGuard.cleanupTaskSessions";
        const { liveSessions, ownedSnapshots } = yield* collectOwnedSessions(input, operation);
        const release = Effect.gen(function* () {
          // A release does not end a goal, and Codex continues an active goal on an idle thread.
          // So each session with an active goal first gets the user Stop, which pauses the goal.
          yield* Effect.forEach(
            ownedSnapshots.filter((snapshot) => snapshot.goal?.status === "active"),
            (snapshot) =>
              sessionService.stopSession(snapshot.ref).pipe(
                Effect.mapError(
                  (cause) =>
                    new HostOperationError({
                      operation,
                      message: `Cannot stop session ${snapshot.ref.externalSessionId}, which has an active goal, so no task session was released: ${cause.message}`,
                      cause,
                    }),
                ),
              ),
            { concurrency: "unbounded", discard: true },
          );
          const stoppedSessionCount = yield* stopLiveSessionRecords(
            runtimeRegistry,
            sessionService,
            workspaceId,
            operation,
            childrenFirst(liveSessions, ownedSnapshots, workspaceId),
          );
          const stopped = new Set(
            liveSessions.map((session) => agentSessionRefKey({ workspaceId, ...session })),
          );
          for (const snapshot of ownedSnapshots) {
            if (!stopped.has(agentSessionRefKey(snapshot.ref)))
              yield* sessionService.releaseSession(snapshot.ref).pipe(
                Effect.mapError(
                  (cause) =>
                    new HostOperationError({
                      operation,
                      message: `Failed releasing task session state: ${cause.message}`,
                      cause,
                    }),
                ),
              );
          }
          return { stoppedSessionCount } satisfies TaskActivityCleanupResult;
        });
        if (!withOwnerCleanup) return yield* release;
        const refs = input.taskSessions.flatMap(({ sessions }) =>
          sessions.flatMap(handoffChatMembers).map((session) => ({ ...session, workspaceId })),
        );
        return yield* withOwnerCleanup(refs, release);
      });
    },
  };
};
