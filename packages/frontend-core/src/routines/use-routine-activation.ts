import type { Routine } from "@openducktor/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useClientConnection, useHostClient } from "../connection/client-connection-react";
import { errorMessage } from "../lib/errors";
import { showSavedRoutine } from "../queries/routines";
import { refusedRoutineSetting, type RoutineFormErrors } from "./routine-form-model";

/**
 * Pauses or resumes a Routine. The state follows the press before the host answers. A client with a
 * Routine form takes the fields that stop a resume.
 */
export function useRoutineActivation(
  routine: Routine,
  onRefused?: (errors: RoutineFormErrors) => void,
) {
  const host = useHostClient();
  const queryClient = useQueryClient();
  const { feedback } = useClientConnection();
  const { workspaceId, id: routineId, settings, state } = routine;
  const { isPending, mutate, variables } = useMutation({
    mutationFn: (paused: boolean) => host.routineSetPaused({ workspaceId, routineId, paused }),
    onSuccess: (saved) => showSavedRoutine(queryClient, saved),
    onError: (cause, paused) => {
      const errors = paused ? null : refusedRoutineSetting(cause);
      if (errors && onRefused) onRefused(errors);
      else
        feedback.show("error", `${settings.name} could not ${paused ? "pause" : "resume"}`, {
          description: errorMessage(cause),
        });
    },
  });
  return {
    isPending,
    isActive: isPending ? !variables : state === "active",
    setActive: (isActive: boolean) => {
      if (!isPending) mutate(!isActive);
    },
  };
}
