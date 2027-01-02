import type { Routine, WorkspaceRecord } from "@openducktor/contracts";
import { showSavedRoutine } from "@openducktor/frontend-core/queries/routines";
import type { RoutineFormErrors } from "@openducktor/frontend-core/routines/routine-form-model";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useCallback, useMemo, useRef } from "react";
import { focusedElement, returnFocusOnClose } from "@/components/ui/open-dialogs";
import { useDialogEditor } from "@/components/ui/use-dialog-editor";
import { RoutineDeleteDialog } from "./routine-delete-dialog";
import { RoutineFormDialog } from "./routine-form-dialog";
import type { RoutineDialogs } from "./use-routine-commands";

type RoutineForm = {
  routine: Routine | null;
  /** The workspace of a new Routine. */
  workspaceId: string;
  resumeErrors: RoutineFormErrors | null;
};

/** The form and the delete question of the Routines page. */
export function useRoutineDialogs(
  workspaces: readonly WorkspaceRecord[],
  onDeleted: (routineId: string) => void,
) {
  const queryClient = useQueryClient();
  const form = useDialogEditor<RoutineForm>();
  const removal = useDialogEditor<Routine>();
  // The control that opened a dialog. Radix returns the focus only to a dialog trigger.
  const opener = useRef<HTMLElement | null>(null);
  const onCloseAutoFocus = returnFocusOnClose(() => opener.current);

  const { show: openForm } = form;
  const { show: openRemoval } = removal;
  const showForm = useCallback(
    (next: RoutineForm) => {
      opener.current = focusedElement();
      openForm(next);
    },
    [openForm],
  );
  // Stable, so the rows of the list do not render again when a dialog opens.
  const dialogs = useMemo<RoutineDialogs>(
    () => ({
      edit: (routine, resumeErrors) =>
        showForm({
          routine,
          workspaceId: routine.workspaceId,
          resumeErrors: resumeErrors ?? null,
        }),
      remove: (routine) => {
        opener.current = focusedElement();
        openRemoval(routine);
      },
    }),
    [openRemoval, showForm],
  );
  const elements: ReactElement = (
    <>
      {form.editor ? (
        <RoutineFormDialog
          key={form.editor.key}
          open={form.editor.open}
          onOpenChange={(open) => !open && form.close()}
          onCloseAutoFocus={onCloseAutoFocus}
          workspaces={workspaces}
          {...form.editor.value}
          onSaved={(saved) => showSavedRoutine(queryClient, saved)}
        />
      ) : null}
      {removal.editor ? (
        <RoutineDeleteDialog
          key={removal.editor.key}
          routine={removal.editor.value}
          open={removal.editor.open}
          onDeleted={onDeleted}
          onOpenChange={(open) => !open && removal.close()}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      ) : null}
    </>
  );
  return {
    dialogs,
    create: (workspaceId: string) => showForm({ routine: null, workspaceId, resumeErrors: null }),
    elements,
  };
}
