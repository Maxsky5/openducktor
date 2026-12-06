import {
  type LucideIcon,
  PanelBottomClose,
  PanelBottomOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";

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
