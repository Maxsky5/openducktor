import type { WorkflowLibraryRole } from "@openducktor/contracts";
import { Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { ConfirmDialog, ConfirmSubject } from "@/components/features/confirm/confirm-dialog";
import { commandStatus, useDeleteRole } from "../use-workflow-library-commands";
import type { RowDialogProps } from "./use-row-dialog";

/** Confirms the delete of a custom role from every repository. */
export function DeleteRoleDialog({
  entry,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: RowDialogProps<WorkflowLibraryRole>): ReactElement {
  const deleteRole = useDeleteRole();
  const { pending, error } = commandStatus(deleteRole);
  const close = () => {
    deleteRole.reset();
    onOpenChange(false);
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title="Delete role"
      description="Delete this role from every repository."
      icon={Trash2}
      subject={<ConfirmSubject name={entry.role.label} id={entry.role.id} />}
      impact={{
        changes: ["Delete the role", "Delete its Settings overrides and model defaults"],
        warning: "This cannot be undone.",
      }}
      confirmLabel="Delete role"
      variant="destructive"
      pending={pending}
      error={error}
      onCloseAutoFocus={onCloseAutoFocus}
      onConfirm={() => deleteRole.mutate({ roleId: entry.role.id }, { onSuccess: close })}
    />
  );
}
