import type { SelectOption } from "@openducktor/frontend-core/lib/select-option";
import type {
  ModelPickerRuntime,
  ModelPickerSelectionPolicy,
  ModelPickerValue,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { type ReactElement, useId, useMemo } from "react";
import { Combobox } from "@/components/ui/combobox";
import { effortLabel } from "@/lib/effort-label";
import { OptionList } from "./model-picker-option-list";
import { ModelPickerSpeedSection } from "./model-picker-speed-section";
import {
  MAX_EFFORT_SLIDER_STOPS,
  type ModelPickerEffortOptions,
  type ModelPickerOptionsPane as ModelPickerOptionsPanePropsModel,
  type ModelPickerProfileOptions,
} from "./model-picker-types";
import type { StepTrackFill } from "./step-track-animator";
import { StepTrackSlider } from "./step-track-slider";
import "./step-track-slider.css";

const EFFORT_FILLS: readonly StepTrackFill[] = [
  { from: "#006aff", to: "#0059d4", tick: "#66a6ff" },
];

const shouldUseEffortSlider = (
  options: readonly SelectOption[],
  value: string | undefined,
): boolean =>
  Boolean(value) &&
  options.length >= 2 &&
  options.length <= MAX_EFFORT_SLIDER_STOPS &&
  !options.some((option) => option.disabled === true) &&
  options.some((option) => option.value === value);

function EffortSection({
  effort,
  lockedReason,
}: {
  effort: ModelPickerEffortOptions;
  lockedReason: string | null;
}): ReactElement {
  const descriptionId = useId();
  const note = lockedReason ?? (effort.value ? null : "No effort is set. Select one.");
  const stops = useMemo<readonly SelectOption[]>(
    () => effort.options.map((option) => ({ ...option, label: effortLabel(option.label) })),
    [effort.options],
  );
  return (
    <section aria-label="Effort" className="flex min-w-0 flex-[2_1_26rem] flex-col">
      <div className="flex items-start gap-2.5">
        <span className="flex h-7 shrink-0 items-center text-xs font-medium text-muted-foreground @max-[26rem]:sr-only">
          Effort
        </span>
        <div className="min-w-0 flex-1">
          {effort.value && shouldUseEffortSlider(effort.options, effort.value) ? (
            <StepTrackSlider
              stops={stops}
              value={effort.value}
              fills={EFFORT_FILLS}
              ariaLabel="Effort"
              ariaDescribedBy={lockedReason ? descriptionId : undefined}
              disabled={lockedReason !== null}
              onChange={effort.onSelect}
            />
          ) : (
            <OptionList
              ariaLabel="Effort levels"
              items={stops.map((stop) => ({
                ...stop,
                disabled: stop.disabled || lockedReason !== null,
              }))}
              selectedValue={effort.value}
              onSelect={(next) => void effort.onSelect(next)}
              layout="wrap"
            />
          )}
        </div>
      </div>
      {note ? (
        <p id={descriptionId} className="pt-1 text-[11px] leading-snug text-muted-foreground">
          {note}
        </p>
      ) : null}
    </section>
  );
}

function ProfileSection({
  profile,
  lockedReason,
}: {
  profile: ModelPickerProfileOptions;
  lockedReason: string | null;
}): ReactElement {
  const labelId = useId();
  const descriptionId = useId();
  const options = profile.options;
  const comboboxOptions = useMemo(
    () =>
      options.map((option) => ({
        ...option,
        disabled: option.disabled === true || lockedReason !== null,
      })),
    [lockedReason, options],
  );

  return (
    <section aria-label="Agent" className="flex min-w-0 flex-[1_1_11rem] flex-col">
      <div className="flex items-center gap-2.5">
        <span
          id={labelId}
          className="flex h-7 shrink-0 items-center text-xs font-medium text-muted-foreground"
        >
          Agent
        </span>
        {!options.length ? (
          <p className="flex h-7 items-center text-xs text-muted-foreground" role="status">
            No visible agents are available.
          </p>
        ) : (
          <div className="min-w-0 flex-1">
            <Combobox
              value={profile.value ?? ""}
              onValueChange={(next) => {
                if (next !== profile.value) {
                  profile.onSelect(next);
                }
              }}
              options={comboboxOptions}
              placeholder="Select agent"
              searchPlaceholder="Search agents..."
              emptyText="No agent found."
              searchable={options.length > 4}
              disabled={lockedReason !== null}
              popoverSide="top"
              triggerAriaLabelledBy={labelId}
              triggerAriaDescribedBy={lockedReason ? descriptionId : undefined}
              triggerClassName="h-7 rounded-lg border-border/80 bg-card px-2.5 text-xs font-medium shadow-2xs hover:bg-accent/50"
              className="z-[95] min-w-[13rem] max-w-[18rem]"
            />
          </div>
        )}
      </div>
      {lockedReason && options.length > 0 ? (
        <p id={descriptionId} className="pt-1 text-[11px] leading-snug text-muted-foreground">
          {lockedReason}
        </p>
      ) : null}
    </section>
  );
}

export function ModelPickerOptionsPane({
  selectedRuntime,
  value,
  selectionPolicy,
  options,
}: {
  selectedRuntime: ModelPickerRuntime | undefined;
  value: ModelPickerValue | null;
  selectionPolicy: ModelPickerSelectionPolicy;
  options: ModelPickerOptionsPanePropsModel;
}): ReactElement | null {
  if (!value) return null;
  const isSpeedOnly = selectionPolicy.kind === "speed_only";
  const lockedReason = isSpeedOnly ? selectionPolicy.reason : null;
  const capabilities = selectedRuntime?.descriptor.capabilities;
  const effort = options.effort;
  const showEffort =
    (capabilities?.optionalSurfaces.supportsVariants ?? true) && effort.options.length > 0;
  return (
    <div
      aria-label="Model options"
      className="flex shrink-0 flex-wrap items-start gap-x-5 gap-y-3 border-t border-border bg-muted/25 px-3.5 py-3 empty:hidden"
    >
      {showEffort ? <EffortSection effort={effort} lockedReason={lockedReason} /> : null}
      {capabilities && capabilities.speed.support !== "none" && options.speed ? (
        <ModelPickerSpeedSection
          speedOptions={options.speed}
          runtime={selectedRuntime}
          isSpeedOnly={isSpeedOnly}
        />
      ) : null}
      {capabilities?.optionalSurfaces.supportsProfiles &&
      options.profile &&
      selectedRuntime?.resource.status !== "loading" ? (
        <ProfileSection profile={options.profile} lockedReason={lockedReason} />
      ) : null}
    </div>
  );
}
