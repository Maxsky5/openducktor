import {
  createAutopilotLaunch,
  createAutopilotRunner,
} from "../../../application/autopilot/autopilot-runner";
import { createAutopilotService } from "../../../application/autopilot/autopilot-service";
import type { HostEventBusPort } from "../../../events/host-event-bus";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import type { NodeServerPorts } from "./node-server-ports";
import type { createNodeTaskSessionServices } from "./node-task-session-services";

type AutopilotInput = Parameters<typeof createAutopilotService>[0];

/** The Autopilot of the server. It launches the next step of a task on the runner of the task. */
export const createNodeAutopilot = ({
  ports,
  taskStore,
  settingsConfig,
  eventBus,
  taskSessions,
  holdAutomatic,
  ...dependencies
}: Pick<AutopilotInput, "notifications" | "settingsConfig" | "onBackgroundFailure"> & {
  ports: NodeServerPorts;
  taskStore: TaskStorePort;
  settingsConfig: Parameters<typeof createAutopilotRunner>[2];
  eventBus: HostEventBusPort;
  taskSessions: ReturnType<typeof createNodeTaskSessionServices>;
  holdAutomatic: NonNullable<Parameters<typeof createAutopilotLaunch>[2]>;
}) =>
  createAutopilotService({
    ...dependencies,
    settingsConfig,
    runnerFor: createAutopilotRunner(ports.runners, taskStore, settingsConfig),
    publish: (payload) => eventBus.publish({ channel: "openducktor://run-event", payload }),
    taskWorkflows: ports.taskWorkflows,
    tasks: taskSessions.taskService,
    mutations: taskSessions.taskSyncService,
    workflowLaunch: createAutopilotLaunch(
      ports.runners.registry,
      taskSessions.workflowLaunchService,
      holdAutomatic,
    ),
  });
