import type { WorkspaceRecord } from "@openducktor/contracts";
import type { KanbanColumnId } from "@openducktor/workflows";
import {
  type ResolvedTaskCard as TaskCardData,
  type WorkflowRoleId as AgentRole,
} from "@openducktor/workflows";
import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { type NativeStackNavigationOptions, Stack, useRouter } from "expo-router";
import { type ReactElement, useCallback, useMemo, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { MergedPullRequestNotice } from "@/features/workflow/pull-requests/merged-pull-request-notice";
import { useTaskActions } from "@/features/workflow/use-task-actions";
import { SelectedWorkspaceGate } from "@/features/workspaces/no-open-workspace";
import { WorkspaceHeaderTitle } from "@/features/workspaces/workspace-header-title";
import { HostConnectionState, useHostUnavailable } from "@/host-session/host-connection-state";
import { routes } from "@/navigation/routes";
import { useHeaderSearchOptions } from "@/navigation/stack-theme";
import { useAppTheme } from "@/theme/app-theme-context";
import { ActionMenu } from "@/ui/action-menu";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { Screen } from "@/ui/screen";
import { Icon } from "@/ui/icon";
import { EmptyState, ErrorState } from "@/ui/states";
import { Callout } from "@/ui/callout";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useAnnounce } from "@/ui/use-announce";
import { usePullRefresh } from "@/ui/use-pull-refresh";
import { useWideLayout } from "@/ui/window-metrics";
import { useRunCreateAction, useWorkspaceCreateActions } from "../create-actions";
import { TaskDetailsView } from "../details/task-details-view";
import { BoardFilterButton } from "./board-filter-button";
import { BoardHistoryNotice } from "./board-history-notice";
import { filterSummary } from "./board-filter-controls";
import { type HeaderSearch, useHeaderSearch, useHeaderSearchText } from "./header-search";
import { resolveSelectedColumnId } from "./board-columns";
import { BoardFilterSheet } from "./board-filter-sheet";
import { BoardPager } from "./board-pager";
import { BoardWide, BoardWidePlaceholder } from "./board-wide";
import type { TaskCardAction, TaskCardModel } from "./task-card-model";
import { BoardAvailabilityReads, useBoardAvailability } from "./use-board-availability";
import { type TaskBoardView, taskBoardView } from "./task-board-state";
import { useTaskBoard } from "./use-task-board";

/** The board menu closes by itself after a choice. */
const keepMenu = (): void => {};

/** Wider screens also show the task details next to the board. */
const DETAIL_PANE_WIDTH = 1000;

function BoardHeaderActions({
  workspace,
  onRefresh,
}: {
  workspace: WorkspaceRecord;
  onRefresh: () => void;
}): ReactElement {
  // Import runs as the create fan runs it, so a blocked task store or provider says why.
  const importAction = useWorkspaceCreateActions(workspace).find(({ id }) => id === "import");
  const runCreateAction = useRunCreateAction(workspace.workspaceId, keepMenu);
  return (
    <View style={styles.headerActions}>
      <ActionMenu
        title="Tasks"
        items={[
          { id: "refresh", title: "Refresh Tasks", icon: "refresh" },
          { id: "import", title: importAction?.accessibilityLabel ?? "Import", icon: "arrow-down" },
        ]}
        onSelect={(id) => {
          if (id === "refresh") onRefresh();
          if (id === "import" && importAction) runCreateAction(importAction);
        }}
      >
        <IconButton
          icon="more"
          color="label"
          accessibilityLabel="More task actions"
          onPress={() => {}}
        />
      </ActionMenu>
    </View>
  );
}

