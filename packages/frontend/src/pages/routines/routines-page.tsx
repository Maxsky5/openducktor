import {
  REMOTE_ROUTINES_CAPABILITY,
  type Routine,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { routinesQueryOptions } from "@openducktor/frontend-core/queries/routines";
import { customAgentRolesQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { usePrefetchQuery, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { type ReactElement, useMemo } from "react";
import { WorkspacePicker } from "@/components/features/workspace-picker/workspace-picker";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { AllRoutinesHistory, useRoutinesHistory } from "@/features/routines/routine-history";
import { RoutineDetailsSheet } from "@/features/routines/routine-details-sheet";
import { EmptyRoutines, RoutineList, RoutineListSkeleton } from "@/features/routines/routine-list";
import { RoutineReadError } from "@/features/routines/routine-read-error";
import { ROUTINES_QUERY_KEYS } from "@/features/routines/routine-routes";
import type { RoutineDialogs } from "@/features/routines/use-routine-commands";
import { useRoutineDialogs } from "@/features/routines/use-routine-dialogs";
import { useWorkspaceState } from "@/state";
import { useRoutinesAddress } from "./use-routines-address";
import { RoutinesPageFrame } from "./routines-page-frame";

/** The Routines of every open workspace. The address holds the filter and the open details. */
export function RoutinesPage(): ReactElement {
  const isSupported = useHostCapability(REMOTE_ROUTINES_CAPABILITY);
  return isSupported ? (
    <SupportedRoutinesPage />
  ) : (
    <RoutinesPageFrame action={null}>
      <Alert role="note">
        <AlertDescription>
          This OpenDucktor server has no Routines. Update the server to use them.
        </AlertDescription>
      </Alert>
    </RoutinesPageFrame>
  );
}

const NO_WORKSPACES: readonly WorkspaceRecord[] = [];

/** The workspaces that the rows name: none when every row has the same one. */
const useRowWorkspaces = (filter: WorkspaceRecord | null): readonly WorkspaceRecord[] => {
  const { workspaces } = useWorkspaceState();
  return filter === null && workspaces.length > 1 ? workspaces : NO_WORKSPACES;
};

/** The list, or why it does not show. */
function RoutinesContent({
  routines,
  filter,
  dialogs,
}: {
  routines: UseQueryResult<Routine[]>;
  filter: WorkspaceRecord | null;
  dialogs: RoutineDialogs;
}): ReactElement {
  const rowWorkspaces = useRowWorkspaces(filter);
  const shown = useMemo(
    () =>
      (routines.data ?? [])
        .filter(({ workspaceId }) => filter === null || workspaceId === filter.workspaceId)
        .toSorted((left, right) => left.settings.name.localeCompare(right.settings.name)),
    [filter, routines.data],
  );
  if (routines.error)
    return (
      <RoutineReadError
        message={`The Routines could not load. ${errorMessage(routines.error)}`}
        isRetrying={routines.isFetching}
        onRetry={() => void routines.refetch()}
      />
    );
  if (routines.isPending) return <RoutineListSkeleton />;
  if (shown.length === 0) return <EmptyRoutines filteredBy={filter?.workspaceName ?? null} />;
  return (
    <RoutineList
      routines={shown}
      workspaces={rowWorkspaces}
      filterWorkspaceId={filter?.workspaceId ?? null}
      dialogs={dialogs}
    />
  );
}

function SupportedRoutinesPage(): ReactElement {
  const { workspaces, activeWorkspace } = useWorkspaceState();
  const routines = useQuery(routinesQueryOptions());
  const { view, filter, openRoutineId, change } = useRoutinesAddress();
  const filterWorkspaceId = filter?.workspaceId ?? null;
  const history = useRoutinesHistory(filterWorkspaceId);
  // The details and the form show a role by its name from their first frame.
  usePrefetchQuery(customAgentRolesQueryOptions());
  const { dialogs, create, elements } = useRoutineDialogs(workspaces, (routineId) => {
    if (routineId === openRoutineId) change(ROUTINES_QUERY_KEYS.routine, null);
  });
  const openRoutine = routines.data?.find(({ id }) => id === openRoutineId) ?? null;
  const rowWorkspaces = useRowWorkspaces(filter);
  const newRoutineWorkspace = filter ?? activeWorkspace ?? workspaces[0];

  return (
    <RoutinesPageFrame
      action={
        <Button
          type="button"
          size="sm"
          className="gap-1.5"
          disabled={!newRoutineWorkspace}
          onClick={() => newRoutineWorkspace && create(newRoutineWorkspace.workspaceId)}
        >
          <Plus aria-hidden="true" className="size-3.5" />
          New Routine
        </Button>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ToggleTabs
          aria-label="View"
          value={view}
          onValueChange={(next) =>
            change(ROUTINES_QUERY_KEYS.view, next === "history" ? next : null)
          }
        >
          <ToggleTabsItem value="routines">Routines</ToggleTabsItem>
          <ToggleTabsItem value="history">History</ToggleTabsItem>
        </ToggleTabs>
        {workspaces.length > 1 ? (
          <WorkspacePicker
            workspaces={workspaces}
            value={filterWorkspaceId}
            allowAll
            onValueChange={(workspaceId) => change(ROUTINES_QUERY_KEYS.workspace, workspaceId)}
            label="Workspace"
            variant="chip"
            align="end"
          />
        ) : null}
      </div>
      {view === "history" && !routines.error ? (
        <AllRoutinesHistory
          runs={history}
          routines={routines.data}
          workspaces={rowWorkspaces}
          filterWorkspaceId={filterWorkspaceId}
        />
      ) : (
        <RoutinesContent routines={routines} filter={filter} dialogs={dialogs} />
      )}
      <RoutineDetailsSheet
        open={openRoutineId !== null && routines.isSuccess}
        routine={openRoutine}
        workspace={workspaces.find(({ workspaceId }) => workspaceId === openRoutine?.workspaceId)}
        dialogs={dialogs}
        onClose={() => change(ROUTINES_QUERY_KEYS.routine, null)}
      />
      {elements}
    </RoutinesPageFrame>
  );
}
