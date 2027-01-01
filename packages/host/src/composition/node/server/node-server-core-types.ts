import type { McpDelegationTools } from "../../../application/mcp/odt-mcp-bridge-tool-context";
import type { Effect } from "effect";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { EffectHostCommandRouter } from "../../../interface/router/host-command-router";
import type { OpenTerminalSession } from "../../../interface/runner-link/server/terminal-relay";
import type { createRunnerResources } from "../../../interface/runner-link/server/runner-resources";
import type { NodeServerPorts } from "./node-server-ports";
import type { createNodeServerHandlers } from "./node-server-handlers";
import type { GitProviderFetch } from "../../../adapters/git-providers/git-provider-fetch";
import type { NotificationStream } from "../../../application/notifications/notification-stream";
import type { TaskAssetReadService } from "../../../application/task-assets/task-asset-read-service";
import type { TaskEventPublicationReporter } from "../../../application/tasks/sync/task-sync-service";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-model";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import type { TaskEventStreamPort } from "../../../events/task-event-stream";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import type { HostLifecycleLogger } from "../../host-lifecycle";

/** The inputs of the host process that the server core reads. */
export type NodeServerCoreInput = {
  mcpDelegation?: McpDelegationTools | undefined;
  /** The fetch of the Azure DevOps and GitLab REST adapters. */
  gitProviderFetch?: GitProviderFetch | undefined;
  eventBus: HostEventBusPort;
  lifecycleLogger?: HostLifecycleLogger;
  onBackgroundFailure(failure: HostOperationErrorAggregate): Effect.Effect<void, never>;
  taskEventPublicationReporter: TaskEventPublicationReporter;
  taskStore?: TaskStorePort;
};

/** The server core. The process root attaches the transports. */
export type NodeServerCore = EffectHostCommandRouter & {
  readonly openTerminalSession: OpenTerminalSession;
  readonly previewAttachment: ReturnType<typeof createRunnerResources>["preview"];
  readonly streamRunner: ReturnType<typeof createRunnerResources>["streamRunner"];
  readonly streamMedia: ReturnType<typeof createRunnerResources>["streamMedia"];
  readonly taskAssetReadService: TaskAssetReadService;
  readonly notificationStream: NotificationStream;
  readonly hostInstanceId: string;
  /** The remote control settings, which the shell's remote access keeps. */
  readonly hostSettings: Pick<
    WorkspaceSettingsService,
    "readRemoteAccessSettings" | "saveRemoteAccessSettings"
  >;
  readonly taskEventStream: TaskEventStreamPort;
  readonly runners: NodeServerPorts["runners"];
  readonly createSide: ReturnType<typeof createNodeServerHandlers>["createSide"];
};
