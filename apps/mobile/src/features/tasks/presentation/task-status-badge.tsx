import type { SharedBoardState } from "@openducktor/contracts";
import { statusLabel } from "@openducktor/frontend-core/tasks/presentation/task-status-presentation";
import { memo, type ReactElement } from "react";
import { TaskChip } from "./task-chip";
import { statusChipPaint } from "./task-chip-paint";

/**
 * A task status badge in the desktop status colors. Its label carries the status, so color is
 * not the only signal.
 */
export const TaskStatusBadge = memo(function TaskStatusBadge({
  status,
}: {
  status: SharedBoardState;
}): ReactElement {
  const label = statusLabel(status);
  return (
    <TaskChip
      label={label}
      paint={statusChipPaint(status)}
      accessibilityLabel={`Status ${label}`}
    />
  );
});
