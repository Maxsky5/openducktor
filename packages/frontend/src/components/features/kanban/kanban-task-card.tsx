import { useRequiredTaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import {
  taskHasSessionPage,
  type TaskWorkflowAction,
  isReviewRejectedTask,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
  taskIssueType,
  workflowRoleLabel,
} from "@openducktor/workflows";
import type { AgentSessionRecord, KanbanTaskCardView } from "@openducktor/contracts";
import { GitMerge, PlayCircle, Tag } from "lucide-react";
import { memo, type ReactElement, useId, useMemo } from "react";
import type {
  KanbanTaskActivityState,
  KanbanTaskSession,
} from "@openducktor/frontend-core/tasks/board/kanban-task-activity";
import {
  IssueTypeBadge,
  PriorityBadge,
  ReviewRejectedBadge,
} from "@/components/features/kanban/kanban-task-badges";
import { resolveTaskLabelOverflow } from "@/components/features/kanban/kanban-task-label-overflow";
import {
  getTaskFooter,
  kanbanCardSessionTone,
  type KanbanPrimarySessionState,
  type WorkflowPendingState,
} from "@openducktor/frontend-core/tasks/board/kanban-task-footer";
import { taskSessionStatusLabel } from "@openducktor/frontend-core/tasks/board/task-action-presentation";
import { useCardFocus } from "@/components/features/kanban/use-kanban-card-focus";
import {
  type LeadingTaskAction,
  TaskWorkflowActionGroup,
} from "@/components/features/kanban/task-workflow-action-group";
import { coreTaskActionShortcutId } from "@/features/shortcuts/catalogue";
import { PullRequestLink } from "@/components/features/pull-request-link";
import { TaskSourceIssueLink } from "@/components/features/task-source-issue-link";
import { TaskIdBadge } from "@/components/features/tasks/task-id-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TaskLabelChip } from "@/components/ui/task-label-chip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { AGENT_SESSION_BACKGROUND_DESCRIPTION } from "@openducktor/frontend-core/lib/agent-session-activity-state";
import {
  AGENT_SESSION_BACKGROUND_ICON,
  AGENT_SESSION_BACKGROUND_TEXT_CLASS,
} from "@/lib/agent-session-background-styles";
import { toDisplayTaskLabels } from "@openducktor/frontend-core/tasks/presentation/task-labels";
import { cn } from "@/lib/utils";
import { getPriorityStyle, taskIssueTypeStyle } from "./kanban-task-badge-model";
import { coreTaskActionIcon, coreTaskActionPrimaryVariant } from "./task-action-ui";
import { WORKFLOW_ICONS } from "@/lib/agent-role-presentation";

/** The icon of a link to a role session, as the Open buttons of the built-in workflow show it. */
const OpenSessionIcon = WORKFLOW_ICONS.open;

type CardProps = {
  task: TaskCard;
  taskCardView?: KanbanTaskCardView;
  taskSessions?: KanbanTaskSession[] | undefined;
  historicalSessions?: AgentSessionRecord[] | undefined;
  hasActiveSession?: boolean;
  activeSessionRole?: AgentRole;
  taskActivityState: KanbanTaskActivityState;
  pendingState?: WorkflowPendingState | undefined;
  onOpenDetails: (taskId: string) => void;
  /** The target that the task branch is merged into. The card then proposes Close Task. */
  mergedTarget?: string | undefined;
  /** Why the pull request sync could not close the task. The card shows it and proposes Close Task. */
  autoCloseFailure?: string | undefined;
};

export const KanbanTaskCard = memo(function KanbanTaskCard({
  task,
  taskCardView = "normal",
  taskSessions = [],
  historicalSessions = [],
  hasActiveSession,
  activeSessionRole,
  taskActivityState,
  pendingState,
  onOpenDetails,
  mergedTarget,
  autoCloseFailure,
}: CardProps): ReactElement {
  const cardTone =
    (hasActiveSession ?? true) ? kanbanCardSessionTone(taskActivityState, taskSessions) : null;
  const cardActivityClassName = cardTone ? CARD_ACTIVITY_CLASSES[cardTone] : undefined;
  const isCompact = taskCardView === "compact";

  const focus = useCardFocus();
  return (
    <article
      ref={focus.cardRef}
      onFocusCapture={focus.onFocusCapture}
      onBlurCapture={focus.onBlurCapture}
      data-kanban-task-id={task.id}
      className={cn(
        // The theme sets the fill, edge, top highlight, and shadow of a board card.
        "kanban-task-card-clickable group min-w-0 cursor-pointer border border-board-card-border bg-board-card inset-shadow-[0_1px_0_var(--board-card-highlight)] hover:border-board-card-border-hover hover:bg-board-card-hover",
        isCompact
          ? "rounded-lg shadow-none hover:shadow-(--board-card-shadow)"
          : "rounded-xl shadow-(--board-card-shadow) hover:shadow-(--board-card-shadow-hover)",
        cardActivityClassName,
      )}
    >
      {cardTone === "running" ? <span aria-hidden="true" className="kanban-running-beam" /> : null}

      <div
        className={cn(
          "kanban-active-session-content flex min-w-0 flex-col",
          isCompact ? "p-2" : "p-3.5",
        )}
      >
        {isCompact ? (
          <CompactTaskIdentity task={task} onOpenDetails={onOpenDetails} />
        ) : (
          <NormalTaskIdentity task={task} onOpenDetails={onOpenDetails} />
        )}
        {isCompact ? (
          <TaskStatus task={task} mergedTarget={mergedTarget} compact />
        ) : (
          <TaskMeta task={task} mergedTarget={mergedTarget} />
        )}
        <SessionStatusNotes task={task} taskSessions={taskSessions} />
        {autoCloseFailure ? (
          <p role="status" className="mt-1 break-words text-xs text-warning-muted">
            {autoCloseFailure}
          </p>
        ) : null}
        <TaskActions
          task={task}
          taskSessions={taskSessions}
          historicalSessions={historicalSessions}
          hasActiveSession={cardTone !== null}
          {...(activeSessionRole ? { activeSessionRole } : {})}
          taskActivityState={taskActivityState}
          pendingState={pendingState}
          compact={isCompact}
          mergedTarget={mergedTarget}
          autoCloseFailure={autoCloseFailure}
        />
      </div>
    </article>
  );
}, sameProps);

const sameStrings = (left: string[], right: string[]): boolean => {
  if (left === right) {
    return true;
  }
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
};

/** Cards show artifact presence and verdicts, not artifact times. */
const sameArtifactStates = (
  left: TaskCard["artifactSummary"],
  right: TaskCard["artifactSummary"],
): boolean => {
  const codes = Object.keys(left);
  return (
    codes.length === Object.keys(right).length &&
    codes.every(
      (code) =>
        left[code]?.present === right[code]?.present &&
        left[code]?.verdict === right[code]?.verdict,
    )
  );
};

const sameTask = (left: TaskCard, right: TaskCard): boolean =>
  left.id === right.id &&
  left.updatedAt === right.updatedAt &&
  left.title === right.title &&
  left.status === right.status &&
  left.issueType === right.issueType &&
  left.workflow.id === right.workflow.id &&
  left.workflow.revision === right.workflow.revision &&
  left.taskWorkflow === right.taskWorkflow &&
  left.sharedState === right.sharedState &&
  left.workflowSteps.length === right.workflowSteps.length &&
  left.workflowSteps.every((step, index) => {
    const other = right.workflowSteps[index];
    return (
      other?.id === step.id &&
      other.available === step.available &&
      other.completed === step.completed &&
      other.required === step.required
    );
  }) &&
  sameArtifactStates(left.artifactSummary, right.artifactSummary) &&
  left.sourceIssue === right.sourceIssue &&
  left.priority === right.priority &&
  sameStrings(left.labels, right.labels) &&
  left.pullRequest?.number === right.pullRequest?.number &&
  left.pullRequest?.url === right.pullRequest?.url &&
  left.pullRequest?.state === right.pullRequest?.state &&
  sameStrings(left.availableActions, right.availableActions);

const sameHistory = (
  left: AgentSessionRecord[] | undefined,
  right: AgentSessionRecord[] | undefined,
): boolean => {
  const leftSessions = left ?? [];
  const rightSessions = right ?? [];
  if (leftSessions.length !== rightSessions.length) {
    return false;
  }

  for (let index = 0; index < leftSessions.length; index += 1) {
    const leftSession = leftSessions[index];
    const rightSession = rightSessions[index];
    if (!leftSession || !rightSession) {
      return false;
    }

    if (
      agentSessionIdentityKey(leftSession) !== agentSessionIdentityKey(rightSession) ||
      leftSession.role !== rightSession.role ||
      leftSession.startedAt !== rightSession.startedAt
    ) {
      return false;
    }
  }

  return true;
};

const sameTaskSessions = (
  left: KanbanTaskSession[] | undefined,
  right: KanbanTaskSession[] | undefined,
): boolean => {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return left === right;
  }
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    const leftSession = left[index];
    const rightSession = right[index];
    if (!leftSession || !rightSession) {
      return false;
    }
    if (
      agentSessionIdentityKey(leftSession) !== agentSessionIdentityKey(rightSession) ||
      leftSession.role !== rightSession.role ||
      leftSession.startedAt !== rightSession.startedAt ||
      leftSession.activityState !== rightSession.activityState ||
      leftSession.waitingOnBackground !== rightSession.waitingOnBackground ||
      leftSession.statusUnavailableReason !== rightSession.statusUnavailableReason
    ) {
      return false;
    }
  }
  return true;
};

