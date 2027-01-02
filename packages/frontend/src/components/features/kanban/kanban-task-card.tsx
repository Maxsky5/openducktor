import type { TaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import {
  type TaskWorkflowAction,
  isReviewRejectedTask,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
  workflowRoleLabel,
} from "@openducktor/workflows";
import type { AgentSessionRecord, KanbanTaskCardView } from "@openducktor/contracts";
import { GitMerge, PlayCircle } from "lucide-react";
import { memo, type ReactElement } from "react";
import type {
  KanbanTaskActivityState,
  KanbanTaskSession,
} from "@openducktor/frontend-core/tasks/board/kanban-task-activity";
import { ReviewRejectedBadge } from "@/components/features/kanban/review-rejected-badge";
import {
  getTaskFooter,
  hasTaskFooterControls,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { AGENT_SESSION_BACKGROUND_DESCRIPTION } from "@openducktor/frontend-core/lib/agent-session-activity-state";
import {
  AGENT_SESSION_BACKGROUND_ICON,
  AGENT_SESSION_BACKGROUND_TEXT_CLASS,
} from "@/lib/agent-session-background-styles";
import { sameItems } from "@openducktor/frontend-core/lib/same-items";
import { cn } from "@/lib/utils";
import { CompactTaskHeader, TaskCardHeader } from "./task-card-header";
import { CompactTaskContext, TaskRunnerAndLabels } from "./task-card-context";
import { coreTaskActionIcon, coreTaskActionPrimaryVariant } from "./task-action-ui";
import { WORKFLOW_ICONS } from "@/lib/agent-role-presentation";

/** The icon of a link to a role session, as the Open buttons of the built-in workflow show it. */
const OpenSessionIcon = WORKFLOW_ICONS.open;

/** The workflow actions that a card runs. */
export type KanbanCardActions = Pick<
  TaskWorkflowActions,
  "runAction" | "onOpenSession" | "onConfirmTaskAction"
>;

type CardProps = {
  /** Keep the same object between renders, because a card with new actions renders again. */
  actions: KanbanCardActions;
  task: TaskCard;
  taskCardView?: KanbanTaskCardView;
  taskSessions?: KanbanTaskSession[] | undefined;
  historicalSessions?: AgentSessionRecord[] | undefined;
  activeSessionRole?: AgentRole | undefined;
  taskActivityState: KanbanTaskActivityState;
  pendingState?: WorkflowPendingState | undefined;
  onOpenDetails: (taskId: string) => void;
  /** The target that the task branch is merged into. The card then proposes Close Task. */
  mergedTarget?: string | undefined;
  /** Why the pull request sync could not close the task. The card offers details and Close Task. */
  autoCloseFailure?: string | undefined;
  /** The runner of the task, when the host has more than one. */
  runnerName?: string | undefined;
};

export const KanbanTaskCard = memo(function KanbanTaskCard({
  task,
  taskCardView = "normal",
  taskSessions = [],
  historicalSessions = [],
  activeSessionRole,
  taskActivityState,
  pendingState,
  onOpenDetails,
  mergedTarget,
  autoCloseFailure,
  runnerName,
  actions,
}: CardProps): ReactElement {
  const cardTone = kanbanCardSessionTone(taskActivityState, taskSessions);
  const cardActivityClassName = cardTone ? CARD_ACTIVITY_CLASSES[cardTone] : undefined;
  const isCompact = taskCardView === "compact";

  const context = { task, runnerName, onOpenDetails };
  const header = { task, taskSessions, autoCloseFailure, onOpenDetails };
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
          <CompactTaskHeader {...header} />
        ) : (
          <>
            <TaskCardHeader {...header} />
            <NormalTaskIdentity task={task} onOpenDetails={onOpenDetails} />
          </>
        )}
        <div
          className={cn("flex flex-col empty:hidden", isCompact ? "mt-1 gap-1" : "mt-2 gap-1.5")}
        >
          <TaskVerdicts task={task} mergedTarget={mergedTarget} />
          {isCompact ? <CompactTaskContext {...context} /> : <TaskRunnerAndLabels {...context} />}
        </div>
        <TaskActions
          actions={actions}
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

const sameItemsBy = <Item,>(
  left: readonly Item[],
  right: readonly Item[],
  isSame: (left: Item, right: Item) => boolean,
): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every((item, index) => {
      const other = right[index];
      return other !== undefined && isSame(item, other);
    }));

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
  left.runnerId === right.runnerId &&
  left.pendingRunnerId === right.pendingRunnerId &&
  left.startUnconfirmed === right.startUnconfirmed &&
  left.updatedAt === right.updatedAt &&
  left.title === right.title &&
  left.status === right.status &&
  left.issueType === right.issueType &&
  left.workflow.id === right.workflow.id &&
  left.workflow.revision === right.workflow.revision &&
  left.taskWorkflow === right.taskWorkflow &&
  left.sharedState.id === right.sharedState.id &&
  sameItemsBy(
    left.workflowSteps,
    right.workflowSteps,
    (step, other) =>
      other.id === step.id &&
      other.available === step.available &&
      other.completed === step.completed &&
      other.required === step.required,
  ) &&
  sameArtifactStates(left.artifactSummary, right.artifactSummary) &&
  left.sourceIssue?.number === right.sourceIssue?.number &&
  left.sourceIssue?.url === right.sourceIssue?.url &&
  left.priority === right.priority &&
  sameItems(left.labels, right.labels) &&
  left.pullRequest?.number === right.pullRequest?.number &&
  left.pullRequest?.url === right.pullRequest?.url &&
  left.pullRequest?.state === right.pullRequest?.state &&
  sameItems(left.availableActions, right.availableActions);

const sameHistory = (left: AgentSessionRecord, right: AgentSessionRecord): boolean =>
  agentSessionIdentityKey(left) === agentSessionIdentityKey(right) &&
  left.role === right.role &&
  left.startedAt === right.startedAt;

const sameTaskSession = (left: KanbanTaskSession, right: KanbanTaskSession): boolean =>
  agentSessionIdentityKey(left) === agentSessionIdentityKey(right) &&
  left.role === right.role &&
  left.startedAt === right.startedAt &&
  left.activityState === right.activityState &&
  left.waitingOnBackground === right.waitingOnBackground &&
  left.statusUnavailableReason === right.statusUnavailableReason;

function sameProps(previous: CardProps, next: CardProps): boolean {
  return (
    sameTask(previous.task, next.task) &&
    sameItemsBy(previous.taskSessions ?? [], next.taskSessions ?? [], sameTaskSession) &&
    sameItemsBy(previous.historicalSessions ?? [], next.historicalSessions ?? [], sameHistory) &&
    previous.activeSessionRole === next.activeSessionRole &&
    previous.taskActivityState === next.taskActivityState &&
    previous.taskCardView === next.taskCardView &&
    previous.pendingState?.isSessionStarting === next.pendingState?.isSessionStarting &&
    previous.pendingState?.approvingTaskId === next.pendingState?.approvingTaskId &&
    previous.pendingState?.requestingChangesTaskId === next.pendingState?.requestingChangesTaskId &&
    previous.onOpenDetails === next.onOpenDetails &&
    previous.mergedTarget === next.mergedTarget &&
    previous.autoCloseFailure === next.autoCloseFailure &&
    previous.runnerName === next.runnerName &&
    previous.actions === next.actions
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
      className="block w-full rounded-md text-left outline-none after:absolute after:-inset-px after:z-1 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
      onClick={() => onOpenDetails(task.id)}
    >
      <span className="line-clamp-2 break-words text-sm font-semibold leading-tight text-foreground">
        {task.title}
      </span>
    </button>
  );
}

function TaskVerdicts({
  task,
  mergedTarget,
}: {
  task: TaskCard;
  mergedTarget: string | undefined;
}): ReactElement | null {
  if (mergedTarget === undefined && !isReviewRejectedTask(task)) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {mergedTarget !== undefined ? <MergedBadge target={mergedTarget} /> : null}
      <ReviewRejectedBadge task={task} />
    </div>
  );
}

