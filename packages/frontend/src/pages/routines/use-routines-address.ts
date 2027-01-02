import { useSearchParams } from "react-router";
import { ROUTINES_QUERY_KEYS, type RoutinesView } from "@/features/routines/routine-routes";
import { useWorkspaceState } from "@/state";

const readView = (value: string | null): RoutinesView =>
  value === "history" ? "history" : "routines";

/** The view, the workspace filter, and the open Routine of the address. */
export function useRoutinesAddress() {
  const { workspaces } = useWorkspaceState();
  const [params, setParams] = useSearchParams();
  const workspaceId = params.get(ROUTINES_QUERY_KEYS.workspace);
  return {
    filter: workspaces.find((workspace) => workspace.workspaceId === workspaceId) ?? null,
    view: readView(params.get(ROUTINES_QUERY_KEYS.view)),
    openRoutineId: params.get(ROUTINES_QUERY_KEYS.routine),
    change: (key: string, value: string | null) =>
      setParams((current) => {
        const next = new URLSearchParams(current);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      }),
  };
}
