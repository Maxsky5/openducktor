import type { WorkflowIcon } from "@openducktor/contracts";
import type { SharedBoardState } from "@openducktor/contracts";
import type { PullRequest } from "@openducktor/contracts";
import { toPriorityLevel } from "@openducktor/frontend-core/tasks/board/kanban-task-badge-model";
import {
  statusTone,
  type TaskStatusTone,
} from "@openducktor/frontend-core/tasks/presentation/task-status-presentation";
import { withAlpha } from "@/theme/color-alpha";
import type { AppTheme } from "@/theme/tokens";

/** The colors of one desktop badge: its wash, outline, text, icon, and dot. */
export type ChipColors = {
  surface: string;
  border: string;
  text: string;
  icon: string;
  dot: string;
};

type Family = "rose" | "orange" | "amber" | "sky" | "violet" | "emerald" | "indigo" | "cyan";

/**
 * The name of a desktop badge paint. A style resolves it in the current theme, so a theme change
 * repaints a badge without a render. `muted` is `border-border bg-muted text-foreground`. `card`
 * is `border-border bg-card text-muted-foreground`, and `card-strong` has the foreground text.
 * `task-type` is the muted Task type badge with a foreground icon, and emerald in the dark theme.
 * `priority-low` is the muted P4 badge, and violet in the dark theme, as no dark chip is gray.
 */
export type ChipPaint =
  | Family
  | "muted"
  | "card"
  | "card-strong"
  | "task-type"
  | "priority-low"
  | `status-${TaskStatusTone}`;

/**
 * The Tailwind shades of a desktop badge family. Light: `bg-*-50 border-*-200 text-*-700`, icon
 * `*-600`. A dark theme: `bg-*-500` and `border-*-800` at the strengths of its chip recipe,
 * `text-*-300`, icon `*-400`. Dots are `*-500` in every theme.
 */
const FAMILY_SHADES = {
  light: { surface: "50", border: "200", text: "700", icon: "600" },
  dark: { surface: "500", border: "800", text: "300", icon: "400" },
  dot: "500",
} as const;

type Shade = "50" | "200" | "300" | "400" | "500" | "600" | "700" | "800";

/** A shade of a family in the palette, such as `sky700`. */
const shade = (theme: AppTheme, family: Family, step: Shade): string =>
  theme.palette[`${family}${step}`];

/** The colors of a desktop badge of one Tailwind family, in the current theme. */
const familyChipColors = (theme: AppTheme, family: Family): ChipColors => {
  const dot = shade(theme, family, FAMILY_SHADES.dot);
  if (theme.chip) {
    const { surface, border, text, icon } = FAMILY_SHADES.dark;
    return {
      surface: withAlpha(shade(theme, family, surface), theme.chip.fill),
      border: withAlpha(shade(theme, family, border), theme.chip.edge),
      text: shade(theme, family, text),
      icon: shade(theme, family, icon),
      dot,
    };
  }
  const { surface, border, text, icon } = FAMILY_SHADES.light;
  return {
    surface: shade(theme, family, surface),
    border: shade(theme, family, border),
    text: shade(theme, family, text),
    icon: shade(theme, family, icon),
    dot,
  };
};

/** The desktop status badge colors, from the semantic status families of the desktop theme. */
const statusChipColors = (theme: AppTheme, tone: TaskStatusTone): ChipColors => {
  const d = theme.desktop;
  const semantic = (surface: string, border: string, text: string, dot: string): ChipColors => ({
    surface,
    border,
    text,
    icon: text,
    dot,
  });
  switch (tone) {
    case "neutral":
      return semantic(d.muted, d.input, d.foreground, d.mutedForeground);
    case "pending":
      return semantic(d.pendingSurface, d.pendingBorder, d.pendingMuted, d.pendingAccent);
    case "info":
      return semantic(d.infoSurface, d.infoBorder, d.infoMuted, d.infoAccent);
    case "warning":
      return semantic(d.warningSurface, d.warningBorder, d.warningMuted, d.warningAccent);
    case "destructive":
      return semantic(
        d.destructiveSurface,
        d.destructiveBorder,
        d.destructiveMuted,
        d.destructiveAccent,
      );
    case "success":
      return semantic(d.successSurface, d.successBorder, d.successMuted, d.successAccent);
    case "review":
      return semantic(d.reviewSurface, d.reviewBorder, d.reviewMuted, d.reviewAccent);
    case "approval":
      return semantic(d.approvalSurface, d.approvalBorder, d.approvalMuted, d.approvalAccent);
  }
};

