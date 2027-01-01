import { type ReactElement, type ReactNode, useId } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

/** The option that keeps the default target branch of a workspace current, with its rows below. */
export function BranchAutoUpdateCard({
  description,
  checked,
  disabled,
  children,
  onCheckedChange,
}: {
  description: string;
  checked: boolean;
  disabled: boolean;
  /** The rows of the option. Each row draws the line above it. */
  children?: ReactNode;
  onCheckedChange: (checked: boolean) => void;
}): ReactElement {
  const id = useId();
  const switchId = `${id}-switch`;
  const descriptionId = `${id}-description`;
  return (
    <div className="min-w-0 rounded-md border border-border bg-card">
      <div className="flex items-center justify-between gap-4 p-4">
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={switchId} className="leading-5">
            Update the default target branch automatically
          </Label>
          <p id={descriptionId} className="text-xs text-muted-foreground">
            {description}
          </p>
        </div>
        <Switch
          id={switchId}
          checked={checked}
          disabled={disabled}
          aria-describedby={descriptionId}
          onCheckedChange={onCheckedChange}
        />
      </div>
      {children}
    </div>
  );
}
