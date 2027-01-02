import {
  Bell,
  Brain,
  Keyboard,
  Columns3,
  Cpu,
  FolderGit2,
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

export type RepositorySectionId = "configuration" | "scripts" | "git" | "agents" | "prompts";

export const SETTINGS_DESCRIPTION = "Manage your agents, workspaces and app preferences.";

export const SETTINGS_SPLIT_CLASS_NAME =
  "settings-split grid h-full min-h-0 min-w-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[240px_minmax(0,1fr)] lg:grid-rows-1";

/** The title of System prompts, in the Settings menu and on its screen. */
export const SYSTEM_PROMPTS_TITLE = "System prompts";
/** The title of Repository prompts, in the repository menu and on its screen. */
export const REPOSITORY_PROMPTS_TITLE = "Repository prompts";

/** The text under the title of the page of a workflow. */
export const WORKFLOW_PROMPTS_DESCRIPTION =
  "The prompts that this workflow uses in its steps. A change applies to every task of this workflow.";

export const SETTINGS_SECTIONS = [
  { id: "general", label: "General", icon: SlidersHorizontal },
  { id: "keyboard-shortcuts", label: "Keyboard shortcuts", icon: Keyboard },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "remote-access", label: "Remote control", icon: Radio },
  { id: "runners", label: "Runners", icon: Server },
  { id: "git", label: "Git", icon: FolderGit2 },
  { id: "models", label: "Models", icon: Brain },
  { id: "runtimes", label: "Agent runtimes", icon: Cpu },
  { id: "repositories", label: "Repositories", icon: FolderGit2 },
  { id: "prompts", label: SYSTEM_PROMPTS_TITLE, icon: MessageSquareText },
  { id: "reusable-prompts", label: "Reusable prompts", icon: MessageSquarePlus },
  { id: "custom-agent-roles", label: "Custom agent roles", icon: MessageSquareText },
  { id: "chat", label: "Sessions", icon: MessageSquare },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "kanban", label: "Kanban", icon: Columns3 },
  { id: "autopilot", label: "Autopilot", icon: Workflow },
] as const satisfies ReadonlyArray<{ id: string; label: string; icon: LucideIcon }>;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

export const REPOSITORY_SECTIONS: ReadonlyArray<{
  id: RepositorySectionId;
  label: string;
}> = [
  { id: "configuration", label: "Configuration" },
  { id: "scripts", label: "Scripts" },
  { id: "git", label: "Git" },
  { id: "agents", label: "Agents" },
  { id: "prompts", label: REPOSITORY_PROMPTS_TITLE },
];
