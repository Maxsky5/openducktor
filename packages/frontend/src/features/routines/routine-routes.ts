export const ROUTINES_PATH = "/routines";

/**
 * `view` selects the list or the history, `workspace` limits it to one workspace, and `routine`
 * shows the details of one Routine.
 */
export const ROUTINES_QUERY_KEYS = {
  view: "view",
  workspace: "workspace",
  routine: "routine",
} as const;
export type RoutinesView = "routines" | "history";

/** The address of the details of a Routine. A null workspace keeps every workspace in the list. */
export const routinePath = ({
  workspaceId,
  routineId,
  view = "routines",
}: {
  workspaceId: string | null;
  routineId: string;
  view?: RoutinesView;
}): string => {
  const params = new URLSearchParams();
  if (view === "history") params.set(ROUTINES_QUERY_KEYS.view, view);
  if (workspaceId !== null) params.set(ROUTINES_QUERY_KEYS.workspace, workspaceId);
  params.set(ROUTINES_QUERY_KEYS.routine, routineId);
  return `${ROUTINES_PATH}?${params.toString()}`;
};
