import { taskReviewRejection } from "@openducktor/workflows";
import type { WorkflowIssueTypeDefinition } from "@openducktor/contracts";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import type { PullRequest, SourceIssueReference } from "@openducktor/contracts";
import { sourceIssueLabel } from "@openducktor/frontend-core/git/git-provider-label";
import { getPriorityLabel } from "@openducktor/frontend-core/tasks/board/kanban-task-badge-model";
import { memo, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useLinkOpener } from "@/rich-content/links/use-link-opener";
import { useAppTheme } from "@/theme/app-theme-context";
import { issueTypePaint, pullRequestPaint } from "./task-badge-paint";
import { TaskChip } from "./task-chip";
import { issueTypeChipPaint, priorityChipPaint, pullRequestIconColor } from "./task-chip-paint";

type ChipSize = "sm" | "md";

/** The desktop issue type badge: a colored capsule with the type icon and name. */
export const IssueTypeBadge = memo(function IssueTypeBadge({
  issueType,
}: {
  issueType: WorkflowIssueTypeDefinition;
}): ReactElement {
  const paint = issueTypePaint(issueType);
  return (
    <TaskChip
      label={paint.label}
      icon={paint.icon}
      paint={issueTypeChipPaint(issueType.icon)}
      accessibilityLabel={`Issue type ${paint.label}`}
    />
  );
});

/** The desktop priority badge: a colored capsule with a dot and the level, such as "P1". */
export const PriorityBadge = memo(function PriorityBadge({
  priority,
  size = "md",
}: {
  priority: number;
  size?: ChipSize;
}): ReactElement {
  const { label, hint } = getPriorityLabel(priority);
  return (
    <TaskChip
      label={label}
      dot
      paint={priorityChipPaint(priority)}
      size={size}
      accessibilityLabel={`Priority ${label}, ${hint}`}
    />
  );
});

/**
 * The desktop pull request link: an outlined capsule with the state icon in its color, the
 * number, and the external link mark. It opens the pull request in the browser.
 */
export const PullRequestBadge = memo(function PullRequestBadge({
  pullRequest,
  size = "md",
}: {
  pullRequest: Pick<PullRequest, "number" | "state" | "url">;
  size?: ChipSize;
}): ReactElement {
  const theme = useAppTheme();
  const openLink = useLinkOpener(undefined, "Demo pull requests have no web page.");
  const paint = pullRequestPaint(pullRequest);
  return (
    <TaskChip
      label={paint.label}
      icon={paint.icon}
      iconColor={pullRequestIconColor(theme, pullRequest.state)}
      external
      paint="card"
      size={size}
      accessibilityLabel={`Pull request ${pullRequest.number}, ${paint.stateLabel}`}
      accessibilityHint="Opens the pull request in the browser."
      onPress={() => openLink(pullRequest.url)}
    />
  );
});

/** The desktop source issue link, such as "GitHub #12". It opens the issue in the browser. */
export const SourceIssueBadge = memo(function SourceIssueBadge({
  sourceIssue,
  size = "md",
}: {
  sourceIssue: Pick<SourceIssueReference, "providerId" | "number" | "url">;
  size?: ChipSize;
}): ReactElement {
  const openLink = useLinkOpener(undefined);
  const label = sourceIssueLabel(sourceIssue);
  return (
    <TaskChip
      label={label}
      icon="circle-dot"
      external
      paint="card"
      size={size}
      accessibilityLabel={`Source issue ${label}`}
      accessibilityHint="Opens the issue in the browser."
      onPress={() => openLink(sourceIssue.url)}
    />
  );
});

/**
 * The desktop `ReviewRejectedBadge`: a review rejected the previous implementation. The workflow
 * names the badge.
 */
export const ReviewRejectedBadge = memo(function ReviewRejectedBadge({
  task,
  size = "md",
}: {
  size?: ChipSize;
  task: TaskCard;
}): ReactElement | null {
  const rejection = taskReviewRejection(task);
  if (!rejection) return null;
  return (
    <TaskChip
      label={rejection.label}
      paint="rose"
      size={size}
      accessibilityLabel={rejection.description}
    />
  );
});

/** A task label, as the desktop label chip: a muted capsule with a tag icon. */
export const TaskLabelChip = memo(function TaskLabelChip({
  label,
  size = "md",
}: {
  label: string;
  size?: ChipSize;
}): ReactElement {
  return (
    <TaskChip
      label={label}
      icon="tag"
      paint="muted"
      size={size}
      weight="medium"
      accessibilityLabel={`Label ${label}`}
    />
  );
});

/** The count of labels that a card does not show, as the desktop "+N" label overflow. */
export const TaskLabelCountChip = memo(function TaskLabelCountChip({
  count,
}: {
  count: number;
}): ReactElement {
  return <TaskChip label={`+${count}`} paint="muted" size="sm" weight="semibold" />;
});

/** The desktop Merged badge: the task branch is merged into its target. */
const MergedBadge = memo(function MergedBadge({ target }: { target: string }): ReactElement {
  return (
    <TaskChip
      label="Merged"
      icon="git-merge"
      paint="status-success"
      size="sm"
      accessibilityLabel={`Branch merged into ${target}`}
    />
  );
});

/**
 * The status badges of a task, as the desktop card status row: the review rejection, the pull request,
 * the source issue, and Merged. It renders nothing when the task has none.
 */
export const TaskStatusChips = memo(function TaskStatusChips({
  task,
  reviewRejected,
  mergedTarget,
}: {
  task: TaskCard;
  reviewRejected: boolean;
  /** The target that the task branch is merged into. */
  mergedTarget?: string | undefined;
}): ReactElement | null {
  if (!reviewRejected && !task.pullRequest && !task.sourceIssue && mergedTarget === undefined) {
    return null;
  }
  return (
    <View pointerEvents="box-none" style={styles.row}>
      {reviewRejected ? <ReviewRejectedBadge task={task} size="sm" /> : null}
      {task.pullRequest ? <PullRequestBadge pullRequest={task.pullRequest} size="sm" /> : null}
      {task.sourceIssue ? <SourceIssueBadge sourceIssue={task.sourceIssue} size="sm" /> : null}
      {mergedTarget !== undefined ? <MergedBadge target={mergedTarget} /> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
});
