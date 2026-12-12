import { workspaceProcessStopRequestSchema } from "@openducktor/contracts";
import type { WorkspaceProcessService } from "../../application/processes/workspace-process-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";

export const createWorkspaceProcessCommandHandlers = (service: WorkspaceProcessService) =>
  ({
    // The runner reads the input of the command before its handler runs.
    workspace_processes_list: () => service.list(),
    workspace_process_stop: (args) => service.stop(workspaceProcessStopRequestSchema.parse(args)),
  }) satisfies HostCommandHandlerDefinitions;
