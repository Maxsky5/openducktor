import type { WorkflowStepTone } from "@openducktor/frontend-core/types/agent-workflow";
import type { AppTheme } from "@/theme/tokens";

export type WorkflowToneColors = { surface: string; border: string; text: string; icon: string };

export type WorkflowViewedPaint = { fill: string; text: string };

/**
 * The desktop workflow step colors of each state, from the semantic status families: the
 * `AGENT_WORKFLOW_TONE_TEXT_CLASSES` and `AGENT_WORKFLOW_TONE_ICON_CLASSES` text and icon, with
 * the surface and border of the role buttons.
 */
export const workflowToneColors = (theme: AppTheme, tone: WorkflowStepTone): WorkflowToneColors => {
  const d = theme.desktop;
  switch (tone) {
    case "in_progress":
      return { surface: d.infoTint, border: d.infoBorder, text: d.infoMuted, icon: d.infoMuted };
    case "done":
      return {
        surface: d.successTint,
        border: d.successBorder,
        text: d.successMuted,
        icon: d.successIcon,
      };
    case "available":
    case "optional":
      return { surface: d.card, border: d.input, text: d.foreground, icon: d.foreground };
    case "rejected":
      return {
        surface: d.rejectedTint,
        border: d.rejectedBorder,
        text: d.rejectedMuted,
        icon: d.rejectedMuted,
      };
    case "waiting_input":
      return {
        surface: d.warningTint,
        border: d.warningBorder,
        text: d.warningMuted,
        icon: d.warningMuted,
      };
    case "failed":
      return {
        surface: d.destructiveTint,
        border: d.destructiveBorder,
        text: d.destructiveMuted,
        icon: d.destructiveMuted,
      };
    case "blocked":
      return {
        surface: d.muted,
        border: d.border,
        text: d.mutedForeground,
        icon: d.mutedForeground,
      };
  }
};

/**
 * The desktop `WORKFLOW_SELECTION_CLASSES` paint of the viewed step: the solid fill of its tone and
 * the text color of that fill. A step without a tone takes the foreground fill.
 */
export const workflowViewedPaint = (
  theme: AppTheme,
  tone: WorkflowStepTone,
): WorkflowViewedPaint => {
  const d = theme.desktop;
  switch (tone) {
    case "done":
      return { fill: d.solidSuccess, text: d.solidForeground };
    case "in_progress":
      return { fill: d.solidInfo, text: d.solidForeground };
    case "rejected":
    case "failed":
      return { fill: d.destructiveFill, text: d.destructiveForeground };
    case "waiting_input":
      return { fill: d.solidWarning, text: d.solidWarningForeground };
    case "available":
    case "optional":
    case "blocked":
      return { fill: d.foreground, text: d.solidForeground };
  }
};
