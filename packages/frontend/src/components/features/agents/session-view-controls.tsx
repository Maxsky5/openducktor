import { type ReactElement, useMemo } from "react";
import { PanelToggleButton } from "@/components/ui/panel-toggle-button";
import { panelToggleView } from "@/components/ui/panel-toggle-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useCommandPalettePageCommand } from "@/features/command-palette/command-palette-context";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { terminalViewportLoader } from "@/features/terminals";
import type { SessionPanelsModel } from "@/features/session-panels";
import { useShortcutLabel } from "@/features/shortcuts/use-shortcut-label";

type SessionViewControlsProps = {
  bottom: SessionPanelsModel["bottomToggle"];
  right: SessionPanelsModel["rightToggle"];
};

/** The session top bar toggles for the bottom panel and the right panel, also in the palette. */
export function SessionViewControls({ bottom, right }: SessionViewControlsProps): ReactElement {
  const bottomView = panelToggleView("bottom", bottom.isOpen);
  const rightView = right ? panelToggleView("right", right.isOpen) : null;
  // Each new command object registers again, so the commands depend on the props only.
  const bottomCommand = useMemo(
    () =>
      bottom.isAvailable
        ? {
            id: "bottom-panel" as const,
            ...panelToggleView("bottom", bottom.isOpen),
            keywords: ["terminal", "shell", "console", "toggle panel"],
            run: bottom.onToggle,
          }
        : null,
    [bottom.isAvailable, bottom.isOpen, bottom.onToggle],
  );
  // The panels model rebuilds `right` often, so the command depends on its fields only.
  const rightIsOpen = right?.isOpen ?? false;
  const rightOnToggle = right?.onToggle ?? null;
  const rightCommand = useMemo(
    () =>
      rightOnToggle
        ? {
            id: "right-panel" as const,
            ...panelToggleView("right", rightIsOpen),
            keywords: ["artifacts", "files", "git", "toggle panel"],
            run: rightOnToggle,
          }
        : null,
    [rightIsOpen, rightOnToggle],
  );
  // Kept views also show these controls, but only the active view owns the palette commands.
  const isActive = useSessionViewActive();
  const bottomShortcut = useShortcutLabel("bottom-panel");
  const rightShortcut = useShortcutLabel("right-panel");
  useCommandPalettePageCommand(isActive ? bottomCommand : null);
  useCommandPalettePageCommand(isActive ? rightCommand : null);
  return (
    <TooltipProvider>
      <div role="group" aria-label="Session views" className="flex shrink-0 items-center gap-2">
        <PanelToggleButton
          label={bottomView.label}
          icon={bottomView.icon}
          isOpen={bottom.isOpen}
          disabled={!bottom.isAvailable}
          shortcut={isActive && bottom.isAvailable ? bottomShortcut : null}
          onToggle={bottom.onToggle}
          // An empty bottom panel opens with a new terminal.
          onIntent={terminalViewportLoader.preload}
        />
        {right && rightView ? (
          <PanelToggleButton
            label={rightView.label}
            icon={rightView.icon}
            isOpen={right.isOpen}
            disabled={false}
            shortcut={isActive ? rightShortcut : null}
            onToggle={right.onToggle}
          />
        ) : null}
      </div>
    </TooltipProvider>
  );
}
