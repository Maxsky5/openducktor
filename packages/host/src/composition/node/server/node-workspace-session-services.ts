import type { SessionFoldersPort } from "../../../ports/session-folders-port";
import { Effect } from "effect";
import { createWorkspaceSessionImportService } from "../../../application/workspaces/workspace-session-import-service";
import { createWorkspaceSessionService } from "../../../application/workspaces/workspace-session-service";
import { createWorkspaceSessionLaunchService } from "../../../application/workspaces/workspace-session-launch-service";
import {
  createWorkspaceSessionPullRequestSync,
  type WorkspaceSessionPullRequestSyncDependencies,
} from "../../../application/workspaces/workspace-session-pull-request-sync";
import type { NotificationService } from "../../../application/notifications/notification-service";
import type { NodeServerCoreInput } from "./node-server-core-types";
import { createWorkspaceSessionCommandHandlers } from "../../../interface/commands/workspace-session-command-handlers";
import { createWorkspaceSessionImportCommandHandlers } from "../../../interface/commands/workspace-session-import-command-handlers";
import { createWorkspaceSessionLaunchCommandHandlers } from "../../../interface/commands/workspace-session-launch-command-handlers";

type Input = Omit<
  Parameters<typeof createWorkspaceSessionService>[0],
  "runForkSourceOperation" | "hasUnresolvedHandoff" | "live"
> &
  Parameters<typeof createWorkspaceSessionImportService>[0] & {
    naming: Parameters<typeof createWorkspaceSessionLaunchService>[0]["naming"];
    chatNaming: Parameters<typeof createWorkspaceSessionLaunchService>[0]["chatNaming"];
    live: Omit<
      Parameters<typeof createWorkspaceSessionService>[0]["live"],
      "resumeSession" | "forkSession"
    > &
      Parameters<typeof createWorkspaceSessionLaunchService>[0]["live"];
    eventBus: NodeServerCoreInput["eventBus"];
    commands: Parameters<typeof createWorkspaceSessionLaunchService>[0]["commands"] &
      Pick<
        ReturnType<
          typeof import("../../../application/agent-sessions/agent-session-command-service").createAgentSessionCommandService
        >,
        "prepareSessionCreation" | "resumeSession" | "runForkSourceOperation" | "handoff"
      >;
    resolveParts: Parameters<typeof createWorkspaceSessionLaunchService>[0]["resolveParts"];
    runtime: Parameters<typeof createWorkspaceSessionLaunchService>[0]["runtime"];
    settingsConfig: WorkspaceSessionPullRequestSyncDependencies["settingsConfig"];
    settings: Parameters<typeof createWorkspaceSessionLaunchService>[0]["settings"];
    sessionFolders: SessionFoldersPort;
    notifications: Pick<
      NotificationService,
      "acceptSessionAutoArchived" | "acceptSessionAutoArchiveBlocked"
    >;
  };

export const createNodeWorkspaceSessionServices = ({
  eventBus,
  commands,
  notifications,
  ...dependencies
}: Input) => {
  const workspaceSessionService = createWorkspaceSessionService({
    ...dependencies,
    hasUnresolvedHandoff: (ref) =>
      commands.handoff?.hasUnresolvedHandoff({ ...ref, kind: "workspace_session" }) === true,
    runForkSourceOperation: commands.runForkSourceOperation,
    live: {
      ...dependencies.live,
      resumeSession: commands.resumeSession,
      forkSession: commands.prepareSessionCreation.forkSession,
    },
  });
  const sessionPullRequests = createWorkspaceSessionPullRequestSync({
    store: dependencies.store,
    settingsConfig: dependencies.settingsConfig,
    publishUpdated: dependencies.publishUpdated,
    sessions: workspaceSessionService,
    notifyArchived: notifications.acceptSessionAutoArchived,
    notifyArchiveBlocked: notifications.acceptSessionAutoArchiveBlocked,
  });
  const workspaceSessionImports = createWorkspaceSessionImportService(dependencies);
  const workspaceSessionLaunchService = createWorkspaceSessionLaunchService({
    ...dependencies,
    commands,
  });
  const unsubscribeImportCatalogs = eventBus.subscribe(
    "openducktor://runtime-changed",
    (envelope) => {
      if (envelope.channel !== "openducktor://runtime-changed") return;
      const { runnerId } = envelope.payload;
      if (!runnerId) return;
      if (envelope.payload.type === "runtime_profile_changed") {
        const { profile } = envelope.payload;
        Effect.runFork(
          workspaceSessionImports.releaseRuntime(
            profile.id,
            profile.status?.state === "ready" ? profile.status.runtimeId : null,
            runnerId,
          ),
        );
        return;
      }
      if (envelope.payload.type !== "runtime_changed") return;
      const { status } = envelope.payload;
      Effect.runFork(
        workspaceSessionImports.releaseRuntime(
          status.kind,
          status.state === "ready" ? status.runtimeId : null,
          runnerId,
        ),
      );
    },
  );
  return {
    handlers: {
      ...createWorkspaceSessionCommandHandlers(
        workspaceSessionService,
        dependencies.publishUpdated,
      ),
      ...createWorkspaceSessionImportCommandHandlers(workspaceSessionImports),
      ...createWorkspaceSessionLaunchCommandHandlers(workspaceSessionLaunchService),
    },
    workspaceSessionService,
    sessionPullRequests,
    workspaceSessionImports,
    workspaceSessionLaunchService,
    unsubscribeImportCatalogs,
  };
};