/** The search and filter state of the board while a search or a filter hides tasks. */
function ActiveFilterBar({
  summary,
  onClear,
}: {
  summary: string;
  onClear: () => void;
}): ReactElement {
  const theme = useAppTheme();
  useAnnounce(summary);
  return (
    <View style={styles.filterBar}>
      <Icon name="filter" size={14} colorValue={theme.desktop.mutedForeground} />
      <Text
        variant="footnote"
        weight="medium"
        accessibilityLiveRegion="polite"
        style={styles.filterSummary}
        numberOfLines={1}
      >
        {summary}
      </Text>
      <Touchable
        feedback="opacity"
        onPress={onClear}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Clear the search and filters"
        style={styles.clear}
      >
        <Icon name="x" size={14} colorValue={theme.desktop.mutedForeground} />
        <Text variant="footnote" weight="medium" style={styles.clearLabel}>
          Clear
        </Text>
      </Touchable>
    </View>
  );
}

function BoardHeaderTitle(): ReactElement {
  return <WorkspaceHeaderTitle />;
}

/** The Tasks tab: the board of the selected workspace. The tab stays hidden for No project. */
export function TaskBoardScreen(): ReactElement {
  const search = useHeaderSearch();
  return (
    <Screen background="grouped">
      <Stack.Screen options={{ title: "Tasks", headerTitle: BoardHeaderTitle }} />
      <SelectedWorkspaceGate>
        {(workspace) =>
          hasTaskBoard(workspace) ? (
            <TaskBoardContent key={workspace.workspaceId} workspace={workspace} search={search} />
          ) : null
        }
      </SelectedWorkspaceGate>
    </Screen>
  );
}

