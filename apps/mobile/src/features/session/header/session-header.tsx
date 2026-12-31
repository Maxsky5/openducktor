import {
  useTransferProgress,
  phaseLabel,
  transferLabel,
} from "@openducktor/frontend-core/queries/runner-transfer";
import { RunnerName } from "@/features/runners/runner-field";
import { useRunnerIdentity } from "@openducktor/frontend-core/queries/runners";
import { isChildChat, SideChatContext } from "@openducktor/frontend-core/sessions/side-chats";
import { SessionSideChatsSheet } from "../panels/session-side-chats-sheet";
import { SessionNoticeRow } from "../session-notice-row";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { formatSessionLink, type PullRequest, type WorkspaceSession } from "@openducktor/contracts";
import {
  SESSION_PULL_REQUEST_MERGE_ACTION_LABEL,
  useSessionPullRequestMergeAction,
} from "@openducktor/frontend-core/sessions/pull-requests/session-pull-request-merge-action";
import { SessionPullRequestMergeSheet } from "./session-pull-request-merge-sheet";
import { useAgentSessionField } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { useSessionMcpCapability } from "@openducktor/frontend-core/session-mcp/session-mcp-capabilities";
import { SESSION_LINK_COPIED_MESSAGE } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";

import { useMinuteClock } from "@openducktor/frontend-core/lib/relative-time";
import {
  PULL_REQUEST_STATE_LABELS,
  pullRequestLabel,
} from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";

import { type NativeStackNavigationOptions, Stack, useRouter } from "expo-router";
import { type ReactElement, type ReactNode, use, useCallback, useMemo, useState } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { useTaskWorkspaceScope } from "@/features/tasks/details/use-task-workspace-scope";
import { pullRequestPaint } from "@/features/tasks/presentation/task-badge-paint";
import { InlineStackHeader } from "@/navigation/inline-stack-header";
import { routes, SINGLE_SHEET, switchedSessionParams } from "@/navigation/routes";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { useLinkOpener } from "@/rich-content/links/use-link-opener";
import { type ActionMenuItem, ActionMenu } from "@/ui/action-menu";
import { type IconName } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { useOpenedOnce } from "@/ui/use-opened-once";
import { useSessionSubagents } from "../panels/session-subagents-sheet";
import { type SessionTarget, useSessionRoute } from "../session-target";
import { useStartupAttemptsSelector } from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { sessionAddressOfTarget } from "../session-visible-target";
import { useSessionTask } from "../session-task-context";
import { useSessionFacts } from "../use-session-facts";
import { useSessionRuntimeInfo } from "../use-session-runtime-info";
import { quickActionItems, sessionHistoryItems } from "./session-header-menus";
import { sessionHeaderText } from "./session-header-text";
import { buildWorkViewLinks } from "./work-view-links";
import { SessionHeaderTitle } from "./session-header-title";
import { titleMaxWidth } from "./session-header-width";
import { SessionWorkflowRail } from "./session-workflow-rail";
import { useSessionTaskActions } from "./session-task-actions";
import { useTaskQuickActions } from "./use-task-quick-actions";

const TASK_DETAILS_ID = "task-details";
const COPY_TASK_ID = "copy-task-id";
const RENAME_CHAT_ID = "rename-chat";
const COPY_DIRECTORY_ID = "copy-working-directory";
const COPY_SESSION_LINK_ID = "copy-session-link";
const ARCHIVE_CHAT_ID = "archive-chat";
const PULL_REQUEST_ID = "pull-request";
const SIDE_CHATS_ID = "side-chats";
const SUBAGENTS_ID = "subagents";
const MCP_SERVERS_ID = "mcp-servers";
const PULL_REQUEST_MERGE_ID = "pull-request-merge";

/**
 * The session menu: the task details and Copy Task ID of a task session, the pull request of the
 * task, Rename, Copy Working Directory, and Archive Chat of a chat, Copy Session Link, the work
 * views, the MCP servers of the session when the host serves them, and the Subagents of the
 * session when it has some.
 */
