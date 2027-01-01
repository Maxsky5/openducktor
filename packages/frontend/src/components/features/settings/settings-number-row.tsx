import { type ReactElement, useId } from "react";
import { NumberInput } from "@/components/ui/number-input";

type SettingsNumberRowProps = {
  title: string;
  description: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onValueChange: (value: number) => void;
};

/** One setting with a whole number: its title and description, with the field beside them. */
export function SettingsNumberRow({
  title,
  description,
  ...field
}: SettingsNumberRowProps): ReactElement {
  const descriptionId = useId();
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-card p-4">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p id={descriptionId} className="text-xs text-muted-foreground">
          {description}
        </p>
      </div>
      <NumberInput label={title} aria-describedby={descriptionId} {...field} />
    </div>
  );
}
