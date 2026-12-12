import type { WorkspaceRef } from "@openducktor/contracts";
import type { TaskStoreDiagnosticsService } from "../../application/diagnostics/system-diagnostics-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import {
  commandInputRecordSchema,
  commandInputStringSchema,
  type HostCommandArgs,
  requireRecord,
  requireString,
} from "./command-inputs";

/** The check of the task store of a workspace. The server runs it. */
export const createTaskStoreCheckCommandHandlers = (service: TaskStoreDiagnosticsService) =>
  ({
    task_store_check: (args) => service.taskStoreCheck(parseWorkspace(args)),
  }) satisfies HostCommandHandlerDefinitions;

const parseWorkspace = (args: HostCommandArgs): WorkspaceRef => {
  const record = requireRecord(commandInputRecordSchema.safeParse(args), "task_store_check input");
  return {
    workspaceId: requireString(
      commandInputStringSchema.safeParse(record.workspaceId),
      "workspaceId",
    ),
  };
};
