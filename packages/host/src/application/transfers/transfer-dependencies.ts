import type { SessionLaunchRuntimePort } from "../../ports/session-launch-runtime-port";
import type { Effect } from "effect";
import type { RunnerWorkspaceRef, TransferModel, TransferOwner } from "@openducktor/contracts";
import type { TransferItem, RunnerOperationInput } from "@openducktor/contracts/runner-link";
import type { HostError } from "../../effect/host-errors";
import type { HostEventBusPort } from "../../events/host-event-bus";
import type { RunnerConnection } from "../../ports/runner-registry-port";
import type { ServerInstancePort } from "../../ports/server-instance-port";
import type { TransferStorePort } from "../../ports/transfer-store-port";
import type { WorktreeFilePort } from "../../ports/worktree-file-port";
import type {
  LiveSessionRoot,
  WorkspaceSessionStorePort,
} from "../../ports/workspace-session-store-port";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { createAgentMessageDeliveryService } from "../agent-sessions/agent-message-delivery-service";
import type { createAgentSessionCommandService } from "../agent-sessions/agent-session-command-service";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service";
import type { WorkflowLaunchService } from "../agent-sessions/workflow-launch-types";
import type { RunnerRegistry } from "../runners/runner-registry";
import type { SubagentCoordinator } from "../subagents/subagent-coordinator";
import type { TaskPlacementCoordinator } from "../tasks/worktrees/task-placement";
import type { WorktreeGates } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import type { TerminalService } from "../terminals/terminal-service";
import type { WorkspaceSessionLaunchService } from "../workspaces/workspace-session-launch-service";
import type { createWorkspaceSessionOperationGate } from "../workspaces/workspace-session-operation-gate";
import type { WorkspaceSessionUpdatedPublisher } from "../workspaces/workspace-session-persistence-callbacks";
import type { WorktreeOwnerDependencies } from "../workspaces/workspace-session-worktree-owners";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";

type SessionGate = Pick<ReturnType<typeof createWorkspaceSessionOperationGate>, "run">;
type TransferQueues = Pick<
  ReturnType<typeof createAgentMessageDeliveryService>,
  "releaseQueue" | "listQueues" | "moveQueue" | "withQueueGates" | "verifyChild" | "forgetChild"
> & {
  holdForTransfer(key: string): void;
  clearTransferHold(key: string): void;
};

export type TransferDependencies = {
  store: TransferStorePort;
  queues: TransferQueues;
  runBackground(work: Effect.Effect<void, HostError>): void;
  eventBus: HostEventBusPort;
  runners: Pick<RunnerRegistry, "registry" | "subscribe">;
  peers: Pick<ServerInstancePort, "notify" | "tryGuard" | "isGuardHeld">;
  live: Pick<AgentSessionLiveControlPort, "refresh" | "read" | "hasScheduledAutoResume">;
  awaitJournal(): Effect.Effect<void, HostError>;
  terminals: Pick<TerminalService, "acquireTaskCleanup" | "acquireWorkspaceSessionCleanup">;
  worktreeFiles: Pick<WorktreeFilePort, "resolveWorktreeRemovalPath">;
  worktreeGates: Pick<WorktreeGates, "acquireWorktreeLifecycle">;
  subagents: Pick<
    SubagentCoordinator,
    "hasTransferWork" | "moveSessions" | "releaseNotices" | "start" | "tools"
  >;
  workspaceSessions: {
    store: Pick<WorkspaceSessionStorePort, "get" | "setSessionFolderState">;
    operationGate: SessionGate;
    sessionTitleGate: SessionGate;
    readSessionRootRefs(
      scope: RunnerWorkspaceRef,
    ): Effect.Effect<(LiveSessionRoot & { workspaceId: string })[], HostError>;
    publishUpdated: WorkspaceSessionUpdatedPublisher;
  };
  settings: Pick<WorkspaceSettingsService, "readRepoSettings">;
  taskPlacement: Pick<TaskPlacementCoordinator, "publish">;
  ownerReads: WorktreeOwnerDependencies;
  workflowLaunches: Pick<WorkflowLaunchService, "activeLaunches">;
  chatLaunches: Pick<WorkspaceSessionLaunchService, "activeLaunches">;
  commands: Pick<ReturnType<typeof createAgentSessionCommandService>, "resumeSession" | "handoff"> &
    Pick<SessionLaunchRuntimePort, "stopSession">;
  queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">;
  reviewKey(facts: string): string;
  prepare(
    target: RunnerConnection,
    input: RunnerOperationInput<"transfer.prepare">,
  ): Effect.Effect<void, HostError>;
  relay(
    owner: TransferOwner,
    moveId: string,
    source: RunnerConnection["link"],
    target: RunnerConnection["link"],
    item: TransferItem,
    replacement?: TransferModel,
  ): Effect.Effect<{ attachmentPath?: string | undefined }, Error>;
};