/** The sessions whose status cannot be read, with the reason. */
function SessionStatusNotes({
  taskSessions,
  task,
}: {
  taskSessions: KanbanTaskSession[];
  task: TaskCard;
}): ReactElement {
  return (
    <>
      {taskSessions.map((session) =>
        session.statusUnavailableReason ? (
          <p
            key={agentSessionIdentityKey(session)}
            role="status"
            className="mt-1 break-words text-xs text-muted-foreground"
          >
            {workflowRoleLabel(task.taskWorkflow, session.role)}
            {session.activityState === "error" ? " error" : ""}. Status unavailable:{" "}
            {session.statusUnavailableReason}
          </p>
        ) : null,
      )}
    </>
  );
}

function sameProps(previous: CardProps, next: CardProps): boolean {
  return (
    sameTask(previous.task, next.task) &&
    sameTaskSessions(previous.taskSessions, next.taskSessions) &&
    sameHistory(previous.historicalSessions, next.historicalSessions) &&
    previous.hasActiveSession === next.hasActiveSession &&
    previous.activeSessionRole === next.activeSessionRole &&
    previous.taskActivityState === next.taskActivityState &&
    previous.taskCardView === next.taskCardView &&
    previous.pendingState?.isSessionStarting === next.pendingState?.isSessionStarting &&
    previous.pendingState?.approvingTaskId === next.pendingState?.approvingTaskId &&
    previous.pendingState?.requestingChangesTaskId === next.pendingState?.requestingChangesTaskId &&
    previous.pendingState?.resettingImplementationTaskId ===
      next.pendingState?.resettingImplementationTaskId &&
    previous.onOpenDetails === next.onOpenDetails &&
    previous.mergedTarget === next.mergedTarget &&
    previous.autoCloseFailure === next.autoCloseFailure
  );
}

