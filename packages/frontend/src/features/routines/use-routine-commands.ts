import type { Routine } from "@openducktor/contracts";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { showStartedRun } from "@openducktor/frontend-core/queries/routines";
import type { RoutineFormErrors } from "@openducktor/frontend-core/routines/routine-form-model";
import { useRoutineActivation } from "@openducktor/frontend-core/routines/use-routine-activation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pause, Pencil, Play, Trash2, Zap } from "lucide-react";
import { toast } from "sonner";

export type RoutineDialogs = {
  /** With `resumeErrors`, the form shows what a resume needs first, and resumes after the save. */
  readonly edit: (routine: Routine, resumeErrors?: RoutineFormErrors) => void;
  readonly remove: (routine: Routine) => void;
};

/** Run now, Pause or Resume, and the dialogs of one Routine, for its row and its details. */
export function useRoutineCommands(routine: Routine, dialogs: RoutineDialogs) {
  const host = useHostClient();
  const queryClient = useQueryClient();
  const { workspaceId, id: routineId } = routine;
  const ref = { workspaceId, routineId };
  const { name, runnerId } = routine.settings;
  const needsRunner = runnerId === null;

  const runNow = useMutation({
    mutationFn: () => host.routineRunNow(ref),
    onSuccess: (run) => showStartedRun(queryClient, ref, run),
    onError: (cause) => toast.error(`${name} did not start`, { description: errorMessage(cause) }),
  });
  const activation = useRoutineActivation(routine, (errors) => dialogs.edit(routine, errors));
  const { isPending, setActive } = activation;

  const pauseCommand =
    routine.state === "active"
      ? { label: "Pause", Icon: Pause, run: () => setActive(false) }
      : { label: "Resume", Icon: Play, run: () => setActive(true) };
  return {
    run: {
      label: "Run now",
      Icon: Zap,
      run: () => runNow.mutate(),
      disabled: runNow.isPending || needsRunner,
      busy: runNow.isPending,
      ...(needsRunner && { reason: "Needs a runner" }),
    },
    edit: { label: "Edit", Icon: Pencil, run: () => dialogs.edit(routine) },
    /** Pause or Resume. Null for a complete Routine, which starts again with a new date. */
    pause:
      routine.state === "completed"
        ? null
        : { ...pauseCommand, disabled: isPending, busy: isPending },
    /** The switch of a row. Null as for `pause`. */
    activation: routine.state === "completed" ? null : activation,
    remove: {
      label: "Delete",
      Icon: Trash2,
      run: () => dialogs.remove(routine),
      destructive: true,
    },
  };
}
