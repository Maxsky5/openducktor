import { type RoutineSchedule, ROUTINE_WEEKDAY_VALUES } from "@openducktor/contracts";
import {
  routineMoment,
  formatTimeZone,
  ROUTINE_WEEKDAY_LABELS,
} from "@openducktor/frontend-core/routines/routine-labels";
import { routineScheduleError } from "@openducktor/frontend-core/routines/routine-form-model";
import type {
  RoutineFormErrors,
  RoutineScheduleDraft,
} from "@openducktor/frontend-core/routines/routine-form-model";
import type { RoutineFormModel } from "@openducktor/frontend-core/routines/use-routine-form";
import { useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import { type ReactElement, useMemo } from "react";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { cn } from "@/lib/utils";
import { RoutineFieldError } from "./routine-field";
import { routineFieldProps } from "./routine-field-props";

const KINDS = [
  { kind: "once", label: "Once" },
  { kind: "hourly", label: "Every hour" },
  { kind: "daily", label: "Every day" },
  { kind: "weekly", label: "Days of the week" },
  { kind: "cron", label: "Custom" },
] as const satisfies readonly { kind: RoutineSchedule["kind"]; label: string }[];

type ScheduleFieldProps = {
  id: string;
  draft: RoutineScheduleDraft;
  errors: RoutineFormErrors;
  onChange: (patch: Partial<RoutineScheduleDraft>) => void;
};

const FIELD = "flex min-w-0 flex-col gap-1.5";

function DateInput({ id, draft, errors, onChange }: ScheduleFieldProps): ReactElement {
  return (
    <div className={FIELD}>
      <Label htmlFor={`${id}-date`}>Date</Label>
      <Input
        type="date"
        value={draft.date}
        onChange={(event) => onChange({ date: event.target.value })}
        {...routineFieldProps(`${id}-date`, errors["schedule.localDateTime"])}
      />
    </div>
  );
}

function TimeInput({ id, draft, errors, onChange }: ScheduleFieldProps): ReactElement {
  // Without a date, only the date shows the error that both inputs share.
  const isDateMissing = draft.time !== "" && draft.date === "";
  const onceError = isDateMissing ? undefined : errors["schedule.localDateTime"];
  const error = draft.kind === "once" ? onceError : errors["schedule.time"];
  return (
    <div className={FIELD}>
      <Label htmlFor={`${id}-time`}>Time</Label>
      <Input
        type="time"
        value={draft.time}
        onChange={(event) => onChange({ time: event.target.value })}
        {...routineFieldProps(`${id}-time`, error)}
      />
    </div>
  );
}

function DaysInput({ id, draft, errors, onChange }: ScheduleFieldProps): ReactElement {
  const error = errors["schedule.days"];
  return (
    <div className={FIELD}>
      <span id={`${id}-days-label`} className="text-sm font-medium">
        Days
      </span>
      <div
        role="group"
        aria-labelledby={`${id}-days-label`}
        aria-describedby={error ? `${id}-days-error` : undefined}
        className="grid grid-cols-7 gap-1"
      >
        {ROUTINE_WEEKDAY_VALUES.map((day) => {
          const selected = draft.days.includes(day);
          return (
            <button
              key={day}
              id={day === ROUTINE_WEEKDAY_VALUES[0] ? `${id}-days` : undefined}
              type="button"
              aria-pressed={selected}
              aria-label={ROUTINE_WEEKDAY_LABELS[day].long}
              className={cn(
                "h-9 min-w-0 rounded-md border bg-card text-[13px] shadow-sm transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                selected
                  ? "border-primary-emphasis font-medium text-foreground"
                  : "border-field-border text-muted-foreground hover:text-foreground",
              )}
              onClick={() =>
                onChange({
                  days: ROUTINE_WEEKDAY_VALUES.filter((value) =>
                    value === day ? !selected : draft.days.includes(value),
                  ),
                })
              }
            >
              {ROUTINE_WEEKDAY_LABELS[day].short}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The inputs of the selected schedule choice, in the first cell of the field grid. */
function KindInput(props: ScheduleFieldProps): ReactElement {
  const { id, draft, errors, onChange } = props;
  switch (draft.kind) {
    case "once":
      return (
        <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
          <DateInput {...props} />
          <TimeInput {...props} />
        </div>
      );
    case "hourly":
      return (
        <div className={FIELD}>
          <Label htmlFor={`${id}-minute`}>Minute of the hour</Label>
          <Input
            type="number"
            inputMode="numeric"
            min={0}
            max={59}
            value={draft.minute}
            onChange={(event) => onChange({ minute: event.target.value })}
            {...routineFieldProps(`${id}-minute`, errors["schedule.minute"])}
          />
        </div>
      );
    case "daily":
      return <TimeInput {...props} />;
    case "weekly":
      return (
        <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-[minmax(0,1fr)_6.5rem]">
          <DaysInput {...props} />
          <TimeInput {...props} />
        </div>
      );
    case "cron":
      return (
        <div className={FIELD}>
          <Label htmlFor={`${id}-expression`}>Cron expression</Label>
          <Input
            value={draft.expression}
            placeholder="0 9 1 * *"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onChange({ expression: event.target.value })}
            {...routineFieldProps(`${id}-expression`, errors["schedule.expression"], "font-mono")}
          />
        </div>
      );
  }
}

const PLACEHOLDERS = {
  once: "Select a date and a time.",
  hourly: "Enter a minute from 0 through 59.",
  daily: "Select a time.",
  weekly: "Select the days and a time.",
  cron: "Enter 5 fields: minute, hour, day of the month, month, and day of the week.",
} as const satisfies Record<RoutineSchedule["kind"], string>;

/**
 * When the Routine runs. The line under the fields always holds one of these: the schedule in words
 * with its next due time, the problem, or what to enter.
 */
export function RoutineScheduleField({
  schedule,
  ...props
}: ScheduleFieldProps & { schedule: RoutineFormModel["schedule"] }): ReactElement {
  const { id, draft, errors, onChange } = props;
  const zones = useMemo(
    () =>
      [...new Set([draft.timeZone, "UTC", ...Intl.supportedValuesOf("timeZone")])].map((zone) => ({
        value: zone,
        label: formatTimeZone(zone),
      })),
    [draft.timeZone],
  );
  const now = useMinuteClock();
  const { answer } = schedule;
  const problem = routineScheduleError(errors) ?? schedule.error;
  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="mb-1.5 text-sm font-medium">Schedule</legend>
      <ToggleTabs
        aria-label="Schedule"
        value={draft.kind}
        onValueChange={(kind) => onChange({ kind })}
        className="h-auto w-full flex-wrap"
      >
        {KINDS.map(({ kind, label }) => (
          <ToggleTabsItem key={kind} value={kind} className="h-7 flex-1">
            {label}
          </ToggleTabsItem>
        ))}
      </ToggleTabs>
      {/* The inputs of every choice fill one row, so a change of the choice moves nothing. */}
      <div className="grid grid-cols-1 items-start gap-x-3 gap-y-4 sm:grid-cols-[minmax(0,1fr)_12.5rem]">
        <KindInput {...props} />
        <div className={FIELD}>
          <span id={`${id}-zone-label`} className="text-sm font-medium">
            Time zone
          </span>
          <Combobox
            triggerAriaLabelledBy={`${id}-zone-label`}
            value={draft.timeZone}
            options={zones}
            searchPlaceholder="Search time zones…"
            emptyText="No time zone found."
            triggerClassName="h-9 w-full"
            onValueChange={(timeZone) => onChange({ timeZone })}
          />
        </div>
      </div>
      {problem ? (
        <RoutineFieldError id={`${id}-schedule`} message={problem} />
      ) : (
        <p role="status" className="min-h-5 text-sm text-muted-foreground">
          {answer?.preview?.status === "valid" ? (
            <>
              {/* The field above already shows the expression. */}
              {answer.kind === "cron" ? null : (
                <span className="text-foreground">{answer.preview.text}. </span>
              )}
              Next run:{" "}
              <time dateTime={answer.preview.nextRunAt}>
                {routineMoment(answer.preview.nextRunAt, now, draft.timeZone)}
              </time>
            </>
          ) : answer ? (
            PLACEHOLDERS[answer.kind]
          ) : null}
        </p>
      )}
    </fieldset>
  );
}
