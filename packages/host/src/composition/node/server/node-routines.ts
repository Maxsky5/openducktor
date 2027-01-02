import { Effect } from "effect";
import type { NotificationService } from "../../../application/notifications/notification-service";
import {
  createRoutineService,
  type RoutineServiceDependencies,
} from "../../../application/routines/routine-service";
import {
  createRoutineTools,
  type RoutineToolsDependencies,
} from "../../../application/routines/routine-tools";
import { openPullRequestSync } from "../../../application/tasks/sync/pull-request-sync-target";
import type { SessionSnoozeService } from "../../../application/agent-sessions/session-snooze-service";
import { toHostOperationError } from "../../../effect/host-errors";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import { createRoutineCommandHandlers } from "../../../interface/commands/routine-command-handlers";
import type { NodeServerPorts } from "./node-server-ports";
import type { createNodeWorkspaceSessionServices } from "./node-workspace-session-services";

type NodeRoutinesInput = Pick<
  RoutineServiceDependencies,
  "store" | "readModelPreferences" | "queries" | "live"
> & {
  settings: RoutineServiceDependencies["settings"] & RoutineToolsDependencies["settings"];
  subagents: RoutineServiceDependencies["subagents"] &
    Pick<RoutineToolsDependencies, "identifyCaller">;
  ports: NodeServerPorts;
  workspaceChats: ReturnType<typeof createNodeWorkspaceSessionServices>;
  workspaceSessions: {
    store: RoutineServiceDependencies["sessions"];
    publishUpdated: RoutineServiceDependencies["publishSession"];
  };
  snoozes: Pick<SessionSnoozeService, "isSnoozed">;
  notifications: Pick<
    NotificationService,
    "acceptRoutineProblem" | "ignoreLaunchFailure" | "stream"
  >;
  eventBus: HostEventBusPort;
  openPullRequestPass: (workspaceId: string) => ReturnType<typeof openPullRequestSync>;
};

/**
 * The Routines of the server, with the changes of runners and harnesses that they wait for, and
 * their entry points for clients and agents.
 */
export const createNodeRoutines = ({
  ports,
  workspaceChats,
  workspaceSessions,
  snoozes,
  notifications,
  eventBus,
  openPullRequestPass,
  ...dependencies
}: NodeRoutinesInput) => {
  const { runner, runners, peers } = ports;
  const { registry } = runners;
  const routines = createRoutineService({
    ...dependencies,
    sessions: workspaceSessions.store,
    publishSession: workspaceSessions.publishUpdated,
    registry,
    tryGuard: peers.tryGuard,
    peerWork: peers.work,
    runtime: runner.runtimes.registry,
    git: runner.git,
    loadCatalog: dependencies.queries.loadRuntimeCatalog,
    findEntry: runner.filesystem.findEntry,
    launches: workspaceChats.workspaceSessionLaunchService,
    archives: workspaceChats.workspaceSessionService,
    readMergedHead: (workspaceId, session) =>
      workspaceChats.sessionPullRequests
        .readMergedHeadOf(session, openPullRequestPass(workspaceId))
        .pipe(
          Effect.mapError((cause) => toHostOperationError(cause, "routines.readMergedPullRequest")),
        ),
    isSnoozed: (ref) => snoozes.isSnoozed({ kind: "workspace_session", ...ref }),
    publish: (payload) => eventBus.publish({ channel: "openducktor://routines-changed", payload }),
    notifyProblem: notifications.acceptRoutineProblem,
    ignoreLaunchFailure: notifications.ignoreLaunchFailure,
    reportHealth: (message) =>
      notifications.stream.publishHealth({
        scope: "routines",
        source: "session",
        message: message?.slice(0, 1000) ?? null,
      }),
  });
  const unsubscribes: Array<() => void> = [];
  return {
    ...routines,
    commandHandlers: createRoutineCommandHandlers(routines),
    tools: createRoutineTools({
      routines,
      registry,
      settings: dependencies.settings,
      identifyCaller: dependencies.subagents.identifyCaller,
    }),
    initialize: () =>
      Effect.suspend(() => {
        unsubscribes.push(
          runners.subscribe(routines.readinessChanged),
          eventBus.subscribe("openducktor://runtime-changed", ({ payload }) => {
            if (payload.type !== "runtime_impact_changed") routines.readinessChanged();
          }),
        );
        return routines.initialize();
      }),
    dispose: () =>
      Effect.suspend(() => {
        for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
        return routines.dispose();
      }),
  };
};
export type NodeRoutines = ReturnType<typeof createNodeRoutines>;