const useSessionMenu = (
  target: SessionTarget,
  pullRequest: PullRequest | null,
  /** The detail of the Subagents item, or null when the session lists no Subagents. */
  subagentsDetail: string | null,
  sheets: {
    openSideChats: (() => void) | null;
    openSubagents: () => void;
    mcp: { notices: number; open: () => void } | null;
    /** The merge choice of a chat with a branch, with the label of its current value. */
    pullRequestMerge: { label: string; open: () => void } | null;
  },
) => {
  const { openSideChats, openSubagents, mcp, pullRequestMerge } = sheets;
  const router = useRouter();
  const { copyText } = useClipboardCopy();
  const openLink = useLinkOpener(undefined);
  const { owner, readOnly, workspace, identity, workOwner } = target;
  const taskId = owner.kind === "task" ? owner.taskId : null;
  const links = useMemo(
    () => buildWorkViewLinks(workOwner, { sessionIdentity: identity, readOnly }),
    [identity, readOnly, workOwner],
  );
  const { workspaceId } = workspace;
  const openTask = useCallback(() => {
    if (taskId) router.push(routes.task(workspaceId, taskId));
  }, [router, taskId, workspaceId]);
  const copyTaskId = useCallback(() => {
    if (!taskId) return;
    void copyText(taskId, {
      copied: "Task ID copied",
      detail: taskId,
      failed: "Could not copy task ID",
    });
  }, [copyText, taskId]);
  // An active chat has the desktop chat header actions: Rename, Copy working directory, and
  // Archive. An archived chat restores from the notice above its composer or from Archived Chats.
  const chatId =
    owner.kind === "chat" && !readOnly && owner.record.archivedAt === null ? owner.record.id : null;
  const root = target.transferRoot ?? owner;
  const transferOwner = useMemo(() => {
    if (root.kind === "task") return { kind: "task" as const, workspaceId, taskId: root.taskId };
    if (root.kind === "chat" && root.record.archivedAt === null)
      return { kind: "workspace_session" as const, workspaceId, sessionId: root.record.id };
    return null;
  }, [root, workspaceId]);
  const { move, progress } = useTransferProgress(transferOwner);
  const { workingDirectory } = identity;
  const copyWorkingDirectory = useCallback(() => {
    void copyText(workingDirectory, {
      copied: "Working directory copied",
      detail: workingDirectory,
      failed: "Could not copy working directory",
    });
  }, [copyText, workingDirectory]);
  // Native subagents have no session link.
  const sessionLink = useMemo(() => {
    const address = readOnly ? null : sessionAddressOfTarget(target);
    return address === null ? null : formatSessionLink(address);
  }, [readOnly, target]);
  const copySessionLink = useCallback(() => {
    if (!sessionLink) return;
    void copyText(sessionLink, {
      copied: SESSION_LINK_COPIED_MESSAGE,
      failed: "Could not copy session link",
    });
  }, [copyText, sessionLink]);
  const items = useMemo(() => {
    const menu: ActionMenuItem[] = [];
    if (move && transferOwner)
      menu.push({
        id: "move",
        title: progress ? phaseLabel(progress) : transferLabel,
        icon: "arrow-right-left",
      });
    if (taskId) {
      menu.push({ id: TASK_DETAILS_ID, title: "Task Details", icon: "clipboard-list" });
      menu.push({ id: COPY_TASK_ID, title: "Copy Task ID", icon: "copy" });
    }
    // The desktop session header links the pull request of the task.
    if (pullRequest) {
      menu.push({
        id: PULL_REQUEST_ID,
        title: pullRequestLabel(pullRequest),
        detail: PULL_REQUEST_STATE_LABELS[pullRequest.state],
        icon: pullRequestPaint(pullRequest).icon,
      });
    }
    if (pullRequestMerge) {
      menu.push({
        id: PULL_REQUEST_MERGE_ID,
        title: SESSION_PULL_REQUEST_MERGE_ACTION_LABEL,
        detail: pullRequestMerge.label,
        icon: "git-merge",
      });
    }
    if (chatId) {
      menu.push({ id: RENAME_CHAT_ID, title: "Rename", icon: "pencil", command: true });
      menu.push({ id: COPY_DIRECTORY_ID, title: "Copy Working Directory", icon: "copy" });
    }
    if (sessionLink) {
      menu.push({ id: COPY_SESSION_LINK_ID, title: "Copy Session Link", icon: "link" });
    }
    for (const link of links) menu.push({ id: link.key, title: link.label, icon: link.icon });
    if (mcp) {
      menu.push({
        id: MCP_SERVERS_ID,
        title: "MCP Servers",
        icon: "cable",
        detail: mcp.notices > 0 ? mcpNoticeDetail(mcp.notices) : undefined,
      });
    }
    if (openSideChats)
      menu.push({ id: SIDE_CHATS_ID, title: "Side chats", icon: "messages-square" });
    if (subagentsDetail !== null) {
      menu.push({ id: SUBAGENTS_ID, title: "Subagents", icon: "cpu", detail: subagentsDetail });
    }
    if (chatId) {
      menu.push({ id: ARCHIVE_CHAT_ID, title: "Archive Session", icon: "archive", command: true });
    }
    return menu;
  }, [
    move,
    transferOwner,
    progress,
    chatId,
    links,
    mcp,
    openSideChats,
    pullRequest,
    pullRequestMerge,
    sessionLink,
    subagentsDetail,
    taskId,
  ]);
  const select = useCallback(
    (id: string) => {
      if (id === "move") {
        if (transferOwner) move?.(transferOwner);
        return;
      }
      if (id === TASK_DETAILS_ID) {
        openTask();
        return;
      }
      if (id === COPY_TASK_ID) {
        copyTaskId();
        return;
      }
      if (id === COPY_DIRECTORY_ID) {
        copyWorkingDirectory();
        return;
      }
      if (id === COPY_SESSION_LINK_ID) {
        copySessionLink();
        return;
      }
      if (id === SIDE_CHATS_ID) {
        openSideChats?.();
        return;
      }
      if (id === SUBAGENTS_ID) {
        openSubagents();
        return;
      }
      if (id === MCP_SERVERS_ID) {
        mcp?.open();
        return;
      }
      if (id === PULL_REQUEST_ID && pullRequest) {
        openLink(pullRequest.url);
        return;
      }
      if (id === PULL_REQUEST_MERGE_ID) {
        pullRequestMerge?.open();
        return;
      }
      if (chatId && id === RENAME_CHAT_ID) {
        router.push(routes.renameChat(workspaceId, chatId));
        return;
      }
      if (chatId && id === ARCHIVE_CHAT_ID) {
        router.push(routes.archiveChat(workspaceId, chatId));
        return;
      }
      const link = links.find((entry) => entry.key === id);
      if (link) router.push(link.route);
    },
    [
      move,
      transferOwner,
      chatId,
      copySessionLink,
      copyTaskId,
      copyWorkingDirectory,
      links,
      mcp,
      openLink,
      openSideChats,
      openSubagents,
      openTask,
      pullRequest,
      pullRequestMerge,
      router,
      workspaceId,
    ],
  );
  return {
    items,
    select,
    transferPhase: progress ? phaseLabel(progress) : null,
    openTask: taskId ? openTask : undefined,
  };
};

