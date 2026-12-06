import type {
  OdtWorkflowDesignerToolInputs,
  OdtWorkflowDesignerToolName,
  OdtWorkflowDesignerToolResults,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { WorkflowLibraryService } from "../../workflow-library/workflow-library-service";
import type { WorkflowLibraryServiceError } from "../../workflow-library/workflow-library-support";
import type {
  WorkspaceSettingsError,
  WorkspaceSettingsService,
} from "../../workspaces/workspace-settings-service";

/** The library use cases that the `openducktor_workflows` tools run. */
export type OdtWorkflowsLibrary = Pick<
  WorkflowLibraryService,
  | "library"
  | "document"
  | "documentWithRoles"
  | "documentWithProblems"
  | "compareDraft"
  | "roleCatalog"
  | "roleImpact"
  | "create"
  | "discardDraft"
  | "publish"
  | "deleteWorkflow"
  | "setAvailabilityAndDefault"
  | "mutateDraft"
  | "saveRole"
  | "updateRolePatch"
  | "deleteRole"
>;

export type OdtWorkflowsToolDeps = {
  readonly workflowLibrary: OdtWorkflowsLibrary;
  readonly workspaceSettingsService: Pick<WorkspaceSettingsService, "listWorkspaces">;
};

export type OdtWorkflowsToolError = WorkflowLibraryServiceError | WorkspaceSettingsError;

export type OdtWorkflowsToolHandlers = {
  readonly [Name in OdtWorkflowDesignerToolName]: (
    input: OdtWorkflowDesignerToolInputs[Name],
  ) => Effect.Effect<OdtWorkflowDesignerToolResults[Name], OdtWorkflowsToolError>;
};
