import type { LucideIcon } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** An icon button that shows or hides a panel, with its name and shortcut in a tooltip. */
export function PanelToggleButton({
  label,
  icon: Icon,
  isOpen,
  disabled,
  shortcut,
  onToggle,
  onIntent,
}: {
  label: string;
  icon: LucideIcon;
  isOpen: boolean;
  disabled: boolean;
  shortcut: string | null;
  onToggle: () => void;
  /** Runs when the pointer or the focus reaches the button, before a press. */
  onIntent?: () => void;
}): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7 text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:text-foreground"
            aria-label={label}
            aria-pressed={isOpen}
            disabled={disabled}
            onClick={onToggle}
            onPointerEnter={onIntent}
            onFocus={onIntent}
          >
            <Icon className="size-4" aria-hidden="true" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {shortcut ? (
          <>
            {" "}
            <span className="ml-1 font-mono text-xs opacity-75">{shortcut}</span>
          </>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}