/**
 * The session selector and the quick actions of the desktop session header, for the task of a
 * task session. Without a task, both menus are empty.
 */
const useTaskSessionMenus = ({
  target,
  taskId,
  task,
}: {
  target: SessionTarget;
  /** The task of a task session that is not read-only, or null. */
  taskId: string | null;
  /** The loaded task of `taskId`, or null. */
  task: TaskCard | null;
}) => {
  const router = useRouter();
  const { identity } = target;
  const { workspaceId } = target.workspace;
  const { groups, summaries } = useSessionTask();
  const now = useMinuteClock();
  const currentKey = agentSessionIdentityKey(identity);
  const historyItems = useMemo(
    () => sessionHistoryItems(groups, currentKey, now),
    [currentKey, groups, now],
  );
  const openHistorySession = useCallback(
    (key: string) => {
      if (key === currentKey) return;
      const row = groups.flatMap((group) => group.rows).find((entry) => entry.key === key);
      if (row)
        router.setParams({
          ...switchedSessionParams(workspaceId, row.identity),
          pinSession: row.historical ? "1" : undefined,
        });
    },
    [currentKey, groups, router, workspaceId],
  );
  const quickActions = useTaskQuickActions({
    workspaceId,
    task,
    summaries,
  });
  // A task action runs in the selected workspace, which follows the session after its slide.
  const { blockedReason } = useTaskWorkspaceScope(workspaceId, { selectOnFocus: false });
  const quickItems = useMemo(
    () => quickActionItems(quickActions, task, blockedReason),
    [blockedReason, quickActions, task],
  );
  const { runTaskAction, confirmations } = useSessionTaskActions(target.workspace, task);
  const runQuickAction = useCallback(
    (id: string) => {
      const option = quickActions.find((entry) => entry.id === id);
      if (!option || option.disabled || !taskId || !task) return;
      // Approve Task opens the approval. Close Task for a merged branch opens its confirmation.
      if (option.kind === "task_action") {
        if (blockedReason) return;
        const { taskAction } = option;
        runTaskAction((actions) => {
          if (taskAction.kind === "core") {
            actions.confirm(task, taskAction.action.confirmation);
            return;
          }
          actions.runAction(task, taskAction.action, (role) => {
            const row = groups.find((group) => group.role === role)?.rows[0];
            return row ? { session: row.identity } : undefined;
          });
        });
        return;
      }
      // Apply Human Changes first asks for the feedback, as the desktop quick action does.
      router.push(
        option.requiresHumanFeedback
          ? routes.requestChanges(workspaceId, taskId, {
              kind: "launch",
              launchActionId: option.launchActionId,
            })
          : routes.quickAction(workspaceId, taskId, option.launchActionId),
        SINGLE_SHEET,
      );
    },
    [blockedReason, quickActions, router, taskId, workspaceId, task, runTaskAction, groups],
  );
  return {
    historyItems,
    openHistorySession,
    quickItems,
    runQuickAction,
    confirmations,
  };
};

