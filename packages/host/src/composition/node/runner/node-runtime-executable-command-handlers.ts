import type { ReadEnvironment } from "../../../ports/user-environment-port";
import type { RuntimeDefinitionsService } from "../../../application/runtimes/runtime-definitions-service";
import { createRuntimeExecutableCheckService } from "../../../application/runtimes/runtime-executable-check-service";
import { createRuntimeExecutableCommandHandlers } from "../../../interface/commands/runtime-executable-command-handlers";
import type { RuntimeHealthPort } from "../../../ports/runtime-health-port";
import type { ToolDiscoveryPort } from "../../../ports/tool-discovery-port";

/** The command that checks the runtime executables of the runner. */
export const createNodeRuntimeExecutableCommandHandlers = ({
  runtimeDefinitionsService,
  runtimeHealth,
  toolDiscovery,
  readEnv,
}: {
  runtimeDefinitionsService: RuntimeDefinitionsService;
  runtimeHealth: RuntimeHealthPort;
  toolDiscovery: ToolDiscoveryPort;
  readEnv: ReadEnvironment;
}) =>
  createRuntimeExecutableCommandHandlers(
    createRuntimeExecutableCheckService({
      runtimeDefinitionsService,
      runtimeHealth,
      toolDiscovery,
      readEnv,
    }),
  );
