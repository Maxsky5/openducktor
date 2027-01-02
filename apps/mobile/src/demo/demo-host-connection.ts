import {
  type AgentSessionLiveEnvelope,
  type ExternalTaskSyncEvent,
  type HostEventPayload,
  REMOTE_AGENT_ASSETS_CAPABILITY,
  REMOTE_SESSION_MCP_CAPABILITY,
  REMOTE_SUBAGENTS_CAPABILITY,
  REMOTE_MODEL_SETTINGS_CAPABILITY,
  REMOTE_SIDE_CHATS_CAPABILITY,
  REMOTE_SIDE_CHAT_TITLES_CAPABILITY,
  REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
  REMOTE_SESSION_SNOOZE_CAPABILITY,
  type SessionStartupProgressEvent,
  type TaskEventCursor,
  type TaskEventStreamFrame,
  taskEventStreamFrameSchema,
  REMOTE_RUNNERS_CAPABILITY,
  REMOTE_CHECKOUTS_CAPABILITY,
  TASK_WORKTREE_RESTORE_CAPABILITY,
  RUNNER_RESOURCES_CAPABILITY,
} from "@openducktor/contracts";
import type {
  HostConnection,
  RunnerChangeListener,
  TaskStreamFrame,
} from "@openducktor/frontend-core/connection/host-connection";
import { createAgentSessionLiveAttachment, type HostClient } from "@openducktor/host-client";
import type { DemoClock } from "./demo-clock";
import { connectedHostConnectionState } from "@openducktor/frontend-core/connection/host-connection-state";

type Listener<Event> = (event: Event) => void | Promise<void>;

/** The event streams that the demo state publishes to the views. */
export type DemoEvents = {
  /** A task change of one workspace, as the host task stream sends it. Returns its cursor. */
  taskChanged(event: ExternalTaskSyncEvent): TaskEventCursor;
  /** A live session change of one repository. */
  live(envelope: AgentSessionLiveEnvelope): void;
  workspaceSessionUpdated(
    payload: HostEventPayload<"openducktor://workspace-session-updated">,
  ): void;
  startupProgress(event: SessionStartupProgressEvent): void;
  runnersChanged(payload: HostEventPayload<"openducktor://runners-changed">): void;
};

const listenerSet = <Event>() => {
  const listeners = new Set<Listener<Event>>();
  return {
    add(listener: Listener<Event>): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(event: Event) {
      for (const listener of Array.from(listeners)) void listener(event);
    },
  };
};

/**
 * The event streams of the demo, in the shape of a host connection. Every event goes out on a
 * later task, in publication order, as a host stream delivers it. Nothing is sent after the demo
 * ended.
 */
export const createDemoHostConnection = (client: HostClient, clock: DemoClock) => {
  const epoch = "00000000-0000-4000-8000-00000000d3e0";
  let sequence = 0;
  const taskStreams = new Set<(frame: TaskStreamFrame) => void>();
  const live = listenerSet<AgentSessionLiveEnvelope>();
  const workspaceSessions =
    listenerSet<HostEventPayload<"openducktor://workspace-session-updated">>();
  const startup = listenerSet<SessionStartupProgressEvent>();
  const runners = listenerSet<Parameters<RunnerChangeListener>[0]>();
  let nextSubscription = 1;

  /** Resolves after the caller continues, as a host subscription does. */
  const subscribed = async <Value>(value: Value): Promise<Value> => {
    await Promise.resolve();
    if (clock.ended) throw new Error("The demo ended. Open the demo again.");
    return value;
  };

  const noEvents = () => subscribed(() => {});

  const events: DemoEvents = {
    taskChanged(event) {
      sequence += 1;
      const cursor: TaskEventCursor = { epoch, sequence };
      const frame: TaskEventStreamFrame = taskEventStreamFrameSchema.parse({
        type: "change",
        cursor,
        event,
      });
      clock.soon(() => {
        for (const onFrame of taskStreams) onFrame(frame);
      });
      return cursor;
    },
    live(envelope) {
      clock.soon(() => live.emit(envelope));
    },
    workspaceSessionUpdated(payload) {
      clock.soon(() => workspaceSessions.emit(payload));
    },
    startupProgress(event) {
      clock.soon(() => startup.emit(event));
    },
    runnersChanged(payload) {
      clock.soon(() => runners.emit({ channel: "openducktor://runners-changed", payload }));
    },
  };

  const connection: HostConnection = {
    client,
    connectionState: connectedHostConnectionState,
    hasCapability: (capability) =>
      capability !== TASK_WORKTREE_RESTORE_CAPABILITY &&
      capability !== REMOTE_RUNNERS_CAPABILITY &&
      capability !== RUNNER_RESOURCES_CAPABILITY &&
      capability !== REMOTE_CHECKOUTS_CAPABILITY &&
      capability !== REMOTE_AGENT_ASSETS_CAPABILITY &&
      capability !== REMOTE_SUBAGENTS_CAPABILITY &&
      capability !== REMOTE_MODEL_SETTINGS_CAPABILITY &&
      capability !== REMOTE_SIDE_CHATS_CAPABILITY &&
      capability !== REMOTE_SIDE_CHAT_TITLES_CAPABILITY &&
      capability !== REMOTE_SESSION_SNOOZE_CAPABILITY &&
      capability !== REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY &&
      capability !== REMOTE_SESSION_MCP_CAPABILITY,
    subscribeWorkspaceProviderSetupUpdates: noEvents,
    // The demo has one built-in workflow, so its workflow library never changes.
    subscribeWorkflowLibraryChanges: noEvents,
    subscribeBackgroundOperationProgress: () => subscribed(() => {}),
    subscribeStartupProgress: (listener) => subscribed(startup.add(listener)),
    subscribeWorkspaceSessionUpdates: (listener) => subscribed(workspaceSessions.add(listener)),
    subscribeRuntimeChanges: noEvents,
    subscribeRunnerChanges: (listener) => subscribed(runners.add(listener)),
    subscribeTaskMergeStatusUpdates: noEvents,
    subscribeBranchAutoUpdates: noEvents,
    subscribeUsageProgress: noEvents,
    subscribeBrowserTabEvents: noEvents,
    subscribeRunEvents: noEvents,
    subscribeAzureDevOpsConnectionUpdates: noEvents,
    subscribeNotificationStream: noEvents,
    observeAgentSessionLive: async (input, listener) => {
      // Subscribe first, then install the snapshot, as the host connection does.
      const attachment = createAgentSessionLiveAttachment(input, listener);
      const stop = live.add((envelope) => attachment.accept(envelope));
      try {
        attachment.install(await client.agentSessionLiveAttach(input));
      } catch (cause) {
        stop();
        throw cause;
      }
      return stop;
    },
    subscribeTaskStream: async (_input, onFrame) => {
      // A new subscription reads the current tasks first, as after a host stream gap.
      taskStreams.add(onFrame);
      const snapshot = taskEventStreamFrameSchema.parse({
        type: "snapshot_required",
        cursor: { epoch, sequence },
        reason: "buffer_gap",
      });
      clock.soon(() => {
        if (taskStreams.has(onFrame)) onFrame(snapshot);
      });
      const subscriptionId = `00000000-0000-4000-8000-${String(nextSubscription++).padStart(12, "0")}`;
      await subscribed(undefined);
      return {
        subscriptionId,
        acknowledge: async () => {},
        unsubscribe: () => {
          taskStreams.delete(onFrame);
        },
      };
    },
  };
  return { connection, events };
};
