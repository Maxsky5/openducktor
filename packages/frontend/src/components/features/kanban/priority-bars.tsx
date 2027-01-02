import { toPriorityLevel } from "@openducktor/frontend-core/tasks/board/kanban-task-badge-model";
import type { ReactElement } from "react";
import { cn } from "@/lib/utils";
import { PRIORITY_STYLES } from "./kanban-task-badge-model";

const BAR_HEIGHTS = [3.5, 5.5, 7.5, 9.5];
export function PriorityBars({ priority }: { priority: number }): ReactElement {
  const level = toPriorityLevel(priority);
  return (
    <svg
      viewBox="0 0 16 14"
      aria-hidden="true"
      fill="currentColor"
      className={cn("h-3.5 w-4", PRIORITY_STYLES[level].barsClassName)}
    >
      {BAR_HEIGHTS.map((height, index) => (
        <rect
          key={height}
          x={0.5 + index * 4}
          y={11.75 - height}
          width={3}
          height={height}
          rx={1}
          // P0 fills every bar, and P4 fills none.
          opacity={index < BAR_HEIGHTS.length - level ? 1 : 0.28}
        />
      ))}
    </svg>
  );
}
