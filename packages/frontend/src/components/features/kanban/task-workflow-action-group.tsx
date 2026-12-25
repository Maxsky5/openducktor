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
import { type ComponentProps, type ReactElement, type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ShortcutHint, ShortcutButton } from "@/features/shortcuts/shortcut-controls";
import { useShortcutPortalOwner } from "@/features/shortcuts/shortcut-focus";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MENU_ITEM_FOCUS_CLASS_NAME } from "@/components/ui/menu-item-focus";
import { useActionIntent } from "@/lib/use-action-intent";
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
  /** Runs before a click, to start the reads of the dialog that the action opens. */
  onIntent?: (() => void) | undefined;
  variant?: "ghost" | "destructiveGhost" | "warningGhost";
  disabled?: boolean;
};

export type LeadingTaskAction = {
  title: string;
  content: ReactNode;
  variant: TaskPrimaryActionVariant;
  shortcutId?: ShortcutActionId | undefined;
  onSelect: () => void;
  onIntent?: (() => void) | undefined;
};

type TaskWorkflowActionGroupProps = {
  shortcutsAvailable?: boolean;
  task: TaskCard;
  onAction: (action: TaskWorkflowAction) => void;
  /** Runs before a click on a workflow action, also when the menu with the action opens. */
  onActionIntent?: ((action: TaskWorkflowAction) => void) | undefined;
  includeActions?: readonly TaskWorkflowAction[];
  hasActiveSession?: boolean;
  activeSessionRole?: AgentRole;
  historicalSessionRoles?: readonly AgentRole[];
  extraMenuActions?: readonly ExtraTaskMenuAction[];
  menuAlign?: "start" | "center" | "end";
  className?: string;
  primaryClassName?: string;
  /** The colors of the menu trigger, such as those of a session chip, so the split button is one. */
  menuClassName?: string | undefined;
  size?: "default" | "sm";
  expandPrimary?: boolean;
  compactMenuTrigger?: boolean;
  emptyLabel?: string;
  hideWhenEmpty?: boolean;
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
 * takes the look of the action and the divider color that its variant sets. A destructive action
 * and every action of the task details keep the menu apart. Size `sm` gives every board button its
 * height.
 */
const primaryActionLayout = ({
  task,
  primary,
  leadingVariant,
  surface,
  showMenu,
  expandPrimary,
  primaryClassName,
  menuClassName,
  className,
}: {
  task: TaskCard;
  primary: TaskWorkflowAction | null;
  leadingVariant: TaskPrimaryActionVariant | undefined;
  surface: TaskActionSurface;
  showMenu: boolean;
  expandPrimary: boolean;
  primaryClassName: string | undefined;
  menuClassName: string | undefined;
  className: string | undefined;
}): PrimaryActionLayout => {
  const variant =
    leadingVariant ?? (primary ? taskPrimaryActionVariant(primary, task, surface) : "default");
  // On a board card, a board action and a session chip form one split button with their menu. A
  // destructive or warning action keeps its menu apart.
  const joined =
    showMenu && surface === "board" && (variant === "boardAction" || variant === "boardSecondary");
  const boardMenuVariant: MenuButtonVariant =
    joined && variant === "boardAction" ? "boardAction" : "boardSecondary";
  return {
    variant,
    groupClassName: cn("flex items-center gap-2", className, joined && "gap-0"),
    buttonClassName: cn(
      expandPrimary && "min-w-0 flex-1",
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
    onActionIntent,
    extraMenuActions = EMPTY_EXTRA_MENU_ACTIONS,
    menuAlign = "end",
    className,
    primaryClassName,
    menuClassName,
    size = "default",
    expandPrimary = false,
    compactMenuTrigger = false,
    emptyLabel = "No workflow action",
    hideWhenEmpty = false,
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

  if (!hasAnyAction) {
    return hideWhenEmpty ? null : (
      <EmptyActionGroup size={size} className={className} label={emptyLabel} />
    );
  }

  const primary = leadingAction ? null : primaryAction;
  const isKanbanCard = surface === "board";
  const layout = primaryActionLayout({
    task,
    primary,
    leadingVariant: leadingAction?.variant,
    surface,
    showMenu,
    expandPrimary,
    primaryClassName,
    menuClassName,
    className,
  });
  const buttonProps = {
    size,
    className: layout.buttonClassName,
    isKanbanCard,
    shortcutsAvailable,
  };

  return (
    <div className={layout.groupClassName}>
      {leadingAction ? (
        <PrimaryActionButton
          {...buttonProps}
          shortcutId={leadingAction.shortcutId}
          title={leadingAction.title}
          variant={layout.variant}
          onSelect={leadingAction.onSelect}
          onIntent={leadingAction.onIntent}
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
          onIntent={onActionIntent && (() => onActionIntent(primary))}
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
          onActionIntent={onActionIntent}
          actionItems={secondaryActions}
          extraMenuActions={extraMenuActions}
          disabledActions={new Set(disabledActions)}
          isKanbanCard={isKanbanCard}
          triggerVariant={layout.menuVariant}
          triggerClassName={layout.menuClassName}
          menuAlign={menuAlign}
          size={size}
          expandPrimary={expandPrimary}
          compactMenuTrigger={compactMenuTrigger}
        />
      ) : null}
    </div>
  );
}

/** The disabled button of a group without an action. */
function EmptyActionGroup({
  size,
  className,
  label,
}: {
  size: "default" | "sm";
  className: string | undefined;
  label: string;
}): ReactElement {
  return (
    <Button
      type="button"
      size={size}
      variant="outline"
      className={cn("w-full", className)}
      disabled
    >
      {label}
    </Button>
  );
}

function PrimaryActionButton({
  shortcutsAvailable,
  shortcutId,
  title,
  size,
  variant,
  className,
  isKanbanCard,
  disabled,
  onSelect,
  onIntent,
  children,
}: {
  shortcutsAvailable: boolean;
  shortcutId: ShortcutActionId | undefined;
  title: string | undefined;
  size: "default" | "sm";
  variant: TaskPrimaryActionVariant;
  className: string;
  isKanbanCard: boolean;
  disabled?: boolean;
  onSelect: () => void;
  onIntent: (() => void) | undefined;
  children: ReactNode;
}): ReactElement {
  const intentHandlers = useActionIntent(onIntent);
  return (
    <ShortcutButton
      {...intentHandlers}
      shortcutId={shortcutsAvailable ? shortcutId : undefined}
      title={shortcutsAvailable ? title : undefined}
      type="button"
      size={size}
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
    | "task"
    | "onAction"
    | "extraMenuActions"
    | "menuAlign"
    | "size"
    | "expandPrimary"
    | "compactMenuTrigger"
    | "shortcutsAvailable"
  >
> &
  Pick<TaskWorkflowActionGroupProps, "onActionIntent"> & {
    actionItems: readonly TaskWorkflowAction[];
    disabledActions: ReadonlySet<TaskWorkflowAction>;
    isKanbanCard: boolean;
    triggerVariant: MenuButtonVariant;
    triggerClassName: string;
  };

function TaskWorkflowActionMenu({
  task,
  onAction,
  onActionIntent,
  actionItems,
  extraMenuActions,
  disabledActions,
  isKanbanCard,
  triggerVariant,
  triggerClassName,
  menuAlign,
  size,
  expandPrimary,
  compactMenuTrigger,
  shortcutsAvailable,
}: TaskWorkflowActionMenuProps): ReactElement {
  const [isMenuOpen, setMenuOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useShortcutPortalOwner(menuTriggerRef, () => setMenuOpen(false));
  const menuContentRef = useRef<HTMLDivElement>(null);
  const handleOpenChange = (open: boolean): void => {
    setMenuOpen(open);
    if (!open) return;
    for (const action of actionItems) if (!disabledActions.has(action)) onActionIntent?.(action);
    for (const action of extraMenuActions) if (!action.disabled) action.onIntent?.();
  };

  return (
    <Popover open={isMenuOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          ref={menuTriggerRef}
          onClick={isKanbanCard ? (event) => event.stopPropagation() : undefined}
          data-kanban-control={isKanbanCard ? "menu" : undefined}
          aria-label={compactMenuTrigger ? "Open workflow actions menu" : undefined}
          size={size}
          variant={triggerVariant}
          className={cn(
            compactMenuTrigger ? "px-2.5" : "px-3",
            expandPrimary ? "shrink-0" : "",
            triggerClassName,
          )}
        >
          {compactMenuTrigger ? null : <MoreHorizontal className="size-3.5" />}
          {!compactMenuTrigger ? "More" : null}
          <ChevronDown className="size-3.5 opacity-80" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={(element) => {
          menuContentRef.current = element;
          return menuRef(element);
        }}
        align={menuAlign}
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
            <MenuActionButton
              key={action}
              variant={taskMenuActionVariant(action, task)}
              onIntent={onActionIntent && (() => onActionIntent(action))}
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
            </MenuActionButton>
          ))}
          {actionItems.length > 0 && extraMenuActions.length > 0 ? (
            <div className="my-1 border-t border-border" />
          ) : null}
          {extraMenuActions.map((action) => (
            <MenuActionButton
              key={action.id}
              variant={action.variant ?? "ghost"}
              onIntent={action.onIntent}
              disabled={action.disabled}
              onClick={() => {
                action.onSelect();
                setMenuOpen(false);
              }}
            >
              {action.icon}
              {action.label}
              <ShortcutHint
                id={coreMenuShortcutId(action.id)}
                available={shortcutsAvailable && !action.disabled}
              />
            </MenuActionButton>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function MenuActionButton({
  onIntent,
  ...props
}: ComponentProps<typeof Button> & { onIntent: (() => void) | undefined }): ReactElement {
  const intentHandlers = useActionIntent(onIntent);
  return (
    <Button
      {...intentHandlers}
      {...props}
      type="button"
      size="sm"
      className={cn(
        "h-8 w-full justify-start border border-transparent",
        MENU_ITEM_FOCUS_CLASS_NAME,
      )}
    />
  );
}

const coreMenuShortcutId = (id: string): ShortcutActionId | undefined => {
  if (id === "remove_worktree") return "task-remove-worktree";
  if (id === "delete-task") return "task-delete";
  return id === "reset_task" || id === "close_task" ? coreTaskActionShortcutId(id) : undefined;
};
