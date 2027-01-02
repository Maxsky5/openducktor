import type { Routine, RoutineSchedule, RoutineSchedulePreview } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { errorMessage } from "../lib/errors";
import { routineSchedulePreviewQueryOptions } from "../queries/routines";
import { type RoutineScheduleDraft, routineScheduleOf } from "./routine-form-model";

type ScheduleAnswer = {
  kind: RoutineSchedule["kind"];
  /** Null when the draft is not complete. */
  preview: RoutineSchedulePreview | null;
};

const savedAnswer = ({ nextRunAt, scheduleText, settings }: Routine): ScheduleAnswer | null =>
  nextRunAt
    ? {
        kind: settings.schedule.kind,
        preview: { status: "valid", text: scheduleText, nextRunAt },
      }
    : null;

/**
 * What the host tells about the schedule of the form. The answer to the draft before stays until the
 * host answers, so the line under the fields changes only once. Null before the first answer.
 */
export function useSchedulePreview(draft: RoutineScheduleDraft, routine: Routine | null) {
  const schedule = useMemo(() => routineScheduleOf(draft), [draft]);
  const { data, error } = useQuery(routineSchedulePreviewQueryOptions(schedule));
  const { kind } = draft;
  const answer = useMemo<ScheduleAnswer | null>(() => {
    if (!schedule) return { kind, preview: null };
    return data ? { kind, preview: data } : null;
  }, [data, kind, schedule]);
  const [last, setLast] = useState(() => routine && savedAnswer(routine));
  if (answer && answer !== last) setLast(answer);
  return { answer: answer ?? last, error: schedule && error ? errorMessage(error) : null };
}