type SessionTone = KanbanPrimarySessionState;

/**
 * The session chip of a card and its menu: the attention colors when the session waits for input,
 * the running chip colors while it runs, and the tint of a Background session. Each sets the
 * divider of its split button.
 */
const SESSION_CHIP_CLASSES = {
  waiting_input:
    "border-attention-border bg-attention text-attention-foreground hover:border-attention-border hover:bg-attention-hover [--split-divider:var(--attention-divider)]",
  running:
    "border-running-chip-border bg-running-chip text-running-chip-foreground hover:border-running-chip-border hover:bg-running-chip-hover [--split-divider:var(--running-chip-divider)]",
  background:
    "border-pending-border bg-pending-tint text-pending-muted hover:border-pending-border hover:bg-pending-tint [--split-divider:var(--pending-border)]",
} satisfies Record<SessionTone, string>;

const SESSION_STATUS_TEXT_CLASSES = {
  waiting_input: "text-attention-foreground",
  running: "text-running-chip-status",
  background: AGENT_SESSION_BACKGROUND_TEXT_CLASS,
} satisfies Record<SessionTone, string>;

/** A Background card has a quiet border and no ray, because the agent writes no reply. */
const CARD_ACTIVITY_CLASSES = {
  waiting_input: "kanban-waiting-input-card border-warning-border hover:border-warning-border",
  running: "kanban-active-session-card border-info-border shadow-info-border",
  background: "kanban-background-card border-pending-border hover:border-pending-border",
} satisfies Record<SessionTone, string>;

