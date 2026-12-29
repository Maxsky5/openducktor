import { coreTaskActionShortcutId } from "@/features/shortcuts/catalogue";
import type { ShortcutActionId } from "@openducktor/contracts";
import { workflowShortcutActionId } from "@openducktor/contracts";
import {
  resolveTaskCardActions,
  type TaskWorkflowAction,
  taskActionLabel,
  type WorkflowRoleId as AgentRole,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import { ChevronDown, MoreHorizontal } from "lucide-react";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ShortcutHint, ShortcutButton } from "@/features/shortcuts/shortcut-controls";
import { useShortcutPortalOwner } from "@/features/shortcuts/shortcut-focus";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MENU_ITEM_FOCUS_CLASS_NAME } from "@/components/ui/menu-item-focus";
import { cn } from "@/lib/utils";
import {
  type TaskActionSurface,
  taskActionIcon,
  taskMenuActionVariant,
  type TaskPrimaryActionVariant,
  taskPrimaryActionVariant,
} from "./task-action-ui";

const EMPTY_EXTRA_MENU_ACTIONS: readonly ExtraTaskMenuAction[] = [];
const EMPTY_DISABLED_ACTIONS: readonly TaskWorkflowAction[] = [];

type ExtraTaskMenuAction = {
  id: string;
  label: string;
  icon: ReactElement;
  onSelect: () => void;
  variant: "ghost" | "destructiveGhost" | "warningGhost";
};

export type LeadingTaskAction = {
  content: ReactNode;
  variant: TaskPrimaryActionVariant;
  onSelect: () => void;
};

type TaskWorkflowActionGroupProps = {
  shortcutsAvailable?: boolean;
  task: TaskCard;
  onAction: (action: TaskWorkflowAction) => void;
  includeActions?: readonly TaskWorkflowAction[];
  hasActiveSession?: boolean;
  activeSessionRole?: AgentRole;
  historicalSessionRoles?: readonly AgentRole[];
  extraMenuActions?: readonly ExtraTaskMenuAction[];
  className?: string;
  primaryClassName?: string;
  /** The colors of the menu trigger, such as those of a session chip, so the split button is one. */
  menuClassName?: string | undefined;
  actions?: ReturnType<typeof resolveTaskCardActions>;
  disabledActions?: readonly TaskWorkflowAction[];
  /** A primary button that replaces the primary workflow action, such as Close Task or an active session chip. */
  leadingAction?: LeadingTaskAction | undefined;
  /** A board card or the task details. A board card shows its actions in the board look. */
  surface?: TaskActionSurface;
};

type MenuButtonVariant = "outline" | "boardAction" | "boardSecondary";

type PrimaryActionLayout = {
  variant: TaskPrimaryActionVariant;
  groupClassName: string;
  buttonClassName: string;
  menuVariant: MenuButtonVariant;
  menuClassName: string;
};

/**
 * The primary workflow action, the menu trigger, and the classes of the group. On a board card, a
 * board action, a secondary action, or a session chip joins the menu as one split button: the menu
 * takes the look of the action and the divider color that its variant sets. A destructive or
 * warning action and every action of the task details keep the menu apart. The small size of a board
 * button gives it its height.
 */
const primaryActionLayout = ({
  task,
  primary,
  leadingVariant,
  surface,
  showMenu,
  primaryClassName,
  menuClassName,
  className,
}: {
  task: TaskCard;
  primary: TaskWorkflowAction | null;
  leadingVariant: TaskPrimaryActionVariant | undefined;
  surface: TaskActionSurface;
  showMenu: boolean;
  primaryClassName: string | undefined;
  menuClassName: string | undefined;
  className: string | undefined;
}): PrimaryActionLayout => {
  const variant =
    leadingVariant ?? (primary ? taskPrimaryActionVariant(primary, task, surface) : "default");
  const joined =
    showMenu && surface === "board" && (variant === "boardAction" || variant === "boardSecondary");
  const boardMenuVariant: MenuButtonVariant =
    joined && variant === "boardAction" ? "boardAction" : "boardSecondary";
  return {
    variant,
    groupClassName: cn("flex items-center gap-2", className, joined && "gap-0"),
    buttonClassName: cn(
      surface === "board" && "min-w-0 flex-1",
      primaryClassName,
      joined && "rounded-r-none border-r-0",
    ),
    menuVariant: surface === "board" ? boardMenuVariant : "outline",
    menuClassName: cn(
      surface === "board" ? "shadow-none" : "h-9 shadow-sm",
      menuClassName,
      joined && "rounded-l-none border-l-(color:--split-divider)",
    ),
  };
};

