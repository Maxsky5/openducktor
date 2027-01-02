import {
  isNoProjectWorkspace,
  type OdtWorkflowDesignerGroupToolName,
} from "@openducktor/contracts";
import {
  promptSummary,
  simulateWorkflowTask,
  workflowPromptPlaceholders,
} from "@openducktor/workflows";
import { Effect } from "effect";
import { invalid } from "../../workflow-library/workflow-library-support";
import type { OdtWorkflowsToolDeps, OdtWorkflowsToolHandlers } from "./odt-workflows-tool-types";

/** The handlers of the tools that act on one whole workflow, its prompts, and its checks. */
export const createWorkflowToolHandlers = ({
  workflowLibrary: library,
  workspaceSettingsService,
}: OdtWorkflowsToolDeps): Pick<
  OdtWorkflowsToolHandlers,
  OdtWorkflowDesignerGroupToolName<"workflow">
> => ({
  odt_list_workflows: () =>
    Effect.gen(function* () {
      const [{ workflows, roles, defaultWorkflowId }, workspaces] = yield* Effect.all(
        [library.library(), workspaceSettingsService.listWorkspaces()],
        { concurrency: "unbounded" },
      );
      return {
        workflows,
        roles: roles.map(({ role, source, workflowIds }) => ({
          id: role.id,
          label: role.label,
          source,
          workspaceAccess: role.workspaceAccess,
          workflowIds,
        })),
        defaultWorkflowId,
        // No project has no task board, so no workflow applies to it.
        workspaces: workspaces
          .filter(({ workspaceId }) => !isNoProjectWorkspace(workspaceId))
          .map(({ workspaceId, workspaceName }) => ({ workspaceId, name: workspaceName })),
      };
    }),

  odt_read_workflow: (input) =>
    Effect.gen(function* () {
      const { view, problems, hasDraft, versions } = yield* library.documentWithProblems(input);
      const { definition, prompts } = view.document;
      return {
        workflowId: view.workflowId,
        name: definition.label,
        source: view.source,
        kind: view.kind,
        version: view.version,
        latestVersion: view.latestVersion,
        hasDraft,
        versions,
        definition,
        prompts: prompts.map(promptSummary),
        problems,
      };
    }),

  odt_create_workflow: (input) => library.create(input),

  odt_discard_workflow_draft: ({ workflowId }) =>
    library.discardDraft({ workflowId }).pipe(
      Effect.map(({ workflowDeleted }) => ({
        workflowId,
        outcome: workflowDeleted ? ("deleted" as const) : ("kept" as const),
      })),
    ),

  odt_publish_workflow: ({ workflowId, moveTasks = [] }) =>
    library.publish({ workflowId, moveTasks }),

  odt_delete_workflow: ({ workflowId }) =>
    library
      .deleteWorkflow({ workflowId })
      .pipe(Effect.as({ workflowId, outcome: "deleted" as const })),

  odt_set_workflow_availability: (input) =>
    library
      .setAvailabilityAndDefault(input)
      .pipe(Effect.map((result) => ({ workflowId: input.workflowId, ...result }))),

  odt_read_workflow_prompt: ({ workflowId, promptId, version }) =>
    Effect.gen(function* () {
      const view = yield* library.document({ workflowId, version });
      const prompt = view.document.prompts.find(({ id }) => id === promptId);
      if (!prompt)
        return yield* invalid(
          `Workflow "${view.workflowId}" has no prompt "${promptId}". Call odt_read_workflow to list its prompts.`,
          "promptId",
        );
      return {
        workflowId: view.workflowId,
        version: view.version,
        prompt,
        placeholders: [...workflowPromptPlaceholders(view.document.definition, promptId)],
      };
    }),

  odt_simulate_workflow_task: ({ workflowId, version, ...task }) =>
    Effect.gen(function* () {
      const { view, roles } = yield* library.documentWithRoles({ workflowId, version });
      return simulateWorkflowTask({ ...task, document: view.document, roles });
    }),

  odt_compare_workflow_draft: ({ workflowId }) =>
    library.compareDraft({ workflowId }).pipe(Effect.map((result) => ({ workflowId, ...result }))),
});
