import {
  Bell,
  Brain,
  Columns3,
  Cpu,
  FolderGit2,
  Keyboard,
  type LucideIcon,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareText,
  Palette,
  Radio,
  Server,
  SlidersHorizontal,
  Workflow,
} from "lucide-react";

/**
 * The sections of SETTINGS_SECTIONS in settings-modal-constants.ts, in their order, with their
 * icons. The desktop app has remote access, so the menu shows Remote control.
 */
export const SETTINGS_SECTIONS = [
  { label: "General", Icon: SlidersHorizontal },
  { label: "Keyboard shortcuts", Icon: Keyboard },
  { label: "Appearance", Icon: Palette },
  { label: "Remote control", Icon: Radio },
  { label: "Runners", Icon: Server },
  { label: "Git", Icon: FolderGit2 },
  { label: "Models", Icon: Brain },
  { label: "Agent runtimes", Icon: Cpu },
  { label: "Repositories", Icon: FolderGit2 },
  { label: "System prompts", Icon: MessageSquareText },
  { label: "Reusable prompts", Icon: MessageSquarePlus },
  { label: "Custom agent roles", Icon: MessageSquareText },
  { label: "Sessions", Icon: MessageSquare },
  { label: "Notifications", Icon: Bell },
  { label: "Kanban", Icon: Columns3 },
  { label: "Autopilot", Icon: Workflow },
] as const satisfies readonly { label: string; Icon: LucideIcon }[];