export function TaskWorkflowActionGroup(props: TaskWorkflowActionGroupProps): ReactElement | null {
  const {
    task,
    onAction,
    extraMenuActions = EMPTY_EXTRA_MENU_ACTIONS,
    className,
    primaryClassName,
    menuClassName,
    disabledActions = EMPTY_DISABLED_ACTIONS,
    leadingAction,
    shortcutsAvailable = false,
    surface = "details",
  } = props;
  const { primaryAction, secondaryActions, allActions } = getActions(props);
  const hasWorkflowAction = allActions.length > 0 || leadingAction !== undefined;
  const hasExtraMenuAction = extraMenuActions.length > 0;
  const hasAnyAction = hasWorkflowAction || hasExtraMenuAction;
  const showMenu = secondaryActions.length > 0 || hasExtraMenuAction;

  if (!hasAnyAction) return null;

  const primary = leadingAction ? null : primaryAction;
  const isKanbanCard = surface === "board";
  const layout = primaryActionLayout({
    task,
    primary,
    leadingVariant: leadingAction?.variant,
    surface,
    showMenu,
    primaryClassName,
    menuClassName,
    className,
  });
  const buttonProps = {
    className: layout.buttonClassName,
    isKanbanCard,
    shortcutsAvailable,
  };

  return (
    <div className={layout.groupClassName}>
      {leadingAction ? (
        <PrimaryActionButton
          {...buttonProps}
          variant={layout.variant}
          onSelect={leadingAction.onSelect}
        >
          {leadingAction.content}
        </PrimaryActionButton>
      ) : null}
      {primary ? (
        <PrimaryActionButton
          {...buttonProps}
          shortcutId={workflowShortcutActionId(task.taskWorkflow.definition.id, primary)}
          title={taskActionLabel(primary, task)}
          variant={layout.variant}
          disabled={disabledActions.includes(primary)}
          onSelect={() => onAction(primary)}
        >
          {taskActionIcon(primary, task)}
          {taskActionLabel(primary, task)}
        </PrimaryActionButton>
      ) : null}

      {showMenu ? (
        <TaskWorkflowActionMenu
          shortcutsAvailable={shortcutsAvailable}
          task={task}
          onAction={onAction}
          actionItems={secondaryActions}
          extraMenuActions={extraMenuActions}
          disabledActions={new Set(disabledActions)}
          isKanbanCard={isKanbanCard}
          triggerVariant={layout.menuVariant}
          triggerClassName={layout.menuClassName}
        />
      ) : null}
    </div>
  );
}

function PrimaryActionButton({
  shortcutsAvailable,
  shortcutId,
  title,
  variant,
  className,
  isKanbanCard,
  disabled,
  onSelect,
  children,
}: {
  shortcutsAvailable: boolean;
  shortcutId?: ShortcutActionId | undefined;
  title?: string | undefined;
  variant: TaskPrimaryActionVariant;
  className: string;
  isKanbanCard: boolean;
  disabled?: boolean;
  onSelect: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <ShortcutButton
      shortcutId={shortcutsAvailable ? shortcutId : undefined}
      title={shortcutsAvailable ? title : undefined}
      type="button"
      size={isKanbanCard ? "sm" : "default"}
      variant={variant}
      className={className}
      data-kanban-control={isKanbanCard ? "primary" : undefined}
      disabled={disabled}
      onClick={(event) => {
        if (isKanbanCard) event.stopPropagation();
        onSelect();
      }}
    >
      {children}
    </ShortcutButton>
  );
}

const getActions = ({
  task,
  actions,
  includeActions,
  hasActiveSession = false,
  activeSessionRole,
  historicalSessionRoles,
}: TaskWorkflowActionGroupProps): ReturnType<typeof resolveTaskCardActions> => {
  if (actions) return actions;
  return resolveTaskCardActions(task, {
    hasActiveSession,
    surface: "details",
    include: includeActions,
    activeSessionRole,
    historicalSessionRoles,
  });
};