function TaskPrimaryMeta({ task }: { task: TaskCard }): ReactElement {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      <div className="flex shrink-0 items-center gap-1.5">
        <IssueTypeBadge issueType={taskIssueType(task)} />
        <PriorityBadge priority={task.priority} />
      </div>
      <TaskIdBadge taskId={task.id} className="min-w-0" />
    </div>
  );
}

function TaskLabelOverflowIndicator({ hiddenLabels }: { hiddenLabels: string[] }): ReactElement {
  const hiddenLabelsDescriptionId = useId();

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="inline-flex h-6 shrink-0 items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Show ${hiddenLabels.length} more labels`}
            aria-describedby={hiddenLabelsDescriptionId}
            data-testid="kanban-task-label-overflow"
          >
            +{hiddenLabels.length}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-64 px-2.5 py-2">
          <div className="flex flex-col gap-1">
            {hiddenLabels.map((label) => (
              <div key={label} className="flex items-center gap-1.5">
                <Tag className="size-3 shrink-0" />
                <span>{label}</span>
              </div>
            ))}
          </div>
        </TooltipContent>
      </Tooltip>
      <span
        id={hiddenLabelsDescriptionId}
        className="sr-only"
        data-testid="kanban-task-label-tooltip"
      >
        {hiddenLabels.join(", ")}
      </span>
    </>
  );
}

function TaskLabelRow({ labels }: { labels: string[] }): ReactElement {
  const { visibleLabels, hiddenLabels } = useMemo(() => resolveTaskLabelOverflow(labels), [labels]);

  return (
    <div className="relative min-w-0">
      <div className="flex min-w-0 items-center gap-1.5" data-testid="kanban-task-label-row">
        {visibleLabels.map((label) => (
          <TaskLabelChip key={label} label={label} className="shrink-0" />
        ))}
        {hiddenLabels.length > 0 ? (
          <TaskLabelOverflowIndicator hiddenLabels={hiddenLabels} />
        ) : null}
      </div>
    </div>
  );
}

function TaskMeta({
  task,
  mergedTarget,
}: {
  task: TaskCard;
  mergedTarget: string | undefined;
}): ReactElement {
  const displayLabels = toDisplayTaskLabels(task.labels);

  return (
    <div className="flex flex-col gap-1.5">
      <TaskPrimaryMeta task={task} />
      <TaskStatus task={task} mergedTarget={mergedTarget} />
      {displayLabels.length > 0 ? <TaskLabelRow labels={displayLabels} /> : null}
    </div>
  );
}

