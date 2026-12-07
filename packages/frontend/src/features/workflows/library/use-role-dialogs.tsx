import type { WorkflowLibraryRole } from "@openducktor/contracts";
import { roleInputOf } from "@openducktor/workflows";
import type { RefObject } from "react";
import { useRoleFormDialog } from "../roles/role-form-dialog";
import { duplicateRoleInput, newRoleInput } from "../roles/role-input";
import { useDialogOpener } from "../use-dialog-opener";
import { DeleteRoleDialog } from "./delete-role-dialog";
import { useRowDialog } from "./use-row-dialog";
import type { RoleRowCommands } from "./workflow-roles-section";

/**
 * The role form and the role delete of the Workflows page. Each dialog stays mounted while it
 * closes, and the control that opened it takes the focus back, or `fallback` when it is gone.
 */
export const useRoleDialogs = (
  roles: readonly WorkflowLibraryRole[],
  fallback: RefObject<HTMLElement | null>,
) => {
  const opener = useDialogOpener(fallback);
  const { openRole, dialog: roleForm } = useRoleFormDialog(roles, opener.onCloseAutoFocus);
  const deleteDialog = useRowDialog<"delete", WorkflowLibraryRole>(fallback);
  const catalogRoles = roles.map(({ role }) => role);
  const openFormFrom = (element: HTMLElement | null, request: Parameters<typeof openRole>[0]) => {
    opener.remember(element);
    openRole(request);
  };
  const commands: RoleRowCommands = {
    create: (element) =>
      openFormFrom(element, { mode: "create", input: newRoleInput(catalogRoles) }),
    open: (entry, element) =>
      openFormFrom(element, {
        mode: entry.source === "builtin" ? "view" : "update",
        input: roleInputOf(entry.role),
      }),
    duplicate: (entry, element) =>
      openFormFrom(element, {
        mode: "create",
        input: duplicateRoleInput(entry.role, catalogRoles),
      }),
    remove: (entry, element) => deleteDialog.show("delete", entry, element),
  };
  const dialogs = (
    <>
      {deleteDialog.current ? <DeleteRoleDialog {...deleteDialog.current.props} /> : null}
      {roleForm}
    </>
  );
  return { commands, dialogs };
};