type TaskWorkflowActionMenuProps = Required<
  Pick<
    TaskWorkflowActionGroupProps,
    "task" | "onAction" | "extraMenuActions" | "shortcutsAvailable"
  >
> & {
  actionItems: readonly TaskWorkflowAction[];
  disabledActions: ReadonlySet<TaskWorkflowAction>;
  isKanbanCard: boolean;
  triggerVariant: MenuButtonVariant;
  triggerClassName: string;
};

function TaskWorkflowActionMenu({
  task,
  onAction,
  actionItems,
  extraMenuActions,
  disabledActions,
  isKanbanCard,
  triggerVariant,
  triggerClassName,
  shortcutsAvailable,
}: TaskWorkflowActionMenuProps): ReactElement {
  const [isMenuOpen, setMenuOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useShortcutPortalOwner(menuTriggerRef, () => setMenuOpen(false));
  const menuContentRef = useRef<HTMLDivElement>(null);

  return (
    <Popover open={isMenuOpen} onOpenChange={setMenuOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          ref={menuTriggerRef}
          onClick={isKanbanCard ? (event) => event.stopPropagation() : undefined}
          data-kanban-control={isKanbanCard ? "menu" : undefined}
          aria-label={isKanbanCard ? "Open workflow actions menu" : undefined}
          size={isKanbanCard ? "sm" : "default"}
          variant={triggerVariant}
          className={cn(isKanbanCard ? "px-2.5 shrink-0" : "px-3", triggerClassName)}
        >
          {isKanbanCard ? null : <MoreHorizontal className="size-3.5" />}
          {isKanbanCard ? null : "More"}
          <ChevronDown className="size-3.5 opacity-80" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={(element) => {
          menuContentRef.current = element;
          return menuRef(element);
        }}
        align="end"
        className="w-56 p-1.5"
        data-kanban-task-id={isKanbanCard ? task.id : undefined}
        onCloseAutoFocus={
          isKanbanCard
            ? (event) => {
                event.preventDefault();
                // An action can move focus to a dialog or another view before the menu closes.
                const activeElement = document.activeElement;
                if (
                  activeElement === document.body ||
                  menuContentRef.current?.contains(activeElement)
                ) {
                  menuTriggerRef.current?.focus();
                }
              }
            : undefined
        }
      >
        <div className="flex flex-col gap-1">
          {actionItems.map((action) => (
            <Button
              key={action}
              type="button"
              variant={taskMenuActionVariant(action, task)}
              size="sm"
              className={cn(
                "h-8 w-full justify-start border border-transparent",
                MENU_ITEM_FOCUS_CLASS_NAME,
              )}
              data-kanban-control={isKanbanCard ? "menu" : undefined}
              disabled={disabledActions.has(action)}
              onClick={(event) => {
                if (isKanbanCard) event.stopPropagation();
                onAction(action);
                setMenuOpen(false);
              }}
            >
              {taskActionIcon(action, task)}
              {taskActionLabel(action, task)}
              <ShortcutHint
                id={workflowShortcutActionId(task.taskWorkflow.definition.id, action)}
                available={shortcutsAvailable && !disabledActions.has(action)}
              />
            </Button>
          ))}
          {actionItems.length > 0 && extraMenuActions.length > 0 ? (
            <div className="my-1 border-t border-border" />
          ) : null}
          {extraMenuActions.map((action) => (
            <Button
              key={action.id}
              type="button"
              variant={action.variant}
              size="sm"
              className={cn(
                "h-8 w-full justify-start border border-transparent",
                MENU_ITEM_FOCUS_CLASS_NAME,
              )}
              onClick={() => {
                action.onSelect();
                setMenuOpen(false);
              }}
            >
              {action.icon}
              {action.label}
              <ShortcutHint id={coreMenuShortcutId(action.id)} available={shortcutsAvailable} />
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const coreMenuShortcutId = (id: string): ShortcutActionId | undefined => {
  if (id === "remove_worktree") return "task-remove-worktree";
  if (id === "delete-task") return "task-delete";
  return id === "reset_task" || id === "close_task" ? coreTaskActionShortcutId(id) : undefined;
};
