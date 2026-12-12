import { pathCheckInputSchema } from "@openducktor/contracts";
import type { SystemDiagnosticsService } from "../../application/diagnostics/system-diagnostics-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput } from "./command-inputs";

/** The checks of the machine. A runner runs them, so the input names the runner. */
export const createSystemDiagnosticsCommandHandlers = (service: SystemDiagnosticsService) =>
  ({
    path_check: (args) =>
      service.pathCheck(parseCommandInput(pathCheckInputSchema, args, "path_check").force),
    // The runner reads the input of the command before its handler runs.
    git_check: () => service.gitCheck(),
  }) satisfies HostCommandHandlerDefinitions;
