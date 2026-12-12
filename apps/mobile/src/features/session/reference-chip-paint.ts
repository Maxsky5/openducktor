import type { AgentFileSearchResultKind } from "@openducktor/core";
import { withAlpha } from "@/theme/color-alpha";
import type { AppTheme } from "@/theme/tokens";
import type { IconName } from "@/ui/icon";

/**
 * The kinds of reference chip: the desktop file, skill, subagent, Slash Command, goal, terminal
 * excerpt, pull request, and session chips. A session chip names its kind: a task session or a
 * chat.
 */
export type ReferenceChipKind =
  | "file"
  | "skill"
  | "subagent"
  | "slash_command"
  | "goal"
  | "terminal_excerpt"
  | "pull_request"
  | "session_task"
  | "session_chat";

/** The desktop file reference icon of each file kind. */
const FILE_ICONS = {
  directory: "folder-tree",
  css: "paintbrush",
  code: "file-code-2",
  image: "file-image",
  video: "file-play",
  default: "file-text",
} as const satisfies Record<AgentFileSearchResultKind, IconName>;

/** The desktop icon of a chip. A Slash Command chip has none. */
export const referenceChipIcon = (
  kind: ReferenceChipKind,
  fileKind: AgentFileSearchResultKind,
): IconName | null => {
  switch (kind) {
    case "file":
      return FILE_ICONS[fileKind];
    case "skill":
      return "blocks";
    case "subagent":
      return "bot";
    case "slash_command":
      return null;
    case "goal":
      return "target";
    case "terminal_excerpt":
      return "terminal";
    case "pull_request":
      return "git-pull-request";
    // The desktop session chip shows the icon of the Session List. A task session draws its role
    // icon with `SessionRoleGlyph`, because role icons are drawings, not font glyphs.
    case "session_task":
      return null;
    case "session_chat":
      return "messages-square";
  }
};

/**
 * The desktop chip colors. File: `bg-sky-200`, and in a dark theme `bg-sky-500/(--chip-fill)
 * border-sky-800/(--chip-edge) text-sky-200`. Skill: the purple family. Subagent: the teal family.
 * Pull request: the emerald family. Slash Command: `bg-yellow-300`, and in a dark theme `bg-yellow-500/(--chip-fill) text-yellow-200`
 * without an edge. The mobile palette has no purple, teal, or yellow family, so the chips use violet,
 * cyan, and amber.
 */
export const referenceChipColors = (
  theme: Pick<AppTheme, "palette" | "desktop" | "chip">,
  kind: ReferenceChipKind,
) => {
  const { palette, desktop, chip } = theme;
  const dark = chip !== null;
  const fill = (color: string) => withAlpha(color, chip?.fill ?? 1);
  const edge = (color: string) => withAlpha(color, chip?.edge ?? 0);
  switch (kind) {
    case "file":
      return {
        backgroundColor: dark ? fill(palette.sky500) : palette.sky200,
        borderColor: dark ? edge(palette.sky800) : "transparent",
        color: dark ? palette.sky200 : desktop.secondaryForeground,
      };
    case "skill":
      return {
        backgroundColor: dark ? fill(palette.violet500) : palette.violet100,
        borderColor: dark ? edge(palette.violet800) : palette.violet200,
        color: dark ? palette.violet200 : palette.violet800,
      };
    case "subagent":
      return {
        backgroundColor: dark ? fill(palette.cyan500) : palette.cyan100,
        borderColor: dark ? edge(palette.cyan800) : palette.cyan200,
        color: dark ? palette.cyan200 : palette.cyan800,
      };
    case "slash_command":
      return {
        backgroundColor: dark ? fill(palette.amber500) : palette.amber300,
        borderColor: "transparent",
        color: dark ? palette.amber200 : desktop.secondaryForeground,
      };
    case "pull_request":
      return {
        backgroundColor: dark ? fill(palette.emerald500) : palette.emerald100,
        borderColor: dark ? edge(palette.emerald800) : palette.emerald200,
        color: dark ? palette.emerald200 : palette.emerald800,
      };
    case "goal":
      return {
        backgroundColor: desktop.infoSurface,
        borderColor: desktop.infoBorder,
        color: desktop.infoSurfaceForeground,
      };
    case "terminal_excerpt":
      return {
        backgroundColor: dark ? fill(palette.emerald500) : palette.emerald100,
        borderColor: dark ? edge(palette.emerald800) : palette.emerald200,
        color: dark ? palette.emerald200 : palette.emerald800,
      };
    // The desktop session chip: `bg-indigo-100 border-indigo-200 text-indigo-800`, and in a dark
    // theme `bg-indigo-500/(--chip-fill) border-indigo-800/(--chip-edge) text-indigo-200`.
    case "session_task":
    case "session_chat":
      return {
        backgroundColor: dark ? fill(palette.indigo500) : palette.indigo100,
        borderColor: dark ? edge(palette.indigo800) : palette.indigo200,
        color: dark ? palette.indigo200 : palette.indigo800,
      };
  }
};

/**
 * The desktop chip of a session that is not available: `bg-muted border-border
 * text-muted-foreground`.
 */
export const unavailableChipColors = (theme: Pick<AppTheme, "desktop">) => ({
  backgroundColor: theme.desktop.muted,
  borderColor: theme.desktop.border,
  color: theme.desktop.mutedForeground,
});
