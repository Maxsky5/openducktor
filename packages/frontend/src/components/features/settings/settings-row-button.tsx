import { Star } from "lucide-react";
import type { MouseEvent, ReactElement, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

function RowTooltip({ label, children }: { label: string; children: ReactElement }): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

/** An icon button of an action row, with its short label in a tooltip. */
export function RowButton({
  label,
  tooltip,
  destructive = false,
  disabled,
  onClick,
  children,
}: {
  /** The label for screen readers, with the name of the action. */
  label: string;
  tooltip: string;
  destructive?: boolean;
  disabled: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}): ReactElement {
  return (
    <RowTooltip label={tooltip}>
      <Button
        type="button"
        variant={destructive ? "destructiveGhost" : "ghost"}
        size="icon"
        className="size-8"
        disabled={disabled}
        aria-label={label}
        onClick={onClick}
      >
        {children}
      </Button>
    </RowTooltip>
  );
}

/** Marks the default action of the workspace, or makes an action the default. */
export function DefaultActionButton({
  name,
  isDefault,
  disabled,
  onSelect,
}: {
  name: string;
  isDefault: boolean;
  disabled: boolean;
  onSelect: () => void;
}): ReactElement {
  if (!isDefault)
    return (
      <RowButton
        label={`Set ${name} as default`}
        tooltip="Set as default"
        disabled={disabled}
        onClick={onSelect}
      >
        <Star />
      </RowButton>
    );
  return (
    <RowTooltip label="Default action">
      <span
        role="img"
        aria-label={`${name} is the default action`}
        className="flex size-8 shrink-0 items-center justify-center text-warning-accent"
      >
        <Star aria-hidden="true" className="size-4 fill-current" />
      </span>
    </RowTooltip>
  );
}
