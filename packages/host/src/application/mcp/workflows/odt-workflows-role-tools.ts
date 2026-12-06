import type {
  OdtWorkflowDesignerGroupToolName,
  WorkflowRoleSaveResult,
} from "@openducktor/contracts";
import { idFromLabel, roleInputOf } from "@openducktor/workflows";
import { Effect } from "effect";
import { invalid } from "../../workflow-library/workflow-library-support";
import type { OdtWorkflowsToolDeps, OdtWorkflowsToolHandlers } from "./odt-workflows-tool-types";

/** A saved role as the tools show it: the role input with instructions. */
const roleSaveResult = (result: WorkflowRoleSaveResult) =>
  result.outcome === "saved"
    ? { outcome: "saved" as const, role: roleInputOf(result.role) }
    : result;

/** The handlers of the tools that read and change the shared workflow roles. */
export const createRoleToolHandlers = ({
  workflowLibrary: library,
}: OdtWorkflowsToolDeps): Pick<
  OdtWorkflowsToolHandlers,
  OdtWorkflowDesignerGroupToolName<"role">
> => ({
  odt_read_role: ({ roleId }) =>
    Effect.gen(function* () {
      const { roles } = yield* library.library();
      const entry = roles.find(({ role }) => role.id === roleId);
      if (!entry)
        return yield* invalid(
          `Role "${roleId}" does not exist on this host. Call odt_list_workflows to list the roles.`,
          "roleId",
        );
      const impact = yield* library.roleImpact({ roleId });
      return {
        role: { ...roleInputOf(entry.role), source: entry.source },
        workflowIds: entry.workflowIds,
        impact,
      };
    }),

  odt_create_role: ({ id, ...fields }) =>
    Effect.gen(function* () {
      const roleId =
        id ??
        idFromLabel(fields.label, new Set((yield* library.roleCatalog()).map((role) => role.id)));
      const result = yield* library.saveRole({ mode: "create", role: { ...fields, id: roleId } });
      return roleSaveResult(result);
    }),

  odt_update_role: ({ roleId, ...patch }) =>
    library.updateRolePatch({ roleId, patch }).pipe(Effect.map(roleSaveResult)),

  odt_delete_role: ({ roleId }) =>
    library.deleteRole({ roleId }).pipe(Effect.as({ roleId, outcome: "deleted" as const })),
});
