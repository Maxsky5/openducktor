import type { Routine } from "@openducktor/contracts";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { refreshWorkspaceRoutines } from "@openducktor/frontend-core/queries/routines";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { ConfirmDialog } from "@/components/features/confirm/confirm-dialog";

export function RoutineDeleteDialog({
  routine,
  open,
  onOpenChange,
  onCloseAutoFocus,
  onDeleted,
}: {
  routine: Routine;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  onDeleted: (routineId: string) => void;
}): ReactElement {
  const host = useHostClient();
  const queryClient = useQueryClient();
  const { workspaceId, id: routineId } = routine;
  const remove = useMutation({
    mutationFn: () => host.routineDelete({ workspaceId, routineId }),
    onSuccess: () => {
      onDeleted(routineId);
      onOpenChange(false);
      void refreshWorkspaceRoutines(queryClient, workspaceId, routineId);
    },
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Delete Routine"
      description="No session starts for this Routine after the delete."
      icon={Trash2}
      subject={<span className="text-sm font-medium wrap-anywhere">{routine.settings.name}</span>}
      impact={{
        changes: ["The Routine and its settings", "The history of its runs"],
        kept: ["Its sessions and their worktrees"],
        warning: "You cannot undo this.",
      }}
      confirmLabel="Delete Routine"
      variant="destructive"
      pending={remove.isPending}
      error={remove.error ? errorMessage(remove.error) : null}
      onConfirm={() => remove.mutate()}
    />
  );
}
