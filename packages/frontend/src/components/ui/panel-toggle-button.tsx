import {
  type LucideIcon,
  PanelBottomClose,
  PanelBottomOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type PanelToggleView = { label: string; icon: LucideIcon };

const PANEL_ICONS = {
  left: { show: PanelLeftOpen, hide: PanelLeftClose },
  bottom: { show: PanelBottomOpen, hide: PanelBottomClose },
  right: { show: PanelRightOpen, hide: PanelRightClose },
} as const;

/** A toggle hides an open panel and shows a closed one. */
export const panelToggleView = (
  panel: keyof typeof PANEL_ICONS,
  isOpen: boolean,
): PanelToggleView => ({
  label: `${isOpen ? "Hide" : "Show"} ${panel} panel`,
  icon: isOpen ? PANEL_ICONS[panel].hide : PANEL_ICONS[panel].show,
});

/** An icon button that shows or hides a panel, with its name and shortcut in a tooltip. */
export function PanelToggleButton({
  label,
  icon: Icon,
  isOpen,
  disabled,
  shortcut,
  onToggle,
}: {
  label: string;
  icon: LucideIcon;
  isOpen: boolean;
  disabled: boolean;
  shortcut: string | null;
  onToggle: () => void;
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
