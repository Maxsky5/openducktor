import type { Routine } from "@openducktor/contracts";
import type { ReactElement } from "react";

/** The schedule in words, or the cron expression as the user wrote it. */
export function RoutineScheduleText({
  routine: { scheduleText, settings },
}: {
  routine: Pick<Routine, "scheduleText" | "settings">;
}): ReactElement {
  return settings.schedule.kind === "cron" ? (
    <code className="font-mono text-[13px]">{scheduleText}</code>
  ) : (
    <>{scheduleText}</>
  );
}