function CompactTaskMeta({
  task,
  onOpenDetails,
}: {
  task: TaskCard;
  onOpenDetails: (taskId: string) => void;
}): ReactElement {
  const issueTypeStyle = taskIssueTypeStyle(task);
  const IssueTypeIcon = issueTypeStyle.icon;
  const priorityStyle = getPriorityStyle(task.priority);

  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="flex shrink-0 items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-kanban-control="type"
              className={cn(
                "inline-flex size-5 shrink-0 items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring",
                issueTypeStyle.iconClassName,
              )}
              aria-label={`Issue type: ${issueTypeStyle.label}`}
              onClick={() => onOpenDetails(task.id)}
            >
              <IssueTypeIcon className="size-4" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">{issueTypeStyle.label}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-kanban-control="priority"
              className={cn(
                "size-2.5 shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
                priorityStyle.dotClassName,
              )}
              aria-label={`Priority: ${priorityStyle.hint}`}
              onClick={() => onOpenDetails(task.id)}
            />
          </TooltipTrigger>
          <TooltipContent side="top">
            {priorityStyle.label}: {priorityStyle.hint}
          </TooltipContent>
        </Tooltip>
      </div>
      <button
        type="button"
        data-kanban-control="details"
        aria-label={`Open details for ${task.title}`}
        className="min-w-0 flex-1 rounded-sm text-left text-sm font-medium text-foreground outline-none after:absolute after:-inset-px after:z-1 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
        title={task.title}
        onClick={() => onOpenDetails(task.id)}
      >
        <span className="block truncate">{task.title}</span>
      </button>
    </div>
  );
}

function NormalTaskIdentity({
  task,
  onOpenDetails,
}: {
  task: TaskCard;
  onOpenDetails: (taskId: string) => void;
}): ReactElement {
  return (
    <button
      type="button"
      data-kanban-control="details"
      aria-label={`Open details for ${task.title}`}
      title={task.title}
      className="mb-2 block w-full rounded-md text-left outline-none after:absolute after:-inset-px after:z-1 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
      onClick={() => onOpenDetails(task.id)}
    >
      <span className="line-clamp-2 break-words text-sm font-semibold leading-tight text-foreground">
        {task.title}
      </span>
    </button>
  );
}

function CompactTaskIdentity({
  task,
  onOpenDetails,
}: {
  task: TaskCard;
  onOpenDetails: (taskId: string) => void;
}): ReactElement {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div className="min-w-0 flex-1">
        <CompactTaskMeta task={task} onOpenDetails={onOpenDetails} />
      </div>
      <TaskIdBadge taskId={task.id} iconOnly />
    </div>
  );
}

function TaskStatus({
  task,
  mergedTarget,
  compact = false,
}: {
  task: TaskCard;
  mergedTarget: string | undefined;
  compact?: boolean;
}): ReactElement | null {
  const hasStatus =
    Boolean(task.pullRequest) || Boolean(task.sourceIssue) || mergedTarget !== undefined;
  if (!hasStatus && !isReviewRejectedTask(task)) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {mergedTarget !== undefined ? <MergedBadge target={mergedTarget} /> : null}
      <ReviewRejectedBadge task={task} />
      {task.pullRequest ? (
        <PullRequestLink
          pullRequest={task.pullRequest}
          className={compact ? "h-6 px-2 py-0 text-xs" : ""}
        />
      ) : null}
      {task.sourceIssue ? (
        <TaskSourceIssueLink
          sourceIssue={task.sourceIssue}
          className={compact ? "h-6 px-2 py-0 text-xs" : ""}
        />
      ) : null}
    </div>
  );
}

function MergedBadge({ target }: { target: string }): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="success"
          className="h-6 gap-1 rounded-full px-2 text-[11px]"
          data-testid="kanban-task-merged-badge"
        >
          <GitMerge className="size-3" aria-hidden="true" />
          Merged
        </Badge>
      </TooltipTrigger>
      <TooltipContent>Branch merged into {target}</TooltipContent>
    </Tooltip>
  );
}

