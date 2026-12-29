import { TaskRunnerOwner } from "@/components/features/runners/runner-owner";
import { TaskServerPortsMenu } from "@/components/features/processes/task-server-links";
import { ShortcutScope, ShortcutButton } from "@/features/shortcuts/shortcut-controls";

import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import type { RepositoryGitProviderContext } from "@openducktor/contracts";
import { Link2, Sparkles, Unlink } from "lucide-react";
import { useRef, type ReactElement } from "react";
import { TaskHeaderBadges } from "@/components/features/tasks/task-header-badges";
import { TaskIdBadge } from "@/components/features/tasks/task-id-badge";
import { Badge } from "@/components/ui/badge";
import { ProviderFailureNotice } from "@/features/git-notices/provider-failure-notice";
import { SheetTitle } from "@/components/ui/sheet";
import { TaskLabelChip } from "@/components/ui/task-label-chip";
import {
  resolveTaskPullRequestActions,
  TASK_PULL_REQUEST_ACTION_LABELS,
} from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { statusBadgeClassName } from "@/lib/task-status-presentation";
import { statusLabel } from "@openducktor/frontend-core/tasks/presentation/task-status-presentation";
import { formatElapsedAgo, useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import { humanDate } from "@openducktor/frontend-core/tasks/presentation/task-display";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";

type TaskDetailsSheetHeaderProps = {
  task: TaskCard;
  /** The workspace that owns the Git provider. */
  workspaceId: string | null;
  taskLabels: string[];
  onDetectPullRequest?: () => void;
  gitProviderContext?: RepositoryGitProviderContext | undefined;
  gitProviderReadError?: string | null;
  onUnlinkPullRequest?: () => void;
  isDetectingPullRequest?: boolean;
  isUnlinkingPullRequest?: boolean;
};

const DETECT_PR_ERROR_ID = "task-details-detect-pr-error";

function TaskPullRequestActions({
  disabledReason,
  isDetecting,
  isUnlinking,
  onDetect,
  onUnlink,
}: {
  disabledReason: string | null;
  isDetecting: boolean;
  isUnlinking: boolean;
  onDetect?: () => void;
  onUnlink?: () => void;
}): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const shortcutOwner = useLocalShortcuts(
    root,
    [
      {
        id: "task-detect-pr" as const,
        run: () => onDetect?.(),
        disabledReason: !onDetect || isDetecting ? "Detection is unavailable." : disabledReason,
        localOnly: true,
      },
      {
        id: "task-unlink-pr" as const,
        run: () => onUnlink?.(),
        disabledReason: !onUnlink || isUnlinking ? "Unlink is unavailable." : null,
        localOnly: true,
      },
    ],
    '[role="dialog"]',
  );
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div
        ref={root}
        className="ml-auto flex w-full flex-wrap items-center justify-end gap-1 sm:w-auto"
      >
        {onDetect ? (
          <ShortcutButton
            shortcutId="task-detect-pr"
            type="button"
            variant="ghost"
            size="sm"
            className="font-semibold text-muted-foreground hover:text-foreground disabled:pointer-events-auto disabled:cursor-not-allowed"
            onClick={onDetect}
            disabled={isDetecting || disabledReason !== null}
            // The title keeps the reason when the user dismissed the notice.
            title={disabledReason ?? undefined}
            aria-describedby={disabledReason ? DETECT_PR_ERROR_ID : undefined}
            data-testid="task-details-detect-pr-button"
          >
            <Link2 data-icon="inline-start" />
            {isDetecting
              ? TASK_PULL_REQUEST_ACTION_LABELS.detecting
              : TASK_PULL_REQUEST_ACTION_LABELS.detect}
          </ShortcutButton>
        ) : null}
        {onUnlink ? (
          <ShortcutButton
            shortcutId="task-unlink-pr"
            type="button"
            variant="ghost"
            size="sm"
            className="font-semibold text-muted-foreground hover:text-foreground"
            onClick={onUnlink}
            disabled={isUnlinking}
            data-testid="task-details-unlink-pr-button"
          >
            <Unlink data-icon="inline-start" />
            {isUnlinking
              ? TASK_PULL_REQUEST_ACTION_LABELS.unlinking
              : TASK_PULL_REQUEST_ACTION_LABELS.unlink}
          </ShortcutButton>
        ) : null}
      </div>
    </ShortcutScope>
  );
}

