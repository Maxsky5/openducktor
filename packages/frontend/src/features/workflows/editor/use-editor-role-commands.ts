import type { WorkflowLibraryRole } from "@openducktor/contracts";
import { bindRole, roleInputOf } from "@openducktor/workflows";
import { useCallback, useMemo, useState } from "react";
import { useRoleFormDialog } from "../roles/role-form-dialog";
import { duplicateRoleInput, newRoleInput } from "../roles/role-input";
import type { EditorRoleCommands } from "./inspector/inspector-context";
import type { EditorStore } from "./model/editor-store";

/**
 * The role commands of the editor and their form. A new role binds in the draft. A copy takes
 * the place of its role in an editable draft. Role saves stay outside undo. A version switch
 * keeps the editor mounted, so the form shows only with the store that it opened for.
 */
export const useEditorRoleCommands = (
  store: EditorStore,
  libraryRoles: readonly WorkflowLibraryRole[],
) => {
  const { openRole: openForm, dialog } = useRoleFormDialog(libraryRoles);
  const [formStore, setFormStore] = useState<EditorStore | null>(null);
  const openRole = useCallback(
    (request: Parameters<typeof openForm>[0]) => {
      setFormStore(store);
      openForm(request);
    },
    [openForm, store],
  );
  const roles = useMemo<EditorRoleCommands>(() => {
    const catalogRoles = libraryRoles.map(({ role }) => role);
    return {
      newRole: () =>
        openRole({
          mode: "create",
          input: newRoleInput(catalogRoles),
          onSaved: (role) => store.getState().create((document) => bindRole(document, role.id)),
        }),
      editRole: (roleId) => {
        const entry = libraryRoles.find(({ role }) => role.id === roleId);
        if (entry)
          openRole({
            mode: entry.source === "builtin" ? "view" : "update",
            input: roleInputOf(entry.role),
          });
      },
      duplicateRole: (roleId) => {
        const role = catalogRoles.find(({ id }) => id === roleId);
        if (!role) return;
        openRole({
          mode: "create",
          input: duplicateRoleInput(role, catalogRoles),
          onSaved: (copy) => {
            const state = store.getState();
            if (!state.readOnly && state.document.definition.roles.some(({ id }) => id === roleId))
              state.rename("role", roleId, copy.id);
          },
        });
      },
    };
  }, [libraryRoles, openRole, store]);
  return { roles, roleDialog: formStore === store ? dialog : null };
};