const taskActionsContainerClassName = (compact: boolean): string =>
  cn("flex flex-col gap-1", compact ? "mt-1.5" : "mt-2 border-t border-board-card-divider pt-2.5");

const taskActionsGroupClassName = (compact: boolean): string =>
  compact ? "gap-1.5 [&_button]:h-7" : "";

const taskActionsPrimaryClassName = ({
  compact,
  hasActiveSession,
  sessionTone,
}: {
  compact: boolean;
  hasActiveSession: boolean;
  sessionTone: SessionTone;
}): string => {
  if (hasActiveSession) {
    return cn(
      compact
        ? "px-2 py-0 text-xs font-medium shadow-none"
        : "px-2 py-1 text-[11px] font-semibold shadow-none",
      SESSION_CHIP_CLASSES[sessionTone],
    );
  }

  return compact ? "px-2 text-xs font-medium shadow-none" : "font-semibold shadow-none";
};

const taskActionSessionStatusClassName = (compact: boolean, sessionTone: SessionTone): string =>
  cn(compact ? "text-xs" : "text-[10px]", "font-medium", SESSION_STATUS_TEXT_CLASSES[sessionTone]);

type TaskActionsProps = Omit<CardProps, "onOpenDetails" | "taskCardView"> & {
  taskSessions: KanbanTaskSession[];
  historicalSessions: AgentSessionRecord[];
  hasActiveSession: boolean;
  compact?: boolean;
};

/** The role and the status of the session of a card, in its session chip. */
function SessionChipContent({
  task,
  session,
  sessionTone,
  compact,
}: {
  task: TaskCard;
  session: KanbanTaskSession;
  sessionTone: SessionTone;
  compact: boolean;
}): ReactElement {
  const SessionIcon = sessionTone === "background" ? AGENT_SESSION_BACKGROUND_ICON : PlayCircle;
  return (
    <>
      <SessionIcon className="size-3" />
      {workflowRoleLabel(task.taskWorkflow, session.role)}
      <span
        className={taskActionSessionStatusClassName(compact, sessionTone)}
        title={sessionTone === "background" ? AGENT_SESSION_BACKGROUND_DESCRIPTION : undefined}
      >
        {taskSessionStatusLabel({ session, isWaitingInput: sessionTone === "waiting_input" })}
      </span>
    </>
  );
}

type TaskFooter = ReturnType<typeof getTaskFooter>;

const hasTaskFooterControls = (footer: TaskFooter): boolean =>
  footer.actions.allActions.length > 0 ||
  footer.shortcuts.length > 0 ||
  footer.leadingCoreAction !== null ||
  footer.leadingActiveSession !== null;