function MergedBadge({ target }: { target: string }): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="success"
          className="h-6 gap-1.5 rounded-full border-success-border px-2.5 text-[11px] font-semibold"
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
  cn("flex flex-col", compact ? "mt-1.5 gap-1" : "mt-2.5 gap-1.5");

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

type TaskActionsProps = Omit<CardProps, "onOpenDetails" | "taskCardView" | "runnerName"> & {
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

function TaskSessionShortcuts({
  taskId,
  shortcuts,
  onOpenSession,
}: {
  taskId: string;
  shortcuts: TaskFooter["shortcuts"];
  onOpenSession: KanbanCardActions["onOpenSession"];
}): ReactElement | null {
  if (shortcuts.length === 0) return null;
  return (
    // The link height already spaces wrapped rows, so only the links in a row keep a gap.
    <div className="-ml-1 flex flex-wrap items-center gap-x-2" data-kanban-session-shortcuts>
      {shortcuts.map(({ role, label, options }) => (
        <Button
          key={role}
          type="button"
          variant="ghost"
          size="xs"
          className="gap-1 px-1 text-muted-foreground hover:text-foreground [&_svg]:size-3"
          data-kanban-control={`session:${role}`}
          aria-label={`Open ${label} session`}
          title={`Open ${label} session`}
          onClick={(event) => {
            event.stopPropagation();
            onOpenSession(taskId, role, options);
          }}
        >
          <span className="trim-text">{label}</span>
          <OpenSessionIcon className="size-3.5" />
        </Button>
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
  workflowActions: KanbanCardActions;
}): LeadingTaskAction | undefined => {
  const { leadingCoreAction, leadingActiveSession, primarySessionState: sessionTone } = footer;
  if (leadingCoreAction) {
    return {
      variant: coreTaskActionPrimaryVariant(leadingCoreAction),
      content: (
        <>
          {coreTaskActionIcon(leadingCoreAction)}
          {leadingCoreAction.label}
        </>
      ),
      onSelect: () => workflowActions.onConfirmTaskAction(task.id, leadingCoreAction.confirmation),
    };
  }
  if (!leadingActiveSession) return undefined;
  return {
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

/**
 * The session shortcuts open only resolved sessions. An Open action without a session opens its
 * step, as in the task details.
 */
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
  actions: workflowActions,
}: TaskActionsProps): ReactElement | null {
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
  if (!hasTaskFooterControls(task, footer)) return null;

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
        // The height of a link already spaces the row.
        footer.shortcuts.length > 0 && "mt-1",
      )}
    >
      <TaskSessionShortcuts
        taskId={task.id}
        shortcuts={footer.shortcuts}
        onOpenSession={workflowActions.onOpenSession}
      />
      <TaskWorkflowActionGroup
        task={task}
        actions={footer.actions}
        disabledActions={footer.disabledActions}
        onAction={runAction}
        leadingAction={leadingAction}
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
