import type { MachineResourcesService } from "../../application/machine-resources/machine-resources-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";

export const createMachineResourcesCommandHandlers = (service: MachineResourcesService) =>
  ({
    // The runner reads the input of the command before its handler runs.
    runner_resources_read: () => service.read(),
  }) satisfies HostCommandHandlerDefinitions;
