import type { RunnerSummary } from "@openducktor/contracts";
import {
  runnerPickerHint,
  runnerPlatform,
  runnerStatusLabel,
} from "@openducktor/frontend-core/connection/runner-selection";
import { canSelectRunner, type RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import { RunnerIcon } from "./runner-owner";
import { useId } from "react";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { SelectFieldTrigger } from "@/components/ui/select-field-trigger";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { cn } from "@/lib/utils";

export function RunnerAvailability({ runner }: { runner: RunnerSummary }) {
  return (
    <span
      className={cn(
        "shrink-0 text-xs font-medium",
        runner.status === "online" ? "text-success-muted" : "text-warning-muted",
      )}
    >
      {runnerStatusLabel(runner)}
    </span>
  );
}

export function RunnerStatus({
  runner,
  className,
  compact = false,
  expanded = false,
}: {
  runner: RunnerSummary;
  className?: string | undefined;
  compact?: boolean;
  expanded?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-2 text-xs text-muted-foreground",
        className,
      )}
      title={runner.displayName}
    >
      <RunnerIcon status={runner.status} />
      <span className={expanded ? "line-clamp-2 whitespace-normal wrap-anywhere" : "truncate"}>
        {runner.displayName}
      </span>
      {compact || runner.status === "online" ? (
        <span className="sr-only">{runnerStatusLabel(runner)}</span>
      ) : (
        <RunnerAvailability runner={runner} />
      )}
    </span>
  );
}

type RunnerPickerProps = {
  choice: RunnerChoice;
  label?: string;
  disabled?: boolean;
  showReason?: boolean;
  onSelect?: (runnerId: string) => void;
  className?: string;
  /** Use the compact trigger in a toolbar. */
  triggerClassName?: string;
};

export function RunnerTabs({
  choice,
  onSelect,
  disabled,
  className,
  compact = false,
}: Pick<RunnerPickerProps, "choice" | "onSelect" | "disabled" | "className"> & {
  compact?: boolean;
}) {
  return (
    <ToggleTabs
      aria-label="Runner"
      value={choice.runnerId ?? ""}
      onValueChange={onSelect ?? choice.select}
      disabled={disabled}
      className={cn(
        "grid h-auto w-full grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-1",
        className,
      )}
    >
      {choice.options.map((option) => (
        <ToggleTabsItem
          key={option.runnerId}
          value={option.runnerId}
          className="min-w-0 justify-start px-2.5 py-2 text-left"
        >
          <RunnerStatus
            runner={option}
            expanded
            compact={compact}
            className="text-[13px] text-inherit"
          />
        </ToggleTabsItem>
      ))}
    </ToggleTabs>
  );
}

function RunnerPickerValue({ choice }: { choice: RunnerChoice }) {
  if (choice.isPending) return <span role="status">Switching runner…</span>;
  return choice.runner ? (
    <RunnerStatus
      runner={choice.runner}
      compact
      // The value takes the size of its field, as in the other select fields.
      className="flex-1 text-[length:inherit] text-inherit"
    />
  ) : (
    "Select a runner"
  );
}

export function RunnerPicker({
  choice,
  label = "Runner",
  disabled = false,
  showReason = true,
  onSelect,
  className,
  triggerClassName,
}: RunnerPickerProps) {
  const id = useId();
  if (!choice.showRunner) return null;
  const { options, runner, runnerId, select } = choice;
  const reason = runnerPickerHint(choice.reason);
  const hint =
    showReason && reason ? (
      <span id={`${id}-hint`} role="status" className="text-xs text-muted-foreground">
        {reason}
      </span>
    ) : null;
  if (!canSelectRunner(choice)) {
    if (reason) return hint;
    return runner ? (
      <RunnerStatus
        runner={runner}
        compact={!!triggerClassName}
        className={cn(triggerClassName && "px-2", className)}
      />
    ) : null;
  }
  const items = options.map((target): ComboboxOption => ({
    value: target.runnerId,
    label: target.displayName,
    icon: <RunnerIcon status={target.status} />,
    ariaLabel: `${target.displayName} ${runnerStatusLabel(target)}`,
    searchKeywords: [runnerPlatform(target.platform) ?? "", runnerStatusLabel(target)],
  }));
  const description = runner ? `${runner.displayName}, ${runnerStatusLabel(runner)}` : undefined;
  return (
    <div className={cn("grid min-w-0 gap-1.5", className)}>
      <span
        id={id}
        className={cn("text-sm font-medium text-foreground", triggerClassName && "sr-only")}
      >
        {label}
      </span>
      <Combobox
        triggerAriaLabelledBy={id}
        options={items}
        value={runnerId ?? ""}
        onValueChange={onSelect ?? select}
        disabled={disabled}
        searchPlaceholder="Find a runner"
        searchable={options.length > 5}
        wrapOptionLabels
        className="min-w-[min(21rem,var(--radix-popover-content-available-width))] max-w-[var(--radix-popover-content-available-width)]"
        trigger={
          <SelectFieldTrigger
            aria-labelledby={id}
            aria-describedby={hint ? `${id}-hint` : undefined}
            aria-busy={choice.isPending}
            aria-description={description}
            title={description}
            className={triggerClassName}
            disabled={disabled}
          >
            <RunnerPickerValue choice={choice} />
          </SelectFieldTrigger>
        }
      />
      {hint}
    </div>
  );
}
