import type { SideChat } from "@openducktor/contracts";
import { SIDE_CHAT_MENTION } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import {
  isPullRequestLaunch,
  type ResolvedTaskCard,
  workflowRoleIcon,
} from "@openducktor/workflows";
import type { AgentStudioQuickActionOption } from "@openducktor/frontend-core/sessions/start/agent-studio-quick-actions";
import { taskActionIsDestructive } from "@openducktor/frontend-core/tasks/board/task-action-presentation";
import { formatElapsedAgo } from "@openducktor/frontend-core/lib/relative-time";
import type { TaskSessionGroup } from "@/features/tasks/details/task-sessions-model";
import {
  coreTaskActionIcon,
  taskActionIcon,
} from "@/features/tasks/presentation/task-action-paint";
import type { ActionMenuItem } from "@/ui/action-menu";

export type SideChatAction = "add" | "rename" | "regenerate" | "copy" | "subagents";

export function sideChatMenuItems(
  chat: Pick<SideChat, "used" | "readOnly"> | undefined,
  parentReadOnly: boolean,
  title: { available: boolean; isPending: boolean },
  /** The detail of the Subagents item, or null when the session has no Subagents. */
  subagentsDetail: string | null,
): ActionMenuItem<SideChatAction>[] {
  if (!chat) return [];
  const items: ActionMenuItem<SideChatAction>[] = [];
  if (!("subagentId" in chat) && chat.used && !chat.readOnly && !parentReadOnly) {
    items.push({ id: "add", title: SIDE_CHAT_MENTION.label, icon: "at-sign" });
    if (title.available) {
      items.push(
        { id: "rename", title: "Rename", icon: "pencil", command: true, disabled: title.isPending },
        {
          id: "regenerate",
          title: "Regenerate name",
          icon: "sparkles",
          command: true,
          disabled: title.isPending,
        },
      );
    }
  }
  items.push({ id: "copy", title: "Copy session link", icon: "link" });
  if (subagentsDetail !== null) {
    items.push({ id: "subagents", title: "Subagents", icon: "cpu", detail: subagentsDetail });
  }
  return items;
}

/**
 * The desktop session selector as a menu: the sessions of the task in Workflow Role order, newest
 * first. Each session has the desktop name, such as "Builder #2", its start time, and its status.
 * The session on the screen has a check mark.
 */
export const sessionHistoryItems = (
  groups: readonly TaskSessionGroup[],
  currentKey: string,
  now: number,
): ActionMenuItem[] =>
  groups.flatMap((group) =>
    group.rows.map((row) => ({
      id: row.key,
      title: row.label,
      role: group.iconHint,
      detail: `${formatElapsedAgo(now - Date.parse(row.startedAt))} · ${row.statusLabel}`,
      checked: row.key === currentKey,
    })),
  );

/**
 * The desktop quick actions as menu items, primary action first. Each session action shows the
 * icon of its role, the pull request action shows the pull request icon, and a task action shows
 * its workflow icon. A disabled action tells why under its name. `taskActionsBlocked` says why no
 * task action can run now, or is null. Each action follows the command gate.
 */
export const quickActionItems = (
  options: readonly AgentStudioQuickActionOption[],
  task: ResolvedTaskCard | null,
  taskActionsBlocked: string | null,
): ActionMenuItem[] =>
  task
    ? options.map((option) => {
        const blockedReason = option.kind === "task_action" ? taskActionsBlocked : null;
        const item: ActionMenuItem = {
          id: option.id,
          title: option.label,
          disabled: option.disabled || blockedReason !== null,
          // As the desktop marker, the merged Close Task names its target.
          detail:
            blockedReason ??
            (option.kind === "task_action" && option.mergedTarget
              ? `Merged into ${option.mergedTarget}`
              : option.disabledReason),
          command: true,
        };
        if (option.kind === "task_action") {
          const { taskAction } = option;
          item.icon =
            taskAction.kind === "core"
              ? coreTaskActionIcon(taskAction.action)
              : taskActionIcon(taskAction.action, task);
          // As in the card and details menus, a destructive action shows in red.
          item.destructive =
            taskAction.kind === "core"
              ? taskAction.action.emphasis === "destructive"
              : taskActionIsDestructive(taskAction.action, task);
        } else if (isPullRequestLaunch(option.launchActionId)) {
          item.icon = "git-pull-request";
        } else item.role = workflowRoleIcon(task.taskWorkflow, option.role);
        return item;
      })
    : [];
