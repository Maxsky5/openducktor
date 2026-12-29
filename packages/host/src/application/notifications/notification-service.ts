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
import { prepareNotificationOccurrence } from "@openducktor/core";
import { Effect } from "effect";
import { HostOperationError, type HostError } from "../../effect/host-errors";
import type { TaskService } from "../tasks/task-service";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service.types";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { SettingsConfigView, SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskWorkflowResolver } from "../../ports/task-workflow-port";
import { liveEnvelopeWorkspaceId } from "../agent-sessions/live-envelope-workspace";
import type { SnoozeEnded } from "../agent-sessions/session-snooze-service";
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
  boundIdentity,
}: {
  settingsConfig: SettingsConfigPort;
  taskWorkflows: TaskWorkflowResolver;
  tasks: Pick<TaskService, "listTasks" | "agentSessionsListForTasks">;
  registry: RunnerRegistryPort;
  live: Pick<AgentSessionLiveStateService, "attach">;
  workspaceSessions: Pick<WorkspaceSessionStorePort, "listActive">;
  readReply: ReadReply;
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
  let startup: "pending" | "starting" | "ready" = "pending";
  let startupInputs: Array<{ workspaceId: string; input: WorkspaceNotificationInput }> = [];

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
  const captureStartup = (workspaceId: string, input: WorkspaceNotificationInput) => {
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
        selections.set(occurrence.occurrenceId, selected);
        if (selections.size > 256) {
          const oldest = selections.keys().next().value;
          if (oldest) selections.delete(oldest);
        }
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
  const updateWorkspaces = (records: NotificationWorkspace[]) =>
    Effect.gen(function* () {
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
        const pending = startupInputs;
        for (const entry of pending)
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
        preferences = structuredClone(settings);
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
      if (stopped) return;
      const state = workspaces.get(event.workspaceId);
      if (state) state.observer.accept({ type: "task", event });
      else if (startup !== "ready") captureStartup(event.workspaceId, { type: "task", event });
    },
    acceptAutoCloseBlocked(workspace: WorkspaceRef, failure: TaskAutoCloseFailure) {
      if (stopped) return;
      const state = workspaces.get(workspace.workspaceId);
      const input: WorkspaceNotificationInput = { type: "auto_close_blocked", failure };
      if (state) state.observer.accept(input);
      else if (startup !== "ready") captureStartup(workspace.workspaceId, input);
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
    /**
     * Reads a published live change. A baseline change seeds the notifications without an alert.
     * The snapshot of a live read is no change.
     */
    acceptLive(
      envelope: AgentSessionLiveEnvelope,
      provenance: "baseline" | "live" = ("provenance" in envelope && envelope.provenance) || "live",
    ) {
      if (stopped || envelope.type === "snapshot") return;
      const workspaceId = liveEnvelopeWorkspaceId(envelope);
      if (!workspaceId) return;
      const input: WorkspaceNotificationInput = { type: "live", envelope, provenance };
      const state = workspaces.get(workspaceId);
      if (state) state.observer.accept(input);
      else if (startup !== "ready") captureStartup(workspaceId, input);
    },
    /** Reads what a link outage hid. A live snapshot of a connected runner is no change. */
    acceptOutageRecovery(recovery: OutageRecovery) {
      if (stopped) return;
      const { workspaceId } = recovery.snapshot;
      const input: WorkspaceNotificationInput = { type: "outage_recovery", recovery };
      const state = workspaces.get(workspaceId);
      if (state) state.observer.accept(input);
      else if (startup !== "ready") captureStartup(workspaceId, input);
    },
    acceptSubagentWork(work: SubagentWork) {
      if (stopped) return;
      const { workspaceId } = work.parent;
      const input: WorkspaceNotificationInput = { type: "subagent_work", work };
      const state = workspaces.get(workspaceId);
      if (state) state.observer.accept(input);
      else if (startup !== "ready") captureStartup(workspaceId, input);
    },
    acceptWorkspaceSession(workspaceId: string, session: WorkspaceSession) {
      for (const state of workspaces.values())
        if (!stopped && state.record.workspaceId === workspaceId)
          state.observer.accept({ type: "association", session });
    },
    acceptRunnerRemoval(runnerId: string) {
      if (stopped) return;
      for (const { observer } of workspaces.values())
        observer.accept({ type: "runner_removed", runnerId });
    },
    publishAction(
      occurrence: NotificationActionOccurrence,
      workspaceId?: string,
    ): Effect.Effect<SelectedNotification, HostError> {
      return Effect.gen(function* () {
        if (workspaceId !== undefined && workspaceId !== occurrence.workspaceId)
          return yield* new HostOperationError({
            operation: "notifications.action",
            message: "Notification workspace identities do not match. Reload the application.",
          });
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
          workspaceId: state.record.workspaceId,
          navigationTarget:
            occurrence.navigationTarget.type === "notification_settings"
              ? occurrence.navigationTarget
              : { ...occurrence.navigationTarget, workspaceId: state.record.workspaceId },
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
        for (const { observer } of workspaces.values()) yield* observer.dispose();
        workspaces.clear();
        selections.clear();
        yield* stream.dispose();
      }),
  };
};
export type NotificationService = ReturnType<typeof createNotificationService>;
