import {
  notificationOccurrenceSchema,
  notificationSettingsSchema,
  type AgentSessionLiveEnvelope,
  type ExternalTaskSyncEvent,
  type NotificationActionOccurrence,
  type NotificationOccurrence,
  type NotificationSettings,
  type SelectedNotification,
  type TaskAutoCloseFailure,
  type WorkspaceRef,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { prepareNotificationOccurrence, setBoundedMapEntry } from "@openducktor/core";
import { Effect } from "effect";
import { HostOperationError, type HostError } from "../../effect/host-errors";
import type { TaskService } from "../tasks/task-service";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import { createRunnerResourceObserver, type RunnerMachineReads } from "./runner-resource-observer";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service.types";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { SettingsConfigView, SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskWorkflowResolver } from "../../ports/task-workflow-port";
import { liveEnvelopeWorkspaceId } from "../agent-sessions/live-envelope-workspace";
import type { SnoozeEnded } from "../agent-sessions/session-snooze-service";
import type { RoutineProblem } from "../routines/routine-runner";
import type { OutageRecovery } from "../runners/outage-recovery";
import type { SubagentWork } from "../subagents/subagent-work";
import { openWorkspacesInEffectiveOrder } from "../workspaces/workspace-catalog-model";
import type { ReadReply } from "./missed-turn-reply";
import { createNotificationStream } from "./notification-stream";
import type { SessionAutoArchiveFailure } from "../workspaces/workspace-session-pull-request-sync";
import {
  createWorkspaceNotificationObserver,
  type NotificationWorkspace,
  type WorkspaceNotificationObserver,
  type WorkspaceNotificationInput,
  notificationInputSource,
} from "./workspace-notification-observer";

export const createNotificationService = ({
  settingsConfig,
  taskWorkflows,
  tasks,
  registry,
  live,
  workspaceSessions,
  readReply,
  runnerMachines,
  boundIdentity,
}: {
  settingsConfig: SettingsConfigPort;
  taskWorkflows: TaskWorkflowResolver;
  tasks: Pick<TaskService, "listTasks" | "agentSessionsListForTasks">;
  registry: RunnerRegistryPort;
  live: Pick<AgentSessionLiveStateService, "attach">;
  workspaceSessions: Pick<WorkspaceSessionStorePort, "listActive">;
  readReply: ReadReply;
  runnerMachines: RunnerMachineReads;
  boundIdentity(identity: string): string;
}) => {
  const stream = createNotificationStream();
  const workspaces = new Map<
    string,
    { record: NotificationWorkspace; observer: WorkspaceNotificationObserver }
  >();
  const selections = new Map<string, SelectedNotification>();
  let preferences: NotificationSettings | null = null;
  let preferenceRevision = 0;
  let stopped = false;
  let committedConfig: SettingsConfigView | null = null;
  /** The records of `workspaces` in the order of the workspace rail. */
  let openWorkspaces: readonly NotificationWorkspace[] = [];
  let startup: "pending" | "starting" | "ready" = "pending";
  const startupInputs: Array<{ workspaceId: string; input: WorkspaceNotificationInput }> = [];

  const failure = (
    scope: string,
    source: "initialization" | "task" | "session" | "settings",
    cause: unknown,
  ) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    const recovery =
      source === "initialization"
        ? "Fix the reported workspace error, then close and reopen the workspace or restart the host."
        : "Restart the host to restore notification observation.";
    stream.publishHealth({
      scope,
      source,
      message: `${message.slice(0, 850)} ${recovery}`,
    });
  };
  /** Until the startup is ready, an input without an observer waits for its workspace. */
  const acceptInput = (workspaceId: string, input: WorkspaceNotificationInput) => {
    if (stopped) return;
    const state = workspaces.get(workspaceId);
    if (state) {
      state.observer.accept(input);
      return;
    }
    if (startup === "ready") return;
    if (startupInputs.length >= 1024) {
      failure(
        workspaceId,
        notificationInputSource(input),
        new Error("Notification startup queue is full."),
      );
      return;
    }
    startupInputs.push({ workspaceId, input });
  };
  const select = (
    raw: NotificationOccurrence,
  ): Effect.Effect<SelectedNotification, HostOperationError> =>
    Effect.try({
      try: () => {
        if (stopped || !preferences)
          throw new Error("Notification preferences are unavailable. Restart the host.");
        const occurrence = notificationOccurrenceSchema.parse({
          ...prepareNotificationOccurrence(raw),
          occurrenceId: boundIdentity(raw.occurrenceId),
        });
        const previous = selections.get(occurrence.occurrenceId);
        if (previous) {
          if (JSON.stringify(previous.occurrence) !== JSON.stringify(occurrence)) {
            throw new Error(`Conflicting notification content for '${occurrence.occurrenceId}'.`);
          }
          return structuredClone(previous);
        }
        const selected = { occurrence, settings: structuredClone(preferences), preferenceRevision };
        setBoundedMapEntry(selections, occurrence.occurrenceId, selected, 256);
        stream.publishOccurrence(selected);
        return structuredClone(selected);
      },
      catch: (cause) =>
        new HostOperationError({
          operation: "notifications.select",
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });
  const runnerResources = createRunnerResourceObserver({
    registry,
    stream,
    machines: runnerMachines,
    openWorkspaces: () => openWorkspaces,
    select,
  });
  const updateWorkspaces = (records: NotificationWorkspace[]) =>
    Effect.gen(function* () {
      openWorkspaces = records;
      const removed = [...workspaces.values()].filter(
        ({ record }) => !records.some((next) => next.workspaceId === record.workspaceId),
      );
      // Stop all removed observers before interrupting a worker, which can yield.
      for (const { record, observer } of removed) {
        observer.deactivate();
        workspaces.delete(record.workspaceId);
        for (const source of ["initialization", "task", "session"] as const)
          stream.publishHealth({ scope: record.workspaceId, source, message: null });
      }
      for (const { observer } of removed) yield* observer.dispose();
      for (const record of records) {
        const existing = workspaces.get(record.workspaceId);
        if (existing?.observer.isActive()) {
          existing.record = record;
          existing.observer.updateRecord(record);
          continue;
        }
        if (existing) yield* existing.observer.dispose();
        const observer = yield* createWorkspaceNotificationObserver({
          record,
          registry,
          taskWorkflows,
          tasks,
          live,
          workspaceSessions,
          readReply,
          select: (occurrence) => select(occurrence).pipe(Effect.asVoid),
          failure,
          recovered: (scope) =>
            stream.publishHealth({ scope, source: "initialization", message: null }),
        });
        workspaces.set(record.workspaceId, { record, observer });
        // Queue earlier inputs before starting the baseline read or accepting later live inputs.
        for (const entry of startupInputs)
          if (entry.workspaceId === record.workspaceId) observer.accept(entry.input);
        yield* observer.start();
      }
    });
  const acceptPreferences = (next: NotificationSettings) =>
    Effect.gen(function* () {
      if (stopped) return;
      const settings = yield* Effect.try({
        try: () => notificationSettingsSchema.removeDefault().parse(next),
        catch: (cause) =>
          new HostOperationError({
            operation: "notifications.preferences",
            message:
              "Notification preferences are invalid. Correct application settings and restart the host.",
            cause,
          }),
      });
      if (JSON.stringify(preferences) !== JSON.stringify(settings)) {
        preferences = settings;
        preferenceRevision += 1;
      }
    });
  const acceptConfig = (config: SettingsConfigView) =>
    Effect.gen(function* () {
      if (stopped) return;
      yield* acceptPreferences(config.notifications);
      if (startup !== "pending") yield* updateWorkspaces(openWorkspacesInEffectiveOrder(config));
    });
  return {
    stream,
    initialize: () =>
      Effect.gen(function* () {
        const config = yield* settingsConfig.readConfig();
        startup = "starting";
        yield* acceptConfig(committedConfig ?? config);
        startupInputs.length = 0;
        startup = "ready";
      }).pipe(
        Effect.catch((cause) => Effect.sync(() => failure("application", "settings", cause))),
        Effect.andThen(runnerResources.start()),
      ),
    configCommitted: (config: SettingsConfigView): Effect.Effect<void> =>
      Effect.gen(function* () {
        committedConfig = structuredClone(config);
        yield* acceptConfig(config).pipe(
          Effect.catch((cause) => Effect.sync(() => failure("application", "settings", cause))),
        );
      }),
    preferencesCommitted: (next: NotificationSettings): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (committedConfig) committedConfig = { ...committedConfig, notifications: next };
        yield* acceptPreferences(next).pipe(
          Effect.catch((cause) => Effect.sync(() => failure("application", "settings", cause))),
        );
      }),
    acceptTask(event: ExternalTaskSyncEvent) {
      acceptInput(event.workspaceId, { type: "task", event });
    },
    acceptAutoCloseBlocked(workspace: WorkspaceRef, failure: TaskAutoCloseFailure) {
      acceptInput(workspace.workspaceId, { type: "auto_close_blocked", failure });
    },
    /** Sends **Session archived**. A closed workspace sends nothing. */
    acceptSessionAutoArchived(workspace: WorkspaceRef, session: WorkspaceSession) {
      if (stopped) return;
      workspaces
        .get(workspace.workspaceId)
        ?.observer.accept({ type: "session_auto_archived", session });
    },
    /** Sends **Session not archived**. A closed workspace sends nothing. */
    acceptSessionAutoArchiveBlocked(workspace: WorkspaceRef, failure: SessionAutoArchiveFailure) {
      if (stopped) return;
      workspaces
        .get(workspace.workspaceId)
        ?.observer.accept({ type: "session_auto_archive_blocked", ...failure });
    },
    /** Sends **Snooze ended** for a timed wake. A closed workspace sends nothing. */
    acceptSnoozeEnded(workspaceId: string, ended: SnoozeEnded) {
      if (stopped) return;
      workspaces.get(workspaceId)?.observer.accept({ type: "snooze_ended", ...ended });
    },
    /** Sends **Routine missed or failed**. A closed workspace sends nothing. */
    acceptRoutineProblem(workspaceId: string, problem: RoutineProblem) {
      if (stopped) return;
      workspaces.get(workspaceId)?.observer.accept({ type: "routine_problem", ...problem });
    },
    /** A failed launch of this session sends only the notification of its Routine. */
    ignoreLaunchFailure({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) {
      if (stopped) return;
      workspaces.get(workspaceId)?.observer.accept({ type: "routine_session", sessionId });
    },
    /**
     * Reads a published live change. A baseline change seeds the notifications without an alert.
     * The snapshot of a live read is no change.
     */
    acceptLive(envelope: AgentSessionLiveEnvelope) {
      if (envelope.type === "snapshot") return;
      const workspaceId = liveEnvelopeWorkspaceId(envelope);
      if (!workspaceId) return;
      const provenance = ("provenance" in envelope && envelope.provenance) || "live";
      acceptInput(workspaceId, { type: "live", envelope, provenance });
    },
    /** Reads what a link outage hid. A live snapshot of a connected runner is no change. */
    acceptOutageRecovery(recovery: OutageRecovery) {
      acceptInput(recovery.snapshot.workspaceId, { type: "outage_recovery", recovery });
    },
    acceptSubagentWork(work: SubagentWork) {
      acceptInput(work.parent.workspaceId, { type: "subagent_work", work });
    },
    acceptWorkspaceSession(workspaceId: string, session: WorkspaceSession) {
      if (stopped) return;
      workspaces.get(workspaceId)?.observer.accept({ type: "association", session });
    },
    acceptRunnerRemoval(runnerId: string) {
      if (stopped) return;
      for (const { observer } of workspaces.values())
        observer.accept({ type: "runner_removed", runnerId });
    },
    publishAction(
      occurrence: NotificationActionOccurrence,
    ): Effect.Effect<SelectedNotification, HostError> {
      return Effect.gen(function* () {
        const state = workspaces.get(occurrence.workspaceId);
        if (!state?.observer.isActive())
          return yield* new HostOperationError({
            operation: "notifications.action",
            message: "The notification workspace is no longer open. Reopen the workspace.",
          });
        if (
          "workspaceId" in occurrence.navigationTarget &&
          occurrence.navigationTarget.workspaceId !== state.record.workspaceId
        )
          return yield* new HostOperationError({
            operation: "notifications.action",
            message: "Notification navigation does not match its workspace.",
          });
        const target = occurrence.navigationTarget;
        if (
          (occurrence.kind === "agent.session_started" && target.type !== "agent_session") ||
          !["agent_session", "session_error", "agent_studio_task"].includes(target.type) ||
          (occurrence.task && (!("taskId" in target) || target.taskId !== occurrence.task.id))
        ) {
          return yield* new HostOperationError({
            operation: "notifications.action",
            message:
              "Notification action and navigation identities do not match. Reload the application.",
          });
        }
        const previous = selections.get(boundIdentity(occurrence.occurrenceId));
        return yield* select({
          ...occurrence,
          repositoryLabel: previous?.occurrence.repositoryLabel ?? state.record.workspaceName,
        });
      });
    },
    dispose: () =>
      Effect.gen(function* () {
        stopped = true;
        startupInputs.length = 0;
        // Stop all observers before interrupting a worker, which can yield.
        for (const { observer } of workspaces.values()) observer.deactivate();
        yield* runnerResources.dispose();
        for (const { observer } of workspaces.values()) yield* observer.dispose();
        workspaces.clear();
        selections.clear();
        yield* stream.dispose();
      }),
  };
};
export type NotificationService = ReturnType<typeof createNotificationService>;