function TaskSessionShortcuts({
  taskId,
  shortcuts,
  compact,
  onOpenSession,
}: {
  taskId: string;
  shortcuts: TaskFooter["shortcuts"];
  compact: boolean;
  onOpenSession: ReturnType<typeof useRequiredTaskWorkflowActions>["onOpenSession"];
}): ReactElement | null {
  if (shortcuts.length === 0) return null;
  return (
    // The link height already spaces wrapped rows, so only the links in a row keep a gap.
    <div className="flex flex-wrap items-center gap-x-2" data-kanban-session-shortcuts>
      {shortcuts.map(({ role, label, options }) => (
        <Tooltip key={role}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className={cn(
                "gap-1 px-1 text-muted-foreground hover:text-foreground [&_svg]:size-3",
                compact ? "h-6" : "h-7",
              )}
              data-kanban-control={`session:${role}`}
              aria-label={`Open ${label} session`}
              onClick={(event) => {
                event.stopPropagation();
                onOpenSession(taskId, role, options);
              }}
            >
              <span>{label}</span>
              <OpenSessionIcon className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Open {label} session</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

const taskLeadingAction = ({
  task,
  footer,
  compact,
  workflowActions,
}: {
  task: TaskCard;
  footer: TaskFooter;
  compact: boolean;
  workflowActions: ReturnType<typeof useRequiredTaskWorkflowActions>;
}): LeadingTaskAction | undefined => {
  const { leadingCoreAction, leadingActiveSession, primarySessionState: sessionTone } = footer;
  if (leadingCoreAction) {
    return {
      title: leadingCoreAction.label,
      variant: coreTaskActionPrimaryVariant(leadingCoreAction),
      shortcutId: coreTaskActionShortcutId(leadingCoreAction.id),
      content: (
        <>
          {coreTaskActionIcon(leadingCoreAction)}
          {leadingCoreAction.label}
        </>
      ),
      onSelect: () => workflowActions.onConfirmTaskAction(task.id, leadingCoreAction.confirmation),
      onIntent: () =>
        workflowActions.onActionIntent(task.id, { kind: "core", action: leadingCoreAction }),
    };
  }
  if (!leadingActiveSession) return undefined;
  return {
    title: `Open ${workflowRoleLabel(task.taskWorkflow, leadingActiveSession.role)}`,
    variant: "boardSecondary",
    content: (
      <SessionChipContent
        task={task}
        session={leadingActiveSession}
        sessionTone={sessionTone}
        compact={compact}
      />
    ),
    onSelect: () =>
      workflowActions.onOpenSession(task.id, leadingActiveSession.role, {
        session: leadingActiveSession,
      }),
  };
};

/** Open only resolved sessions; use workflow handlers for session starts and task changes. */
function TaskActions({
  task,
  mergedTarget,
  autoCloseFailure,
  taskSessions,
  historicalSessions,
  hasActiveSession,
  activeSessionRole,
  taskActivityState,
  pendingState,
  compact = false,
}: TaskActionsProps): ReactElement | null {
  const workflowActions = useRequiredTaskWorkflowActions();
  if (!taskHasSessionPage(task)) {
    return null;
  }

  const footer = getTaskFooter({
    task,
    taskSessions,
    historicalSessions,
    hasActiveSession,
    activeSessionRole,
    taskActivityState,
    pendingState,
    mergedTarget,
    autoCloseFailure,
  });
  if (!hasTaskFooterControls(footer)) return null;

  const { leadingActiveSession, primarySessionState: sessionTone } = footer;
  const showsSession = leadingActiveSession !== null;
  const leadingAction = taskLeadingAction({ task, footer, compact, workflowActions });

  const runAction = (action: TaskWorkflowAction): void =>
    workflowActions.runAction(task, action, {
      sessionOptionsOf: (role) => footer.sessions.find((session) => session.role === role)?.options,
    });
  return (
    <div
      className={cn(
        taskActionsContainerClassName(compact),
        footer.shortcuts.length > 0 && (compact ? "mt-0" : "pt-0"),
      )}
    >
      <TaskSessionShortcuts
        taskId={task.id}
        shortcuts={footer.shortcuts}
        compact={compact}
        onOpenSession={workflowActions.onOpenSession}
      />
      <TaskWorkflowActionGroup
        task={task}
        actions={footer.actions}
        disabledActions={footer.disabledActions}
        hideWhenEmpty
        onAction={runAction}
        onActionIntent={(action) =>
          workflowActions.onActionIntent(task.id, { kind: "workflow", action })
        }
        leadingAction={leadingAction}
        size="sm"
        expandPrimary
        compactMenuTrigger
        className={taskActionsGroupClassName(compact)}
        surface="board"
        primaryClassName={taskActionsPrimaryClassName({
          compact,
          hasActiveSession: showsSession,
          sessionTone,
        })}
        menuClassName={showsSession ? SESSION_CHIP_CLASSES[sessionTone] : undefined}
      />
    </div>
  );
}