function useSessionHeaderMenu(target: SessionTarget, pullRequest: PullRequest | null) {
  const { identity, workspace, readOnly, owner } = target;
  // A Subagent session only shows its own activity, so it lists no Subagents.
  const subagents = useSessionSubagents(!readOnly);
  const mcpSupported = useSessionMcpCapability();
  const mcpNotices = useAgentSessionField(identity, "mcpNotices");
  const router = useRouter();
  const openMcp = useCallback(
    () => router.push(routes.mcpServers(workspace.workspaceId, identity)),
    [identity, router, workspace.workspaceId],
  );
  const mcpNoticeCount = mcpNotices?.length ?? 0;
  const mcp = useMemo(
    () => (mcpSupported ? { notices: mcpNoticeCount, open: openMcp } : null),
    [mcpNoticeCount, mcpSupported, openMcp],
  );
  const scope = use(SideChatContext);
  const sideChats = scope && !isChildChat(scope) && scope.supported && !readOnly ? scope : null;
  const [sideChatsOpen, setSideChatsOpen] = useState(false);
  const openSideChats = () => setSideChatsOpen(true);
  const sideChatsMounted = useOpenedOnce(sideChatsOpen);
  const chat = owner.kind === "chat" && !readOnly ? owner.record : null;
  const { pullRequestMerge, mergeSheet } = useChatPullRequestMergeMenu(workspace.workspaceId, chat);
  const sheets = {
    openSubagents: subagents.openSheet,
    mcp,
    openSideChats: sideChats ? openSideChats : null,
    pullRequestMerge,
  };
  const menu = useSessionMenu(target, pullRequest, subagents.menuDetail, sheets);
  const panels = (
    <>
      {sideChats?.starting ? (
        <SessionNoticeRow tone="info">Starting side chat…</SessionNoticeRow>
      ) : null}
      {sideChats && sideChatsMounted ? (
        <SessionSideChatsSheet
          visible={sideChatsOpen}
          chats={sideChats}
          onClose={() => setSideChatsOpen(false)}
        />
      ) : null}
      {mergeSheet}
      {subagents.sheet}
    </>
  );
  return { menu: { ...menu, onOpenChange: subagents.onMenuOpenChange }, panels };
}

