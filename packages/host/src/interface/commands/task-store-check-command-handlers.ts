import type { TaskStoreDiagnosticsService } from "../../application/diagnostics/system-diagnostics-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseRepoPathInput } from "./task-command-inputs";

/** The check of the task store of a workspace. The server runs it. */
export const createTaskStoreCheckCommandHandlers = (service: TaskStoreDiagnosticsService) =>
  ({
    task_store_check: (args) =>
      service.taskStoreCheck(parseRepoPathInput(args, "task_store_check input")),
  }) satisfies HostCommandHandlerDefinitions;