/** The colors of a badge paint in the current theme. */
export const chipColors = (theme: AppTheme, paint: ChipPaint): ChipColors => {
  const d = theme.desktop;
  switch (paint) {
    // The Task type and the lowest priority are muted in light and take a hue in dark, as on the
    // desktop board, because no dark chip is gray.
    case "task-type":
      if (theme.scheme === "dark") return familyChipColors(theme, "emerald");
      return { ...chipColors(theme, "muted"), icon: d.foreground };
    case "priority-low":
      if (theme.scheme === "dark") return familyChipColors(theme, "violet");
      return chipColors(theme, "muted");
    case "muted":
      return {
        surface: d.muted,
        border: d.border,
        text: d.foreground,
        icon: d.mutedForeground,
        dot: d.mutedForeground,
      };
    case "card":
    case "card-strong":
      // A dark pull request or source issue badge has no fill and a visible light edge.
      return {
        surface: theme.scheme === "dark" ? "transparent" : d.card,
        border: theme.scheme === "dark" ? withAlpha(d.foreground, 0.15) : d.border,
        text: paint === "card-strong" ? d.foreground : d.mutedForeground,
        icon: d.mutedForeground,
        dot: d.mutedForeground,
      };
    case "status-neutral":
      return statusChipColors(theme, "neutral");
    case "status-pending":
      return statusChipColors(theme, "pending");
    case "status-info":
      return statusChipColors(theme, "info");
    case "status-warning":
      return statusChipColors(theme, "warning");
    case "status-destructive":
      return statusChipColors(theme, "destructive");
    case "status-success":
      return statusChipColors(theme, "success");
    case "status-review":
      return statusChipColors(theme, "review");
    case "status-approval":
      return statusChipColors(theme, "approval");
    default:
      return familyChipColors(theme, paint);
  }
};

const ISSUE_TYPE_FAMILIES = new Map<WorkflowIcon, Family>([
  ["bug", "rose"],
  ["feature", "sky"],
]);

/** The desktop issue type paint: Bug rose, Feature sky, and other icons neutral. */
export const issueTypeChipPaint = (hint: WorkflowIcon | undefined): ChipPaint =>
  (hint && ISSUE_TYPE_FAMILIES.get(hint)) || "task-type";

const PRIORITY_FAMILIES = {
  0: "rose",
  1: "orange",
  2: "amber",
  3: "sky",
  4: null,
} as const satisfies Record<ReturnType<typeof toPriorityLevel>, Family | null>;

/** The desktop priority paint: P0 rose, P1 orange, P2 amber, P3 sky, and P4 low. */
export const priorityChipPaint = (priority: number): ChipPaint =>
  PRIORITY_FAMILIES[toPriorityLevel(priority)] ?? "priority-low";

/** The desktop status badge paint, from the semantic status families of the desktop theme. */
export const statusChipPaint = (status: SharedBoardState): ChipPaint =>
  `status-${statusTone(status)}`;

/** The desktop pull request state icon colors: green, zinc, violet, and rose. */
export const pullRequestIconColor = (theme: AppTheme, state: PullRequest["state"]): string => {
  const dark = theme.scheme === "dark";
  const { palette } = theme;
  switch (state) {
    case "open":
      return dark ? palette.green400 : palette.green700;
    case "draft":
      return dark ? palette.zinc400 : palette.zinc600;
    case "merged":
      return dark ? palette.violet400 : palette.violet600;
    case "closed_unmerged":
      return dark ? palette.rose400 : palette.rose600;
  }
};