function TaskDate({
  label,
  value,
  now,
}: {
  label: string;
  value: string;
  now: number;
}): ReactElement {
  return (
    <span>
      {label}{" "}
      <time dateTime={value} title={humanDate(value)}>
        {formatElapsedAgo(now - Date.parse(value))}
      </time>
    </span>
  );
}

function TaskDates({
  createdAt,
  updatedAt,
}: {
  createdAt: string;
  updatedAt: string;
}): ReactElement {
  const now = useMinuteClock();
  return (
    <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
      <TaskDate label="Created" value={createdAt} now={now} />
      <span aria-hidden="true">·</span>
      <TaskDate label="Updated" value={updatedAt} now={now} />
    </p>
  );
}

export function TaskDetailsSheetHeader({
  task,
  workspaceId,
  taskLabels,
  onDetectPullRequest,
  gitProviderContext,
  gitProviderReadError = null,
  onUnlinkPullRequest,
  isDetectingPullRequest = false,
  isUnlinkingPullRequest = false,
}: TaskDetailsSheetHeaderProps): ReactElement {
  const pullRequestActions = resolveTaskPullRequestActions(
    task,
    gitProviderContext,
    gitProviderReadError,
  );
  const detectPullRequestDisabledReason = pullRequestActions.detectDisabledReason;
  const showDetectPullRequest = pullRequestActions.showDetect && onDetectPullRequest !== undefined;
  const showUnlinkPullRequest = pullRequestActions.showUnlink && onUnlinkPullRequest !== undefined;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <SheetTitle className="flex items-center gap-2 tracking-normal text-foreground">
            <Sparkles className="size-5 shrink-0 text-primary-emphasis" />
            <span className="truncate" title={task.title}>
              {task.title}
            </span>
          </SheetTitle>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <TaskIdBadge taskId={task.id} />
            <TaskDates createdAt={task.createdAt} updatedAt={task.updatedAt} />
          </div>
        </div>
        <Badge variant="outline" className={statusBadgeClassName(task.sharedState)}>
          {statusLabel(task.sharedState)}
        </Badge>
      </div>

      <div className="flex flex-wrap items-start gap-2">
        {/* As tall as the PR buttons, so the badges line up with them. */}
        <TaskHeaderBadges task={task} className="min-h-8">
          <TaskRunnerOwner task={task} />
          <TaskServerPortsMenu taskId={task.id} />
        </TaskHeaderBadges>
        {showDetectPullRequest || showUnlinkPullRequest ? (
          <TaskPullRequestActions
            disabledReason={detectPullRequestDisabledReason}
            isDetecting={isDetectingPullRequest}
            isUnlinking={isUnlinkingPullRequest}
            {...(showDetectPullRequest ? { onDetect: onDetectPullRequest } : {})}
            {...(showUnlinkPullRequest ? { onUnlink: onUnlinkPullRequest } : {})}
          />
        ) : null}
      </div>

      {showDetectPullRequest && workspaceId !== null && detectPullRequestDisabledReason ? (
        <ProviderFailureNotice
          workspaceId={workspaceId}
          text={detectPullRequestDisabledReason}
          id={DETECT_PR_ERROR_ID}
          className="rounded-md border-b-0"
        />
      ) : null}

      {taskLabels.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {taskLabels.map((label) => (
            <TaskLabelChip key={label} label={label} className="max-w-full" />
          ))}
        </div>
      ) : null}
    </div>
  );
}
