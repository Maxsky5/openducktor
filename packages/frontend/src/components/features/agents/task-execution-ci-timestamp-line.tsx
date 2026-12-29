import type { ReactElement } from "react";
import { humanDate } from "@openducktor/frontend-core/tasks/presentation/task-display";

export function TaskExecutionCiTimestampLine({ timestamp }: { timestamp: string }): ReactElement {
  return (
    <span>
      <time dateTime={timestamp} title={timestamp}>
        {humanDate(timestamp)}
      </time>
    </span>
  );
}
