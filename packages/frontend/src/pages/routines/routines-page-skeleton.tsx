import type { ReactElement } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { RoutineListSkeleton } from "@/features/routines/routine-list";
import { useWorkspaceState } from "@/state";
import { RoutinesPageFrame } from "./routines-page-frame";

/** The page while its code loads. */
export function RoutinesPageSkeleton(): ReactElement {
  const { workspaces } = useWorkspaceState();
  return (
    <RoutinesPageFrame action={<Skeleton className="h-8 w-29 rounded-md" />}>
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-9 w-44 rounded-lg" />
        {workspaces.length > 1 ? <Skeleton className="h-7 w-36 rounded-md" /> : null}
      </div>
      <RoutineListSkeleton />
    </RoutinesPageFrame>
  );
}