/**
 * The desktop session page header in the navigation bar. The title of a task session opens the
 * task details, as the desktop title button. A task session has the desktop session selector and
 * quick actions as two menus, and on a phone in portrait the desktop workflow rail under the bar,
 * which shows the role and the state of each session. The composer shows the model and the context
 * use; the runtime status shows above the composer.
 */
export function SessionHeader({
  showsRail,
  hidden,
  children,
}: {
  hidden: boolean;
  /** False when the side panel of a low or wide window shows the workflow rail. */
  showsRail: boolean;
  /** The alerts between the bar and the workflow rail. */
  children: ReactNode;
}): ReactElement {
  const { target, startupAttemptId } = useSessionRoute();
  const { owner, readOnly, workspace, identity } = target;
  const facts = useSessionFacts();
  const { modelCatalog } = useSessionRuntimeInfo();
  const taskId = owner.kind === "task" ? owner.taskId : null;
  const { task } = useSessionTask();
  const { width } = useWindowDimensions();
  const startupTitle = useStartupAttemptsSelector(
    useCallback(
      (attempts) => attempts.find(({ id }) => id === startupAttemptId)?.label ?? null,
      [startupAttemptId],
    ),
  );
  const { title, details, accessibilityLabel } = sessionHeaderText({
    owner,
    readOnly,
    sessionTitle: facts.title,
    taskTitle: task?.title ?? null,
    startupTitle,
    task,
    runtimeKind: identity.runtimeKind,
    selectedModel: facts.selectedModel,
    modelCatalog,
  });
  // A chat shows the pull request that the pull request sync linked from its branch.
  const pullRequest =
    owner.kind === "chat" ? (owner.record.pullRequest ?? null) : (task?.pullRequest ?? null);
  const { menu, panels } = useSessionHeaderMenu(target, pullRequest);
  // A Subagent session only shows its own activity, so it has no task menus.
  const workflowTaskId = readOnly ? null : taskId;
  const { historyItems, openHistorySession, quickItems, runQuickAction, confirmations } =
    useTaskSessionMenus({
      target,
      taskId: workflowTaskId,
      task: workflowTaskId ? task : null,
    });

  const actionCount = [historyItems, quickItems, menu.items].filter(
    (items) => items.length > 0,
  ).length;
  const maxWidth = titleMaxWidth(width, actionCount);
  const openTask = menu.openTask;
  const runnerId = identity.runnerId;
  const menuTitle = details.join(" · ");
  const menuItems = menu.items;
  const selectMenuItem = menu.select;
  const onMenuOpenChange = menu.onOpenChange;
  const headerTitle = useCallback(
    () => (
      <SessionHeaderTitle
        title={title}
        maxWidth={maxWidth}
        accessibilityLabel={accessibilityLabel}
        linked={openTask !== undefined}
        onPress={openTask}
      />
    ),
    [accessibilityLabel, maxWidth, openTask, title],
  );
  const headerRight = useCallback(
    () => (
      <View style={styles.actions}>
        {historyItems.length > 0 ? (
          <HeaderMenu
            title="Task Sessions"
            icon="history"
            label="Task sessions"
            items={historyItems}
            onSelect={openHistorySession}
          />
        ) : null}
        {quickItems.length > 0 ? (
          <HeaderMenu
            title="Quick Actions"
            icon="zap"
            label="Quick actions"
            items={quickItems}
            onSelect={runQuickAction}
          />
        ) : null}
        {menuItems.length > 0 ? (
          <SessionActionsMenu
            runnerId={runnerId}
            title={menuTitle}
            items={menuItems}
            onSelect={selectMenuItem}
            onOpenChange={onMenuOpenChange}
          />
        ) : null}
      </View>
    ),
    [
      historyItems,
      menuItems,
      menuTitle,
      onMenuOpenChange,
      runnerId,
      openHistorySession,
      quickItems,
      runQuickAction,
      selectMenuItem,
    ],
  );
  // Expo merges options on this route. Restore the native button and swipe on return.
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({ title, headerLeft: () => null, headerTitle, headerRight, gestureEnabled: true }),
    [headerRight, headerTitle, title],
  );

  return (
    <>
      {Platform.OS === "android" ? (
        <InlineStackHeader title={headerTitle()} right={headerRight()} />
      ) : hidden ? null : (
        <Stack.Screen options={options} />
      )}
      {menu.transferPhase && <SessionNoticeRow tone="info">{menu.transferPhase}</SessionNoticeRow>}
      {children}
      {confirmations}
      {panels}
      {showsRail && owner.kind === "task" && !readOnly ? (
        <SessionWorkflowRail
          workspaceId={workspace.workspaceId}
          role={owner.role}
          orientation="row"
        />
      ) : null}
    </>
  );
}

