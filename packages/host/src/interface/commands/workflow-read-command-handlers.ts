import type { WorkspaceWorkflowPort } from "../../ports/task-workflow-port";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput } from "./command-inputs";
import { workspaceConfigReadInputSchema } from "@openducktor/contracts";

export const createWorkflowReadCommandHandlers = (
  workspaceWorkflows: Pick<WorkspaceWorkflowPort, "catalog" | "context">,
) =>
  ({
    workflow_catalog_get: () => workspaceWorkflows.catalog(),
    workspace_workflow_get: (args) =>
      workspaceWorkflows.context({
        workspaceId: parseCommandInput(
          workspaceConfigReadInputSchema,
          args,
          "workspace_workflow_get",
        ).workspaceId,
      }),
  }) satisfies HostCommandHandlerDefinitions;
