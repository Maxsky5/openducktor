import type { ReactElement } from "react";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";

export type SettingsSegmentedOption<Value extends string> = {
  value: Value;
  label: string;
};

type SettingsSegmentedOptionRowProps<Value extends string> = {
  title: string;
  description: string;
  value: Value;
  options: readonly SettingsSegmentedOption<Value>[];
  disabled: boolean;
  onValueChange: (value: Value) => void;
};

export function SettingsSegmentedOptionRow<Value extends string>({
  title,
  description,
  value,
  options,
  disabled,
  onValueChange,
}: SettingsSegmentedOptionRowProps<Value>): ReactElement {
  return (
    <div className="grid gap-3 rounded-md border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_minmax(14rem,auto)] sm:items-center">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <ToggleTabs
        aria-label={title}
        value={value}
        disabled={disabled}
        onValueChange={onValueChange}
        // A narrow pane wraps the choices into more lines, so no choice leaves the card.
        className="h-auto max-w-full flex-wrap sm:h-9 sm:flex-nowrap sm:justify-self-end"
      >
        {options.map((option) => (
          <ToggleTabsItem
            key={option.value}
            value={option.value}
            className="h-7 max-sm:px-1.5 max-sm:text-xs"
          >
            {option.label}
          </ToggleTabsItem>
        ))}
      </ToggleTabs>
    </div>
  );
}
