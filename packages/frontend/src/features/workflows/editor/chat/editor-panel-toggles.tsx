import { type ReactElement, useMemo } from "react";
import { PanelToggleButton } from "@/components/ui/panel-toggle-button";
import { panelToggleView } from "@/components/ui/panel-toggle-view";
import { useCommandPalettePageCommands } from "@/features/command-palette/command-palette-context";
import { useShortcutLabel } from "@/features/shortcuts/use-shortcut-label";
import { useEditorChat } from "./editor-chat-store";

type EditorPanel = "left" | "right";

const SHORTCUT_IDS = { left: "left-panel", right: "right-panel" } as const;

/**
 * Registers the toggles of the element list and of the right panel as page commands, so their
 * shortcuts and the command palette show and hide the panels of the editor.
 */
export function useEditorPanelCommands(): void {
  const outlineOpen = useEditorChat((state) => state.outlineOpen);
  const panelOpen = useEditorChat((state) => state.open);
  const toggleOutline = useEditorChat((state) => state.toggleOutline);
  const togglePanel = useEditorChat((state) => state.togglePanel);
  const commands = useMemo(
    () => [
      {
        id: SHORTCUT_IDS.left,
        ...panelToggleView("left", outlineOpen),
        keywords: ["elements", "states", "outline", "toggle panel"],
        run: toggleOutline,
      },
      {
        id: SHORTCUT_IDS.right,
        ...panelToggleView("right", panelOpen),
        keywords: ["chat", "details", "workflow designer", "toggle panel"],
        run: togglePanel,
      },
    ],
    [outlineOpen, panelOpen, toggleOutline, togglePanel],
  );
  useCommandPalettePageCommands(commands);
}

/** The toggle of one side panel of the editor, at the edge of the header above that panel. */
export function EditorPanelToggle({ panel }: { panel: EditorPanel }): ReactElement {
  const isOpen = useEditorChat((state) => (panel === "left" ? state.outlineOpen : state.open));
  const toggle = useEditorChat((state) =>
    panel === "left" ? state.toggleOutline : state.togglePanel,
  );
  const shortcut = useShortcutLabel(SHORTCUT_IDS[panel]);
  const view = panelToggleView(panel, isOpen);
  return (
    <PanelToggleButton
      label={view.label}
      icon={view.icon}
      isOpen={isOpen}
      disabled={false}
      shortcut={shortcut}
      onToggle={toggle}
    />
  );
}