function TaskBoardContent({
  workspace,
  search,
}: {
  workspace: WorkspaceRecord;
  search: HeaderSearch;
}): ReactElement {
  const router = useRouter();
  const { width } = useWindowDimensions();
  // Tablets and wide landscape show several columns side by side.
  const wide = useWideLayout();
  const withDetails = width >= DETAIL_PANE_WIDTH;
  const board = useTaskBoard(workspace);
  const hostUnavailable = useHostUnavailable();
  const { creationBlockedReason } = useBoardAvailability(workspace);
  const actions = useTaskActions({ workspace, tasks: board.allTasks });
  const [chosenColumn, setChosenColumn] = useState<KanbanColumnId | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const selectedColumn = resolveSelectedColumnId(board.columns, chosenColumn);
  const shownTaskId =
    withDetails && selectedTaskId && board.allTasks.some((task) => task.id === selectedTaskId)
      ? selectedTaskId
      : null;
  const { filter } = board;

  const onOpenDetails = useCallback(
    (task: TaskCardData) => {
      if (withDetails) {
        setSelectedTaskId(task.id);
        return;
      }
      router.push(routes.task(workspace.workspaceId, task.id));
    },
    [router, withDetails, workspace.workspaceId],
  );
  const { runAction, openSession, confirm } = actions;
  const onAction = useCallback(
    (
      task: TaskCardData,
      action: TaskCardAction,
      sessionOptionsByRole: TaskCardModel["sessionOptionsByRole"],
    ) => {
      switch (action.kind) {
        case "core":
          confirm(task, action.action.confirmation);
          return;
        case "session":
          openSession(task, action.options);
          return;
        case "workflow":
          runAction(task, action.action, (role: AgentRole) => sessionOptionsByRole[role]);
          return;
      }
    },
    [confirm, openSession, runAction],
  );
  // Refresh Tasks in the menu shows the same list progress as a pull.
  const { pulling, pull: onPull } = usePullRefresh(board.refresh);
  const canCreate = creationBlockedReason === null;
  const onNewTask = useMemo(
    () => (canCreate ? () => router.push(routes.newTask(workspace.workspaceId)) : null),
    [canCreate, router, workspace.workspaceId],
  );
  const emptyNotice = useMemo(
    () =>
      board.allTasks.length === 0 ? (
        <Text
          variant="footnote"
          tone="secondary"
          accessibilityLiveRegion="polite"
          style={wide ? styles.notice : styles.emptyNotice}
        >
          No tasks yet. Create a task or import issues from your Git provider.
        </Text>
      ) : null,
    [board.allTasks.length, wide],
  );

  const listProps = useMemo(
    () => ({
      workspace,
      sessions: board.sessions,
      filtered: filter.isActive,
      selectedTaskId: shownTaskId,
      isRefreshing: pulling,
      onRefresh: onPull,
      onNewTask,
      onOpenDetails,
      onAction,
      header: wide ? null : emptyNotice,
    }),
    [
      board.sessions,
      emptyNotice,
      filter.isActive,
      onAction,
      onNewTask,
      onOpenDetails,
      onPull,
      pulling,
      shownTaskId,
      wide,
      workspace,
    ],
  );

  const ready = board.state.status === "ready";
  const onSearchText = useHeaderSearchText(search, filter);
  const headerRight = useCallback(
    () => <BoardHeaderActions workspace={workspace} onRefresh={onPull} />,
    [onPull, workspace],
  );
  const openFilters = useCallback(() => setFiltersOpen(true), []);
  const filterButton = useMemo(
    () => <BoardFilterButton filter={filter.value} onPress={openFilters} />,
    [filter.value, openFilters],
  );
  const searchOptions = useHeaderSearchOptions();
  const screenOptions = useMemo(() => {
    const options: NativeStackNavigationOptions = { headerRight };
    if (ready) {
      options.headerSearchBarOptions = {
        ...searchOptions,
        placeholder: "Search tasks",
        hideWhenScrolling: false,
        autoCapitalize: "none",
        ref: search.barRef,
        onChangeText: (event) => onSearchText(event.nativeEvent.text),
        onCancelButtonPress: () => onSearchText(""),
      };
    }
    return options;
  }, [headerRight, onSearchText, ready, search.barRef, searchOptions]);

  const view = taskBoardView({
    state: board.state,
    hostUnavailable,
    taskCount: board.allTasks.length,
    filterActive: filter.isActive,
    matchingCount: board.matchingTasks.length,
    columnCount: board.columns.length,
  });

  return (
    <View style={styles.root}>
      <BoardAvailabilityReads workspace={workspace} />
      <Stack.Screen options={screenOptions} />
      <View style={styles.board}>
        <MergedPullRequestNotice />
        {board.allTasks.length > 0 && creationBlockedReason ? (
          <View style={styles.notice}>
            <Callout tone="warning" title="New tasks are blocked" message={creationBlockedReason} />
          </View>
        ) : null}
        <BoardHistoryNotice workspaceId={workspace.workspaceId} />
        {ready && filter.isActive ? (
          <ActiveFilterBar
            summary={filterSummary(board.matchingTasks.length, board.allTasks.length)}
            onClear={filter.onClear}
          />
        ) : null}
        {view.kind === "board" && wide ? emptyNotice : null}
        <View style={styles.content}>
          {view.kind === "board" || (view.kind === "loading" && !wide) ? (
            <BoardLanes
              wide={wide}
              loading={view.kind === "loading"}
              columns={board.columns}
              selectedColumn={selectedColumn}
              onSelectColumn={setChosenColumn}
              filterButton={filterButton}
              listProps={listProps}
            />
          ) : (
            <BoardStatus
              view={view}
              columns={board.columns}
              creationBlockedReason={creationBlockedReason}
              filterButton={filterButton}
              onRetry={onPull}
              onNewTask={() => router.push(routes.newTask(workspace.workspaceId))}
              onClearFilters={filter.onClear}
            />
          )}
        </View>
      </View>
      {withDetails ? (
        <View style={styles.detail}>
          <TaskDetailPane workspaceId={workspace.workspaceId} taskId={shownTaskId} />
        </View>
      ) : null}
      <BoardFilterSheet
        visible={filtersOpen}
        filter={filter}
        onClose={() => setFiltersOpen(false)}
      />
      {actions.confirmations}
    </View>
  );
}

type BoardListProps = Omit<
  Parameters<typeof BoardPager>[0],
  "columns" | "selectedId" | "onSelect" | "toolbar" | "loading"
>;

