import type { Routine } from "@openducktor/contracts";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { showSavedRoutine, showStartedRun } from "@openducktor/frontend-core/queries/routines";
import {
  refusedRoutineSetting,
  type RoutineFormErrors,
} from "@openducktor/frontend-core/routines/routine-form-model";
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
  const setPaused = useMutation({
    mutationFn: (paused: boolean) => host.routineSetPaused({ ...ref, paused }),
    onSuccess: (saved) => showSavedRoutine(queryClient, saved),
    onError: (cause, paused) => {
      const errors = paused ? null : refusedRoutineSetting(cause);
      if (errors) dialogs.edit(routine, errors);
      else
        toast.error(`${name} could not ${paused ? "pause" : "resume"}`, {
          description: errorMessage(cause),
        });
    },
  });

  const pauseCommand =
    routine.state === "active"
      ? { label: "Pause", Icon: Pause, run: () => setPaused.mutate(true) }
      : { label: "Resume", Icon: Play, run: () => setPaused.mutate(false) };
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
        : { ...pauseCommand, disabled: setPaused.isPending, busy: setPaused.isPending },
    /** The switch of a row. It follows the click before the host answers. Null as for `pause`. */
    activation:
      routine.state === "completed"
        ? null
        : {
            isActive: setPaused.isPending ? !setPaused.variables : routine.state === "active",
            setActive: (isActive: boolean) => {
              if (!setPaused.isPending) setPaused.mutate(!isActive);
            },
          },
    remove: {
      label: "Delete",
      Icon: Trash2,
      run: () => dialogs.remove(routine),
      destructive: true,
    },
  };
}
