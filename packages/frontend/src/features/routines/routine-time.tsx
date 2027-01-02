import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import {
  routineInstantWithZone,
  routineMoment,
} from "@openducktor/frontend-core/routines/routine-labels";
import type { ReactElement } from "react";

/**
 * When an instant is, in the time zone of this device, such as `Tomorrow at 08:00`. Its tooltip
 * gives the full date in the time zone of the Routine.
 */
export function RoutineTime({
  instant,
  timeZone,
  className,
}: {
  instant: string;
  timeZone: string;
  className?: string;
}): ReactElement {
  const label = useMinuteClockLabel((now) => routineMoment(instant, now));
  return (
    <time
      dateTime={instant}
      title={routineInstantWithZone(instant, timeZone)}
      className={className}
    >
      {label}
    </time>
  );
}