/** The lanes: side by side on a wide screen, else one lane at a time in a pager. */
function BoardLanes({
  wide,
  loading,
  columns,
  selectedColumn,
  onSelectColumn,
  filterButton,
  listProps,
}: {
  wide: boolean;
  loading: boolean;
  columns: Parameters<typeof BoardPager>[0]["columns"];
  selectedColumn: KanbanColumnId | null;
  onSelectColumn: (column: KanbanColumnId) => void;
  filterButton: ReactElement;
  listProps: BoardListProps;
}): ReactElement {
  if (wide) {
    return (
      <>
        <View style={styles.toolbar}>{filterButton}</View>
        <BoardWide columns={columns} {...listProps} />
      </>
    );
  }
  return (
    <BoardPager
      columns={columns}
      loading={loading}
      selectedId={selectedColumn}
      onSelect={onSelectColumn}
      toolbar={filterButton}
      {...listProps}
    />
  );
}

/** The Tasks tab without lanes: a load, a failure, or why the board shows no task. */
function BoardStatus({
  view,
  columns,
  creationBlockedReason,
  filterButton,
  onRetry,
  onNewTask,
  onClearFilters,
}: {
  view: Exclude<TaskBoardView, { kind: "board" }>;
  /** The lanes before their tasks load, for the board skeleton. */
  columns: Parameters<typeof BoardPager>[0]["columns"];
  creationBlockedReason: string | null;
  filterButton: ReactElement;
  onRetry: () => void;
  onNewTask: () => void;
  onClearFilters: () => void;
}): ReactElement {
  switch (view.kind) {
    case "host_unavailable":
      return <HostConnectionState />;
    case "loading":
      return (
        <>
          <View style={styles.toolbar}>{filterButton}</View>
          <BoardWidePlaceholder columns={columns} />
        </>
      );
    case "error":
      return <ErrorState title={view.title} message={view.message} onRetry={onRetry} />;
    case "no_tasks":
      return (
        <EmptyState
          icon="clipboard-list"
          title="No Tasks Yet"
          message={
            creationBlockedReason ?? "Create a task, or import issues from your Git provider."
          }
          action={
            <Button
              label="New Task"
              icon="plus"
              disabled={creationBlockedReason !== null}
              onPress={onNewTask}
            />
          }
        />
      );
    case "no_results":
      // The filters stay in reach, so the user can change one of them.
      return (
        <>
          <View style={styles.toolbar}>{filterButton}</View>
          <EmptyState
            icon="search-x"
            title="No Results"
            message="No tasks match your search or filters."
            action={<Button label="Clear Filters" variant="tinted" onPress={onClearFilters} />}
          />
        </>
      );
    case "no_lanes":
      return (
        <EmptyState
          icon="clipboard-list"
          title="No Tasks to Show"
          message="Every lane is empty. The board hides empty lanes and older Done tasks."
        />
      );
  }
}

/** The details of the selected task on a wide screen. */
function TaskDetailPane({
  workspaceId,
  taskId,
}: {
  workspaceId: string;
  taskId: string | null;
}): ReactElement {
  if (!taskId) {
    return (
      <EmptyState
        icon="clipboard-list"
        title="No Task Selected"
        message="Select a task to see its details."
      />
    );
  }
  return <TaskDetailsView key={taskId} workspaceId={workspaceId} taskId={taskId} embedded />;
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, flexDirection: "row" },
  board: { flex: 1 },
  content: { flex: 1 },
  notice: { paddingHorizontal: theme.space.md, paddingTop: theme.space.sm },
  emptyNotice: { paddingBottom: theme.space.md },
  filterBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    minHeight: 36,
    paddingHorizontal: theme.layout.screenPadding,
    borderBottomWidth: theme.hairline,
    borderBottomColor: theme.desktop.border,
    backgroundColor: theme.desktop.muted,
  },
  filterSummary: { flex: 1, color: theme.desktop.foreground },
  clear: { flexDirection: "row", alignItems: "center", gap: 4 },
  clearLabel: { color: theme.desktop.mutedForeground },
  toolbar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.md,
  },
  detail: {
    width: 440,
    borderLeftWidth: theme.hairline,
    borderLeftColor: theme.colors.separator,
    backgroundColor: theme.colors.groupedBackground,
  },
  headerActions: { flexDirection: "row", alignItems: "center", gap: theme.space.xs },
}));
