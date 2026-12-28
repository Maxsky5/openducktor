import type { createWorkflowReads } from "../../application/tasks/workflow-reads";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput } from "./command-inputs";
import { workspaceConfigReadInputSchema } from "@openducktor/contracts";

export const createWorkflowReadCommandHandlers = (reads: ReturnType<typeof createWorkflowReads>) =>
  ({
    workflow_catalog_get: () => reads.catalog(),
    workspace_workflow_get: (args) =>
      reads.workspace({
        workspaceId: parseCommandInput(
          workspaceConfigReadInputSchema,
          args,
          "workspace_workflow_get",
        ).workspaceId,
      }),
  }) satisfies HostCommandHandlerDefinitions;
