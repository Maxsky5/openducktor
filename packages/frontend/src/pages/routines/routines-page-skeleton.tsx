import type { ReactElement } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { AllRoutinesHistorySkeleton } from "@/features/routines/routine-history";
import { RoutineListSkeleton } from "@/features/routines/routine-list";
import { useWorkspaceState } from "@/state";
import { useRoutinesAddress } from "./use-routines-address";
import { RoutinesPageFrame } from "./routines-page-frame";

/** The page while its code loads. */
export function RoutinesPageSkeleton(): ReactElement {
  const { workspaces } = useWorkspaceState();
  const { view } = useRoutinesAddress();
  return (
    <RoutinesPageFrame action={<Skeleton className="h-8 w-29.25 rounded-md" />}>
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-9 w-40.25 rounded-lg" />
        {workspaces.length > 1 ? <Skeleton className="h-7 w-36.5 rounded-md" /> : null}
      </div>
      {view === "history" ? <AllRoutinesHistorySkeleton /> : <RoutineListSkeleton />}
    </RoutinesPageFrame>
  );
}
