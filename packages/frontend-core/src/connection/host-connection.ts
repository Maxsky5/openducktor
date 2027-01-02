import type {
  AgentSessionLiveAttachInput,
  AgentSessionLiveEnvelope,
  HostEventPayload,
  HostEventEnvelopeFor,
  SessionStartupProgressEvent,
  BackgroundOperationProgressEvent,
  NotificationStreamFrame,
  TaskEventCursor,
  TaskEventStreamFrame,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import type { ConnectionControlEvent } from "../recovery/connection-control-events";
import type { HostConnectionStateSource } from "./host-connection-state";

/** Reconnect handlers return the recovery that must finish before remote work unlocks. */
export type ConnectionControlListener = (payload: ConnectionControlEvent) => void | Promise<void>;

/** Logs a listener failure when the transport cannot await the listener. */
export const logListenerFailure = (result: void | Promise<void>): void => {
  void Promise.resolve(result).catch((cause: unknown) => {
    console.error("Host event listener failed", cause);
  });
};

/** Run events, such as Autopilot outcomes. Control events report stream loss and reconnects. */
export type RunEventListener = (
  payload: HostEventPayload<"openducktor://run-event"> | ConnectionControlEvent,
) => void | Promise<void>;
export type AzureDevOpsConnectionUpdateListener = (
  payload: HostEventPayload<"openducktor://azure-devops-connection-updated">,
) => void;
export type WorkspaceProviderSetupUpdateListener = (
  payload: HostEventPayload<"openducktor://workspace-provider-setup-updated">,
) => void;
export type WorkspaceSessionUpdateListener = (
  payload: HostEventPayload<"openducktor://workspace-session-updated"> | ConnectionControlEvent,
) => void | Promise<void>;
/** Host runtime lifecycle changes. Control events report stream loss and reconnects. */
export type RunnerChangeListener = (
  payload:
    | HostEventEnvelopeFor<
        | "openducktor://runner-transfers-updated"
        | "openducktor://runners-changed"
        | "openducktor://model-favorites-changed"
        | "openducktor://model-settings-changed"
      >
    | ConnectionControlEvent,
) => void | Promise<void>;
export type RuntimeChangeListener = (
  payload: HostEventPayload<"openducktor://runtime-changed"> | ConnectionControlEvent,
) => void | Promise<void>;

/** Merge detection snapshots of a workspace. Control events report stream loss and reconnects. */
type TaskMergeStatusUpdateListener = (
  payload: HostEventPayload<"openducktor://task-merge-status-updated"> | ConnectionControlEvent,
) => void | Promise<void>;

/** Automatic branch updates of a workspace. Control events report stream loss and reconnects. */
type BranchAutoUpdateListener = (
  payload: HostEventPayload<"openducktor://branch-auto-update-updated"> | ConnectionControlEvent,
) => void | Promise<void>;

/** Usage index progress. Control events report stream loss and reconnects. */
export type UsageProgressListener = (
  payload: HostEventPayload<"openducktor://usage-index-progress"> | ConnectionControlEvent,
) => void | Promise<void>;

/** Workflow library commits other than draft saves. Control events report stream loss and reconnects. */
export type WorkflowLibraryChangeListener = (
  payload: HostEventPayload<"openducktor://workflow-library-changed"> | ConnectionControlEvent,
) => void | Promise<void>;

/** Changes of Routines and their runs. Control events report stream loss and reconnects. */
export type RoutineChangeListener = (
  payload: HostEventPayload<"openducktor://routines-changed"> | ConnectionControlEvent,
) => void | Promise<void>;

export type StartupProgressListener = (
  event: SessionStartupProgressEvent | ConnectionControlEvent,
) => void | Promise<void>;

/** Browser tab changes. Control events report stream loss and reconnects. */
export type BrowserTabEventListener = (
  payload: HostEventPayload<"openducktor://browser-event"> | ConnectionControlEvent,
) => void | Promise<void>;

export type TaskStreamFrame = TaskEventStreamFrame;

export type TaskStreamSubscription = {
  subscriptionId: string;
  acknowledge(cursor: TaskEventCursor): Promise<void>;
  unsubscribe(): void | Promise<void>;
};

/** The typed commands and the event streams of one host. */
export type HostConnection = {
  connectRunnerStream?: import("@openducktor/host-client/remote").RemoteHostClient["connectRunnerStream"];
  /** Whether the host is reachable. A lost connection lets background work wait quietly. */
  connectionState: HostConnectionStateSource;
  /**
   * Whether the host serves an optional remote capability. A host in the same app serves every
   * capability, so a local connection leaves this out.
   */
  hasCapability?: (capability: string) => boolean;
  subscribeWorkspaceProviderSetupUpdates: (
    listener: WorkspaceProviderSetupUpdateListener,
  ) => Promise<() => void>;
  client: HostClient;
  backgroundOperationHostEpoch?: () => string | undefined;
  subscribeBackgroundOperationProgress: (
    listener: (event: BackgroundOperationProgressEvent | ConnectionControlEvent) => void,
  ) => Promise<() => void>;
  subscribeStartupProgress: (listener: StartupProgressListener) => Promise<() => void>;
  subscribeWorkspaceSessionUpdates: (
    listener: WorkspaceSessionUpdateListener,
  ) => Promise<() => void>;
  subscribeRunnerChanges: (listener: RunnerChangeListener) => Promise<() => void>;
  subscribeRuntimeChanges: (listener: RuntimeChangeListener) => Promise<() => void>;
  subscribeTaskMergeStatusUpdates: (listener: TaskMergeStatusUpdateListener) => Promise<() => void>;
  subscribeBranchAutoUpdates: (listener: BranchAutoUpdateListener) => Promise<() => void>;
  subscribeUsageProgress: (listener: UsageProgressListener) => Promise<() => void>;
  subscribeWorkflowLibraryChanges: (listener: WorkflowLibraryChangeListener) => Promise<() => void>;
  subscribeRoutineChanges: (listener: RoutineChangeListener) => Promise<() => void>;
  subscribeBrowserTabEvents: (listener: BrowserTabEventListener) => Promise<() => void>;
  subscribeRunEvents: (listener: RunEventListener) => Promise<() => void>;
  subscribeAzureDevOpsConnectionUpdates: (
    listener: AzureDevOpsConnectionUpdateListener,
  ) => Promise<() => void>;
  observeAgentSessionLive: (
    input: AgentSessionLiveAttachInput,
    listener: (envelope: AgentSessionLiveEnvelope) => void,
  ) => Promise<() => void>;
  subscribeNotificationStream: (
    onFrame: (frame: NotificationStreamFrame) => void,
    onFailure: (cause: unknown) => void,
  ) => Promise<() => void>;
  subscribeTaskStream: (
    input: { cursor: TaskEventCursor | null },
    onFrame: (frame: TaskStreamFrame) => void,
    onTerminalFailure?: (cause: unknown) => void,
    signal?: AbortSignal,
    /** A remote subscription survives a disconnect, but its unfinished snapshot does not. */
    onDisconnect?: () => void,
  ) => Promise<TaskStreamSubscription>;
};
