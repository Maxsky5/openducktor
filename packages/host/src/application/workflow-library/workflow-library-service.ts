import { createWorkflowDraftCommands } from "./workflow-library-draft-commands";
import { createWorkflowLibraryQueries } from "./workflow-library-queries";
import { createWorkflowRoleCommands } from "./workflow-library-role-commands";
import type { DraftCheckCache, WorkflowLibraryServiceDeps } from "./workflow-library-support";
import { createWorkflowCommands } from "./workflow-library-workflow-commands";

export type {
  WorkflowLibraryCommandInputs,
  WorkflowLibraryServiceDeps,
} from "./workflow-library-support";
export type { WorkflowDraftMutation } from "./workflow-library-draft-commands";

/** The workflow library use cases: reads, draft writes, workflow mutations, and role mutations. */
export const createWorkflowLibraryService = (deps: WorkflowLibraryServiceDeps) => {
  const draftChecks: DraftCheckCache = new Map();
  return {
    ...createWorkflowLibraryQueries(deps, draftChecks),
    ...createWorkflowDraftCommands(deps, draftChecks),
    ...createWorkflowCommands(deps),
    ...createWorkflowRoleCommands(deps),
  };
};

export type WorkflowLibraryService = ReturnType<typeof createWorkflowLibraryService>;
