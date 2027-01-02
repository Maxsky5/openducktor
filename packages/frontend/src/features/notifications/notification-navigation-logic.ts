import type {
  AgentSessionRecord,
  NotificationNavigationTarget,
  WorkspaceSession,
  WorkspaceRef,
} from "@openducktor/contracts";
import {
  resolveAgentStudioDefaultRoleForTask,
  type ResolvedTaskCard as TaskCard,
} from "@openducktor/workflows";
import {
  buildSessionNavigationHref,
  type SessionsPageKind,
} from "@/features/session-navigation/sessions-route";
import { findWorkspaceSessionByIdentity } from "@openducktor/frontend-core/queries/agent-session-association";
import {
  matchesAgentSessionIdentity,
  toAgentSessionIdentity,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { routinePath } from "@/features/routines/routine-routes";
import { buildKanbanTaskHref } from "@/pages/kanban/kanban-task-link";

export const ATTENTION_KIND_QUERY_KEY = "attention";
export const ATTENTION_ID_QUERY_KEY = "attentionId";

export const addNotificationAttention = (
  href: string,
  target: Extract<NotificationNavigationTarget, { type: "pending_input" | "session_error" }>,
): string => {
  const [path, query = ""] = href.split("?");
  const search = new URLSearchParams(query);
  search.set(
    ATTENTION_KIND_QUERY_KEY,
    target.type === "session_error" ? "error" : target.inputKind,
  );
  search.set(
    ATTENTION_ID_QUERY_KEY,
    target.type === "session_error" ? target.errorId : target.requestId,
  );
  return `${path}?${search.toString()}`;
};

export type NotificationNavigationDependencies<Workspace extends { workspaceId: string }> = {
  activeWorkspaceId: string | null;
  workspaces: readonly Workspace[];
  selectWorkspace: (workspaceId: string) => Promise<void>;
  loadTasks: (workspace: WorkspaceRef) => Promise<TaskCard[]>;
  loadTaskSessions: (workspace: WorkspaceRef, taskId: string) => Promise<AgentSessionRecord[]>;
  loadWorkspaceSessions: (workspaceId: string, archived?: boolean) => Promise<WorkspaceSession[]>;
  navigate: (href: string, options?: { state?: unknown }) => void;
  /** Opens Archived sessions of the selected workspace on one session. */
  openArchivedSession: (workspace: Workspace, sessionId: string) => void;
  reportStale: (message: string) => void;
  openSettings(): void;
  /** Opens the Processes view, or gives the reason why it cannot open. */
  openProcesses(): string | null;
  beforeNavigate?: (selectWorkspace: () => Promise<void>) => Promise<boolean>;
};

export const navigateToNotificationTarget = async <Workspace extends { workspaceId: string }>(
  target: NotificationNavigationTarget,
  dependencies: NotificationNavigationDependencies<Workspace>,
): Promise<void> => {
  if (target.type === "notification_settings") {
    dependencies.openSettings();
    return;
  }
  if (target.type === "processes") {
    const reason = dependencies.openProcesses();
    if (reason !== null) dependencies.reportStale(reason);
    return;
  }
  const workspace = dependencies.workspaces.find(
    (entry) => entry.workspaceId === target.workspaceId,
  );
  if (!workspace) {
    dependencies.reportStale("The repository is not loaded in OpenDucktor.");
    return;
  }

  const selectWorkspace = () =>
    dependencies.activeWorkspaceId === workspace.workspaceId
      ? Promise.resolve()
      : dependencies.selectWorkspace(workspace.workspaceId);
  const workspaceSelection = dependencies.beforeNavigate ? null : selectWorkspace();
  /** False when the user keeps the current content, so nothing opens. */
  const open = async (href?: string, options?: { state?: unknown }): Promise<boolean> => {
    if (dependencies.beforeNavigate) {
      if (!(await dependencies.beforeNavigate(selectWorkspace))) return false;
    } else await workspaceSelection;
    if (href) {
      if (options) dependencies.navigate(href, options);
      else dependencies.navigate(href);
    }
    return true;
  };

  if (target.type === "archived_workspace_session") {
    if (await open()) dependencies.openArchivedSession(workspace, target.sessionId);
    return;
  }

  if (target.type === "routine") {
    const { sessionId, routineId } = target;
    const { workspaceId } = workspace;
    if (sessionId !== undefined) {
      const [active, archived] = await Promise.all([
        dependencies.loadWorkspaceSessions(workspaceId),
        dependencies.loadWorkspaceSessions(workspaceId, true),
        workspaceSelection,
      ]);
      if (active.some(({ id }) => id === sessionId)) {
        await open(
          buildSessionNavigationHref({ kind: "workspace_session", workspaceId, sessionId }),
        );
        return;
      }
      if (archived.some(({ id }) => id === sessionId)) {
        if (await open()) dependencies.openArchivedSession(workspace, sessionId);
        return;
      }
    }
    await open(routinePath({ workspaceId, routineId }));
    return;
  }

  if ("session" in target && target.taskId === undefined) {
    const [records] = await Promise.all([
      dependencies.loadWorkspaceSessions(workspace.workspaceId),
      workspaceSelection,
    ]);
    const session = findWorkspaceSessionByIdentity(records, target.session);
    if (!session || session.archivedAt !== null) {
      dependencies.reportStale("The exact Workspace Session is no longer available.");
      return;
    }
    const href = buildSessionNavigationHref({
      kind: "workspace_session",
      workspaceId: workspace.workspaceId,
      sessionId: session.id,
    });
    await open(target.type === "agent_session" ? href : addNotificationAttention(href, target), {
      state: { notificationTarget: target },
    });
    return;
  }

  const [tasks] = await Promise.all([dependencies.loadTasks(workspace), workspaceSelection]);
  const task = tasks.find((entry) => entry.id === target.taskId);
  if (!task) {
    dependencies.reportStale(`Task ${target.taskId} no longer exists in this repository.`);
    return;
  }

  if (target.type === "kanban_task") {
    await open(buildKanbanTaskHref(target.taskId));
    return;
  }

  if (target.type === "agent_studio_task") {
    await open(
      buildSessionNavigationHref({
        kind: "task",
        workspaceId: workspace.workspaceId,
        taskId: task.id,
        role: target.preferredRole ?? resolveAgentStudioDefaultRoleForTask(task),
      }),
    );
    return;
  }

  const sessions = await dependencies.loadTaskSessions(workspace, task.id);
  const session = sessions.find((entry) => matchesAgentSessionIdentity(entry, target.session));
  if (!session) {
    dependencies.reportStale("The exact Agent Session is no longer available.");
    return;
  }

  const href = buildSessionNavigationHref({
    kind: "task_session",
    workspaceId: workspace.workspaceId,
    taskId: task.id,
    role: session.role,
    identity: toAgentSessionIdentity(session),
  });
  await open(target.type === "agent_session" ? href : addNotificationAttention(href, target), {
    state: { notificationTarget: target },
  });
};

/** The Sessions content that a target opens, or null when the target opens another page. */
const notificationTargetContentKind = (
  target: Exclude<
    NotificationNavigationTarget,
    { type: "notification_settings" | "processes" | "archived_workspace_session" }
  >,
): SessionsPageKind | null => {
  if (target.type === "kanban_task") return null;
  if (target.type === "routine") return target.sessionId === undefined ? null : "workspace";
  if (target.type === "agent_studio_task") return "task";
  return target.taskId === undefined ? "workspace" : "task";
};

/**
 * Tell whether a target replaces the content on the Sessions page.
 *
 * Content asks about unsaved edits before its own selection changes, so the check before
 * navigation is only for another workspace, another content kind, or another page.
 */
export const notificationTargetReplacesContent = (
  target: NotificationNavigationTarget,
  activeWorkspaceId: string | null,
  visibleKind: SessionsPageKind | null,
): boolean => {
  if (target.type === "notification_settings" || target.type === "processes") return false;
  if (visibleKind === null) return false;
  // Archived sessions opens a dialog over the current content.
  if (target.type === "archived_workspace_session") return target.workspaceId !== activeWorkspaceId;
  return (
    target.workspaceId !== activeWorkspaceId ||
    notificationTargetContentKind(target) !== visibleKind
  );
};

export const isNotificationAttentionKind = (
  kind: string | null,
): kind is "permission" | "question" | "error" =>
  kind === "permission" || kind === "question" || kind === "error";

export const findNotificationAttentionTarget = (
  root: HTMLElement,
  kind: string,
  id: string,
): HTMLElement | null => {
  const candidates = root.querySelectorAll<HTMLElement>("[data-notification-attention-kind]");
  return (
    Array.from(candidates).find(
      (element) =>
        element.dataset.notificationAttentionKind === kind &&
        element.dataset.notificationAttentionId === id,
    ) ?? null
  );
};

export const openNotificationTarget = async <Workspace extends { workspaceId: string }>(
  target: NotificationNavigationTarget,
  dependencies: NotificationNavigationDependencies<Workspace>,
  reportFailure: (message: string) => void,
): Promise<void> => {
  try {
    await navigateToNotificationTarget(target, dependencies);
  } catch {
    reportFailure(
      "OpenDucktor could not load this notification target. Reload and open the notification again.",
    );
  }
};
