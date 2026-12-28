import {
  runnerCaption,
  runnerStatusLabel,
} from "@openducktor/frontend-core/connection/runner-selection";
import type { RunnerSummary } from "@openducktor/contracts";
import { useId } from "react";
import { Monitor, Server } from "lucide-react";
import { type RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { cn } from "@/lib/utils";

export function RunnerStatus({ runner, className }: { runner: RunnerSummary; className?: string }) {
  const Icon = runner.kind === "embedded" ? Monitor : Server;
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground",
        className,
      )}
      title={runner.displayName}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{runner.displayName}</span>
      <span className={cn("shrink-0", runner.status !== "online" && "text-warning-muted")}>
        {runnerStatusLabel(runner)}
      </span>
    </span>
  );
}

export function RunnerPicker({
  choice,
  label = "Runner",
  disabled = false,
  showReason = true,
  onSelect,
  className,
}: {
  choice: RunnerChoice;
  label?: string;
  disabled?: boolean;
  showReason?: boolean;
  onSelect?: (runnerId: string) => void;
  className?: string;
}) {
  const id = useId();
  const { options, runner, runnerId, locked, reason, select } = choice;
  const hint = showReason && reason;
  const items = options.map((target) => {
    const Icon = target.kind === "embedded" ? Monitor : Server;
    const option: ComboboxOption = {
      value: target.runnerId,
      label: runnerCaption(target),
      icon: <Icon aria-hidden className="size-4" />,
    };
    if (target.platform) option.description = target.platform;
    return option;
  });
  return (
    <div className={cn("grid min-w-0 gap-1.5", className)}>
      <span id={id} className="text-sm font-medium text-foreground">
        {label}
      </span>
      {locked && runner ? (
        <RunnerStatus runner={runner} className="text-sm" />
      ) : (
        <Combobox
          triggerAriaLabelledBy={id}
          triggerAriaDescribedBy={hint ? `${id}-hint` : undefined}
          options={items}
          value={runnerId ?? ""}
          onValueChange={onSelect ?? select}
          placeholder={choice.isPending ? "Loading runners…" : "Select a runner"}
          disabled={disabled || locked || options.length === 0}
          searchPlaceholder="Find a runner"
          searchable={options.length > 5}
        />
      )}
      {hint ? (
        <span id={`${id}-hint`} role="status" className="text-xs text-muted-foreground">
          {hint}
        </span>
      ) : null}
    </div>
  );
}