/** The merge choice item of the menu of a chat with a branch, and the sheet that it opens. */
function useChatPullRequestMergeMenu(workspaceId: string, chat: WorkspaceSession | null) {
  const control = useSessionPullRequestMergeAction(workspaceId, chat);
  const [open, setOpen] = useState(false);
  const mounted = useOpenedOnce(open);
  if (!control) return { pullRequestMerge: null, mergeSheet: null };
  return {
    pullRequestMerge: {
      label: control.selected.label,
      open: () => setOpen(true),
    },
    mergeSheet: mounted ? (
      <SessionPullRequestMergeSheet
        visible={open}
        control={control}
        onClose={() => setOpen(false)}
      />
    ) : null,
  };
}

/** The detail of the MCP Servers item: how many notices the servers have. */
const mcpNoticeDetail = (count: number): string => (count === 1 ? "1 notice" : `${count} notices`);

/** One header button that opens a menu, such as the task sessions. */
function HeaderMenu({
  title,
  icon,
  label,
  items,
  onSelect,
}: {
  title: string;
  icon: IconName;
  label: string;
  items: readonly ActionMenuItem[];
  onSelect: (id: string) => void;
}): ReactElement {
  return (
    <ActionMenu title={title} items={items} onSelect={onSelect}>
      <IconButton icon={icon} accessibilityLabel={label} onPress={() => {}} />
    </ActionMenu>
  );
}

function SessionActionsMenu({
  runnerId,
  title,
  items,
  onSelect,
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void;
  runnerId: string;
  title: string;
  items: readonly ActionMenuItem[];
  onSelect: (id: string) => void;
}): ReactElement {
  const runner = useRunnerIdentity(runnerId);
  return (
    <ActionMenu
      title={title}
      titleDetail={runner ? <RunnerName identity={runner} expanded /> : undefined}
      items={items}
      onSelect={onSelect}
      onOpenChange={onOpenChange}
    >
      <IconButton icon="more" accessibilityLabel="Session actions" onPress={() => {}} />
    </ActionMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", alignItems: "center", gap: theme.space.sm },
}));
