import type { WorkspaceRecord } from "@openducktor/contracts";
import { sessionSourceIssueText } from "@openducktor/frontend-core/sessions/navigation/session-navigation-entry-labels";
import {
  SESSION_NAVIGATION_GROUPS_FOLDED_AT_START,
  type SessionNavigationEntry,
  type SessionNavigationGroupId,
  type SessionNavigationSourceIssue,
  scopeSessionNavigationModel,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { useSessionSnooze } from "@openducktor/frontend-core/sessions/navigation/use-session-snooze";
import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { workspaceCatalogQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useTerminalTransport } from "@openducktor/frontend-core/terminals/use-terminal-transport";
import {
  MOTION_EASE_OUT_POINTS,
  SESSION_LIST_MOTION,
} from "@openducktor/theme/session-list-motion";
import type { FlashListProps, FlashListRef } from "@shopify/flash-list";
import { FlashList } from "@/ui/flash-list";
import { useQuery } from "@tanstack/react-query";
import {
  type NativeStackNavigationOptions,
  Stack,
  useFocusEffect,
  useNavigation,
  useRouter,
} from "expo-router";
import {
  type ComponentRef,
  type PropsWithChildren,
  type ReactElement,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { findNodeHandle, Platform, ScrollView, type TextInput, View } from "react-native";
import { GestureDetector, useTapGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  FadeOut,
  useReducedMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { scheduleOnRN } from "react-native-worklets";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useOpenNewChat, useOpenWorkspaceChat } from "@/features/new-chat/use-open-workspace-chat";
import { useTerminalBridge } from "@/features/terminals/use-terminal-bridge";
import { NoOpenWorkspaceState } from "@/features/workspaces/no-open-workspace";
import { WorkspaceHeaderTitle } from "@/features/workspaces/workspace-header-title";
import { useCommandGate, useIsDemo } from "@/host-session/active-session-context";
import { ConnectionBanner } from "@/host-session/connection-banner";
import { HostConnectionState, useHostUnavailable } from "@/host-session/host-connection-state";
import { TASK_DETAILS_SCREEN } from "@/navigation/android-task-stack";
import { pushAncestorSingletonScreen } from "@/navigation/push-screen";
import { routes } from "@/navigation/routes";
import { useTabBarSpace } from "@/navigation/tab-bar/tab-bar-metrics";
import { rootScreenOptions, useHeaderSearchOptions } from "@/navigation/stack-theme";
import { useAppTheme } from "@/theme/app-theme-context";
import { motion } from "@/theme/tokens";
import { Button } from "@/ui/button";
import { SegmentedControl } from "@/ui/fields";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { KEEP_TOP_VISIBLE } from "@/ui/list-position";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { ListRefreshControl } from "@/ui/refresh-control";
import { Screen } from "@/ui/screen";
import { SearchField } from "@/ui/search-field";
import { EmptyState, ErrorState } from "@/ui/states";
import { Callout } from "@/ui/callout";
import { Text } from "@/ui/text";
import { type PullRefresh, usePullRefresh } from "@/ui/use-pull-refresh";
import { type CustomSnoozeTarget, CustomSnoozeSheet } from "./custom-snooze-sheet";
import { SessionCommandsContext } from "./session-commands";
import { SessionGroupHeader } from "./session-group-header";
import { SessionListSkeleton, SessionScopePlaceholder } from "./session-list-skeleton";
import {
  buildSessionListItems,
  type SessionListItem,
  type SessionsScreenState,
  sessionEntryDestination,
  sessionsScreenState,
} from "./session-list-model";
import { SessionRow, SessionRowCopy } from "./session-row";
import { useSwipeRowGroup } from "./swipe-row";
import { useSessionActions } from "./use-session-actions";
import { useSessionPreload } from "./use-session-preload";
import { useSkeletonCover } from "./use-skeleton-cover";
import { useAllSessionNavigation, useSessionListGrouping } from "./session-navigation-provider";
import { readSessionScope, type SessionScope, saveSessionScope } from "./session-scope";
import { redrawOnScroll } from "../../../modules/openducktor-scroll";
import { SessionCell, SessionExits } from "./session-cell";
import {
  createSessionListTransitions,
  SessionCells,
  type SessionExit,
  type SessionListView,
  sessionListKey,
} from "./session-list-transitions";

// Removing the last session unmounts the list, including its row copies.
const SESSION_LIST_EXIT = FadeOut.duration(SESSION_LIST_MOTION.exit * 1000).easing(
  Easing.bezier(...MOTION_EASE_OUT_POINTS),
);

const typeOf = (item: SessionListItem): string => item.type;

function SessionsList({
  onFirstDraw,
  isListMoving,
  ListFooterComponent: footer,
  header,
  renderItem,
  view,
  data: items,
  ...props
}: FlashListProps<SessionListItem> & {
  onFirstDraw: () => void;
  isListMoving: () => boolean;
  ListFooterComponent: ReactElement;
  contentContainerStyle: { paddingBottom: number };
  header: ReactElement;
  renderItem: (info: { item: SessionListItem; exiting?: boolean }) => ReactElement;
  view: SessionListView;
  data: SessionListItem[];
}): ReactElement {
  const reducedMotion = useReducedMotion();
  const navigation = useNavigation();
  const [transitions] = useState(createSessionListTransitions);
  const listRef = useRef<FlashListRef<SessionListItem>>(null);
  const footerHeight = useRef(0);
  const { paddingBottom } = props.contentContainerStyle;
  const resolveAnchorCorrection = useCallback(
    (offset: number, diff: number) => {
      if (Platform.OS !== "android") return transitions.resolveAnchorCorrection(offset, diff);
      const list = listRef.current!;
      return transitions.resolveAnchorCorrection(offset, diff, {
        header: list.getFirstItemOffset(),
        rows: list.getChildContainerDimensions().height,
        footer: footerHeight.current,
        paddingBottom,
        viewport: list.getWindowSize().height,
      });
    },
    [paddingBottom, transitions],
  );
  const exitsRef = useRef<(exits: readonly SessionExit[]) => void>(null);
  const canAnimate = useCallback(
    () => !isListMoving() && navigation.isFocused(),
    [isListMoving, navigation],
  );
  // Android can draw a recycled cell before the header shows its copy. Mount the
  // copies behind the old rows for one frame before giving FlashList the shorter list.
  const removal = useMemo(() => {
    if (reducedMotion || Platform.OS !== "android") return null;
    const change = transitions.prepareRemoval(items, view);
    return change && canAnimate() ? change : null;
  }, [canAnimate, items, reducedMotion, transitions, view]);
  const [prepared, setPrepared] = useState<readonly SessionExit[] | null>(null);
  const preparing = removal && prepared !== removal.exits;
  const data = preparing ? removal.previous : items;
  useLayoutEffect(() => {
    if (!preparing) return;
    const frame = requestAnimationFrame(() => setPrepared(removal.exits));
    return () => cancelAnimationFrame(frame);
  }, [preparing, removal]);
  const commit = useCallback(() => {
    if (preparing) return;
    const list = listRef.current!;
    const bottom =
      list.getAbsoluteLastScrollOffset() - list.getFirstItemOffset() + list.getWindowSize().height;
    const exits = transitions.commit(items, canAnimate(), view, bottom);
    if (exits.length || removal) exitsRef.current?.(exits);
  }, [canAnimate, items, preparing, removal, transitions, view]);
  const [drawnKey, setDrawnKey] = useState<number | null>(null);
  // Until its first layout commits, FlashList can reuse item positions from a different row
  // count, so a new count mounts the list again.
  const key = drawnKey ?? data.length;
  const onFirstLayout = useCallback(() => {
    // Android otherwise draws the new positions one frame before the anchor correction.
    if (Platform.OS === "android") {
      const tag = findNodeHandle(listRef.current?.getNativeScrollRef() ?? null);
      if (tag != null) void redrawOnScroll(tag);
    }
    setDrawnKey(key);
    onFirstDraw();
  }, [key, onFirstDraw]);
  return (
    <SessionCells value={transitions}>
      <FlashList
        {...props}
        ref={listRef}
        data={data}
        renderItem={renderItem}
        ListFooterComponent={
          Platform.OS === "android" ? (
            <View
              onLayout={(event) => {
                footerHeight.current = event.nativeEvent.layout.height;
              }}
            >
              {footer}
            </View>
          ) : (
            footer
          )
        }
        ListHeaderComponent={
          <>
            {header}
            {!reducedMotion && (
              <SessionExits preview={removal?.exits} ref={exitsRef} renderItem={renderItem} />
            )}
          </>
        }
        key={key}
        onFirstLayout={onFirstLayout}
        resolveAnchorCorrection={resolveAnchorCorrection}
        {...(!reducedMotion && {
          CellRendererComponent: SessionCell,
          onCommitLayoutEffect: commit,
        })}
      />
    </SessionCells>
  );
}

function SourceIssue({
  issue,
  onRetry,
}: {
  issue: SessionNavigationSourceIssue;
  onRetry: (issue: SessionNavigationSourceIssue) => void;
}): ReactElement {
  return (
    <View style={styles.issue}>
      <Callout
        tone="warning"
        title="Session list is incomplete"
        message={sessionSourceIssueText(issue)}
        action={
          // Live status recovers through its own stream, so only reads offer Retry.
          issue.source === "live_status" ? null : (
            <Button
              label="Try Again"
              size="sm"
              variant="outline"
              accessibilityLabel={`Try again for ${issue.workspace.workspaceName}`}
              onPress={() => onRetry(issue)}
            />
          )
        }
      />
    </View>
  );
}

/**
 * The desktop note under the list of every workspace: the closed workspaces and the incomplete
 * removals that it does not list. Reopening and removal happen on the desktop or web app.
 */
function UnlistedWorkspacesNote(): ReactElement | null {
  const catalog = useQuery(workspaceCatalogQueryOptions()).data;
  const closed = catalog?.closedWorkspaces ?? [];
  const removals = catalog?.incompleteRemovals ?? [];
  if (closed.length === 0 && removals.length === 0) return null;
  return (
    <View style={styles.unlisted}>
      {closed.length > 0 ? (
        <Text variant="footnote" style={styles.footerText}>
          {`Not listed because they are closed: ${closed
            .map((workspace) => workspace.workspaceName)
            .join(", ")}.`}
        </Text>
      ) : null}
      {removals.map((removal) => (
        <Text key={removal.workspace.workspaceId} variant="footnote" style={styles.footerText}>
          {`${removal.workspace.workspaceName} is not listed because its removal is incomplete. Finish it on the desktop or web app.`}
        </Text>
      ))}
    </View>
  );
}

/**
 * The header actions: the grouping switch and the archived chats. The create button of the tab
 * bar creates tasks and chats.
 */
function SessionsHeaderActions({
  workspace,
  grouped,
  groupingDisabled,
  onToggleGrouping,
}: {
  workspace: WorkspaceRecord | null;
  grouped: boolean;
  groupingDisabled: boolean;
  onToggleGrouping: () => void;
}): ReactElement {
  const router = useRouter();
  return (
    <View style={styles.headerActions}>
      <IconButton
        icon={grouped ? "list-tree" : "list"}
        color="label"
        accessibilityLabel={grouped ? "Show every session" : "Group sessions by task"}
        command
        disabled={groupingDisabled}
        onPress={onToggleGrouping}
      />
      <IconButton
        icon="archive"
        color="label"
        accessibilityLabel="Archived Sessions"
        disabled={workspace === null}
        onPress={() => router.push(routes.archivedChats())}
      />
    </View>
  );
}

function SessionsSearch({
  query,
  onChangeQuery,
}: {
  query: string;
  onChangeQuery: (query: string) => void;
}): ReactElement {
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);
  const pressed = useSharedValue(0);
  const focusInput = useCallback(() => input.current?.focus(), []);
  const pressDuration = motion.press;
  const tap = useTapGesture({
    cancelsTouchesInView: false,
    onBegin: () => pressed.set(1),
    onActivate: () => {
      if (!focused) scheduleOnRN(focusInput);
    },
    onFinalize: () => pressed.set(withTiming(0, { duration: pressDuration })),
  });
  const feedback = useAnimatedStyle(() => ({ opacity: focused ? 1 : pressed.get() }));
  useFocusEffect(
    useCallback(() => {
      const field = input.current;
      return () => field?.blur();
    }, []),
  );

  return (
    <View style={styles.search}>
      <GestureDetector gesture={tap}>
        <View style={styles.searchInput}>
          <SearchField
            ref={input}
            value={query}
            onChangeText={onChangeQuery}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder="Search sessions"
            placeholderColor="secondaryLabel"
            accessibilityLabel="Search sessions"
          />
          <Animated.View pointerEvents="none" style={[styles.searchFeedback, feedback]} />
        </View>
      </GestureDetector>
      {focused || query.length > 0 ? (
        <IconButton
          icon="x"
          variant="filled"
          accessibilityLabel="Close search"
          onPress={() => {
            input.current?.blur();
            onChangeQuery("");
          }}
        />
      ) : null}
    </View>
  );
}

/**
 * Mount the task board after Sessions can show its actions, when the app is idle. A board that
 * mounts with the first screen slows the first load of Sessions.
 */
function PreloadTaskBoard({ ready }: { ready: boolean }): null {
  const router = useRouter();
  const requested = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!ready || requested.current) return;
      const idle = requestIdleCallback(
        () => {
          requested.current = true;
          router.prefetch("/(app)/(tabs)/(tasks)");
        },
        { timeout: 2000 },
      );
      return () => cancelIdleCallback(idle);
    }, [ready, router]),
  );
  return null;
}

/** Starts the shared terminal transport with the list that shows command activity. */
function SessionCommandsProvider({ children }: PropsWithChildren): ReactElement {
  const { controller } = useTerminalTransport(useTerminalBridge());
  return <SessionCommandsContext value={controller}>{children}</SessionCommandsContext>;
}

/**
 * The top of the list: the connection banner, after the first load, and the scope control. As on
 * desktop, the control shows for any number of workspaces.
 */
function SessionsListHeader({
  scope,
  onScopeChange,
  loaded,
}: {
  scope: SessionScope;
  onScopeChange: (scope: SessionScope) => void;
  loaded: boolean;
}): ReactElement {
  const { selectedWorkspace, isLoading } = useMobileWorkspaces();
  const options = [
    {
      value: "current" as const,
      label: selectedWorkspace?.workspaceName ?? "No workspace",
      disabled: selectedWorkspace === null,
    },
    { value: "all" as const, label: "All workspaces" },
  ];
  return (
    <>
      {loaded ? <ConnectionBanner /> : null}
      <View style={styles.scope}>
        {isLoading ? (
          <SessionScopePlaceholder />
        ) : (
          <SegmentedControl
            label="Session list scope"
            options={options}
            value={scope}
            onChange={onScopeChange}
            singleLineLabels
          />
        )}
      </View>
    </>
  );
}

/** The saved scope of the list, and its change. */
function useSessionScope(
  workspaceId: string | null,
  entryCount: number,
): [SessionScope, (next: SessionScope) => void] {
  const { storage, feedback } = useClientConnection();
  const [saved, setSaved] = useState(() => readSessionScope(storage));
  const change = useCallback(
    (next: SessionScope) => {
      if (saveSessionScope(storage, feedback, next)) setSaved(next);
    },
    [feedback, storage],
  );
  // Without an open workspace, the list can hold only the draft of an unused No project.
  return [workspaceId === null && entryCount > 0 ? "all" : saved, change];
}

/**
 * The first screen: the session list of the desktop sidebar. Needs you, Running, Recent, and
 * Snoozed hold the task sessions and chats of the selected workspace or of every open workspace.
 * A group folds with a tap on its header.
 */
export function SessionsScreen(): ReactElement {
  const navigation = useNavigation();
  const router = useRouter();
  const tabBarSpace = useTabBarSpace({ automaticInsets: true });
  const { selectedWorkspace, error, refreshWorkspaces } = useMobileWorkspaces();
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState(SESSION_NAVIGATION_GROUPS_FOLDED_AT_START);
  // The model renders at background priority, so the screen state reads the workspace list that
  // built it, not the current one.
  const {
    model: everyModel,
    listGrouping,
    retrySource,
    refresh,
    loaded,
    workspaceCount,
  } = useAllSessionNavigation();
  const grouping = useSessionListGrouping();
  const workspaceId = selectedWorkspace?.workspaceId ?? null;
  const [scope, changeScope] = useSessionScope(workspaceId, everyModel.entryCount);
  // A pull reads the session sources of the workspaces that the list shows again.
  const refreshScope = useCallback(
    () => refresh(scope === "all" ? null : workspaceId),
    [refresh, scope, workspaceId],
  );
  const { pulling, pull } = usePullRefresh(refreshScope);
  // The list of the selected workspace filters the model of every workspace, so a scope switch
  // keeps every entry object and renders only the rows that it adds.
  const model = useMemo(
    () => (scope === "all" ? everyModel : scopeSessionNavigationModel(everyModel, workspaceId)),
    [everyModel, scope, workspaceId],
  );
  // While the host connection is down, the connection status explains every failed read, and the
  // reads run again after the reconnect.
  const { open: connected } = useCommandGate();
  // The list stays current under an open session, so a swipe back shows its current state. A live
  // change renders only the rows whose entry changed.
  const items = useMemo(() => {
    const next = buildSessionListItems(model, { collapsed, query });
    return connected ? next : next.filter((item) => item.type !== "issue");
  }, [collapsed, connected, model, query]);
  const snooze = useSessionSnooze();
  const [customSnooze, setCustomSnooze] = useState<CustomSnoozeTarget | null>(null);
  const openCustomSnooze = useCallback((entry: SessionNavigationEntry) => {
    if (entry.chat) {
      setCustomSnooze({ chat: entry.chat, title: entry.title });
    }
  }, []);
  const closeCustomSnooze = useCallback(() => setCustomSnooze(null), []);
  const runAction = useSessionActions({ onCustomSnooze: openCustomSnooze });
  const swipeGroup = useSwipeRowGroup();
  const { openChat, pendingRecordId, failure, clearFailure } = useOpenWorkspaceChat();

  const toggleGroup = useCallback((groupId: SessionNavigationGroupId) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }, []);
  const {
    onPressIn,
    onPressCancel,
    isListMoving,
    onListDragStart,
    onListDragEnd,
    onListMomentumEnd,
  } = useSessionPreload();
  const startDrag = useCallback(() => {
    onListDragStart();
    swipeGroup.closeOpenRow();
  }, [onListDragStart, swipeGroup]);
  const open = useCallback(
    (entry: SessionNavigationEntry) => {
      const destination = sessionEntryDestination(entry);
      if (destination.kind === "task") {
        pushAncestorSingletonScreen(
          navigation,
          TASK_DETAILS_SCREEN,
          routes.task(destination.workspaceId, destination.taskId).params,
        );
        return;
      }
      if (destination.kind === "draft") {
        router.push(routes.newChat(destination.workspaceId, destination.draftId));
        return;
      }
      // A chat without pending input opens, or starts first, through openChat.
      const focused = destination.kind === "session" && destination.params.focus !== undefined;
      if (entry.context.kind === "workspace" && !focused) {
        void openChat(entry.workspace, entry.context.session);
        return;
      }
      if (destination.kind === "session") {
        pushAncestorSingletonScreen(
          navigation,
          "session",
          routes.session(destination.params).params,
        );
      }
    },
    [navigation, openChat, router],
  );
  const rowState = useMemo(() => ({ pendingRecordId, failure }), [failure, pendingRecordId]);

  const renderItem = useCallback(
    ({ item, exiting }: { item: SessionListItem; exiting?: boolean }): ReactElement => {
      if (item.type === "issue") return <SourceIssue issue={item.issue} onRetry={retrySource} />;
      if (item.type === "header") {
        return (
          <SessionGroupHeader
            groupId={item.groupId}
            label={item.label}
            count={item.count}
            collapsed={item.collapsed}
            onToggle={toggleGroup}
          />
        );
      }
      const { entry } = item;
      const recordId = entry.context.kind === "workspace" ? entry.context.session.id : null;
      const starting = recordId !== null && rowState.pendingRecordId === recordId;
      const failure =
        recordId !== null && rowState.failure?.recordId === recordId
          ? rowState.failure.failure
          : null;
      if (exiting) {
        return (
          <SessionRowCopy
            entry={entry}
            starting={starting}
            failure={failure}
            onDismissFailure={clearFailure}
          />
        );
      }
      return (
        <SessionRow
          entry={entry}
          starting={starting}
          failure={failure}
          snoozeSupported={snooze.supported}
          swipeGroup={swipeGroup}
          onOpen={open}
          onPressIn={onPressIn}
          onPressCancel={onPressCancel}
          onAction={runAction}
          onDismissFailure={clearFailure}
        />
      );
    },
    [
      clearFailure,
      onPressCancel,
      onPressIn,
      open,
      retrySource,
      rowState,
      runAction,
      snooze.supported,
      swipeGroup,
      toggleGroup,
    ],
  );

  const grouped = grouping.grouping === "task";
  const { changeGrouping, disabled: groupingDisabled } = grouping;
  const scopedWorkspace = scope === "current" ? workspaceId : null;
  const view = useMemo(
    () => ({ scope, workspaceId: scopedWorkspace, query, grouped: listGrouping === "task" }),
    [scope, scopedWorkspace, query, listGrouping],
  );
  const searchOptions = useHeaderSearchOptions();
  const demo = useIsDemo();
  // The Tasks tab holds the workspace picker. It is hidden for No project, so Sessions shows it.
  const showsPicker =
    selectedWorkspace !== null && !hasTaskBoard(selectedWorkspace) && workspaceCount > 1;
  const options = useMemo(
    (): NativeStackNavigationOptions => ({
      title: "Sessions",
      ...rootScreenOptions(demo),
      headerTransparent: false,
      // The navigator merges options, so the title without the picker is explicit.
      headerTitle: showsPicker ? () => <WorkspaceHeaderTitle /> : "Sessions",
      ...(showsPicker && { headerLargeTitleEnabled: false }),
      headerRight: () => (
        <SessionsHeaderActions
          workspace={selectedWorkspace}
          grouped={grouped}
          groupingDisabled={groupingDisabled}
          onToggleGrouping={() => changeGrouping(grouped ? "none" : "task")}
        />
      ),
      ...(Platform.OS === "android" && {
        headerSearchBarOptions: {
          ...searchOptions,
          hideWhenScrolling: false,
          placeholder: "Search sessions",
          autoCapitalize: "none",
          onChangeText: (event) => setQuery(event.nativeEvent.text),
          onCancelButtonPress: () => setQuery(""),
        } satisfies NativeStackNavigationOptions["headerSearchBarOptions"],
      }),
    }),
    [
      changeGrouping,
      demo,
      grouped,
      groupingDisabled,
      searchOptions,
      selectedWorkspace,
      showsPicker,
    ],
  );

  const header = useMemo(
    () => <SessionsListHeader scope={scope} onScopeChange={changeScope} loaded={loaded} />,
    [changeScope, loaded, scope],
  );

  const hostUnavailable = useHostUnavailable();
  const state = sessionsScreenState({ hostUnavailable, loaded, workspaceCount, model });
  const showsBoardNext =
    connected &&
    selectedWorkspace !== null &&
    hasTaskBoard(selectedWorkspace) &&
    (state === "list" || state === "no_sessions");
  const { skeletonShows, markListDrawn } = useSkeletonCover(state);
  const searching = query.trim().length > 0;
  return (
    <Screen background="sidebar" banner={false}>
      <PreloadTaskBoard ready={showsBoardNext} />
      <Stack.Screen options={options} />
      {/* A wide window, such as a phone in landscape, keeps the rows at a readable width. */}
      <View style={styles.column}>
        {Platform.OS === "ios" ? <SessionsSearch query={query} onChangeQuery={setQuery} /> : null}
        {/* Only the empty state replaces the list body. Loading keeps the same skeleton. */}
        <Animated.View
          key={state === "no_sessions" ? "empty" : "content"}
          style={styles.body}
          exiting={state === "list" ? SESSION_LIST_EXIT : undefined}
        >
          {state === "list" ? (
            <SessionCommandsProvider>
              <SessionsList
                onFirstDraw={markListDrawn}
                data={items}
                isListMoving={isListMoving}
                view={view}
                keyExtractor={sessionListKey}
                getItemType={typeOf}
                renderItem={renderItem}
                // A row holds its swipe, menu, and press gestures, so it takes a moment to render. The
                // list renders about one screen ahead, so a fast fling does not show empty space.
                drawDistance={Platform.OS === "android" ? 400 : SESSION_LIST_DRAW_DISTANCE}
                extraData={rowState}
                header={header}
                contentInsetAdjustmentBehavior="automatic"
                contentContainerStyle={{ paddingBottom: tabBarSpace }}
                // New rows above show at once while the list is at the top, and keep their place below.
                maintainVisibleContentPosition={KEEP_TOP_VISIBLE}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                onScrollBeginDrag={startDrag}
                onScrollEndDrag={onListDragEnd}
                onMomentumScrollEnd={onListMomentumEnd}
                refreshControl={<ListRefreshControl refreshing={pulling} onRefresh={pull} />}
                ListEmptyComponent={
                  searching ? (
                    <EmptyState
                      icon="search-x"
                      title="No Results"
                      message={`No session matches “${query.trim()}”. Search by title, workspace, role, or task ID.`}
                    />
                  ) : null
                }
                ListFooterComponent={
                  <SessionListFooter loading={model.isLoading} showsUnlisted={scope === "all"} />
                }
              />
            </SessionCommandsProvider>
          ) : state === "loading" ? null : (
            <SessionsScreenStateView
              state={state}
              header={header}
              workspaceId={workspaceId}
              workspacesError={error}
              onRetryWorkspaces={refreshWorkspaces}
              refresh={{ pulling, pull }}
            />
          )}
          {/* One place in the tree, so the skeleton stays mounted while the list mounts under it. */}
          {skeletonShows ? (
            <View style={styles.skeleton}>
              <SessionListSkeleton header={header} />
            </View>
          ) : null}
        </Animated.View>
      </View>
      <CustomSnoozeSheet target={customSnooze} onClose={closeCustomSnooze} />
    </Screen>
  );
}

/** The Sessions screen while it has no list to show. */
function SessionsScreenStateView({
  state,
  header,
  workspaceId,
  workspacesError,
  onRetryWorkspaces,
  refresh,
}: {
  state: Exclude<SessionsScreenState, "list" | "loading">;
  /** The scope control above the list. */
  header: ReactElement | null;
  workspaceId: string | null;
  workspacesError: string | null;
  onRetryWorkspaces: () => void;
  /** The pull to refresh of the session sources, as on the list. */
  refresh: PullRefresh;
}): ReactElement {
  switch (state) {
    case "host_unavailable":
      return <HostConnectionState />;
    case "no_workspace":
      return (
        <ScrollView contentContainerStyle={styles.grow} contentInsetAdjustmentBehavior="automatic">
          {header}
          {workspacesError ? (
            <ErrorState
              title="Workspaces did not load"
              message={workspacesError}
              onRetry={onRetryWorkspaces}
            />
          ) : (
            <NoOpenWorkspaceState />
          )}
        </ScrollView>
      );
    case "no_sessions":
      return <NoSessionsState header={header} workspaceId={workspaceId} refresh={refresh} />;
  }
}

/** No session yet. A pull reads the session sources again, as on the list. */
function NoSessionsState({
  header,
  workspaceId,
  refresh,
}: {
  header: ReactElement | null;
  workspaceId: string | null;
  refresh: PullRefresh;
}): ReactElement {
  const router = useRouter();
  const openNewChat = useOpenNewChat();
  const createsTasks = workspaceId !== null && hasTaskBoard({ workspaceId });
  return (
    <ScrollView
      contentContainerStyle={styles.grow}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={<ListRefreshControl refreshing={refresh.pulling} onRefresh={refresh.pull} />}
    >
      {header}
      <EmptyState
        icon="messages-square"
        title="No Sessions Yet"
        message={`Start with ${createsTasks ? "New Task or New Session" : "New Session"}. Sessions that run, wait for you, or finished recently show here.`}
        action={
          workspaceId ? (
            <>
              {createsTasks ? (
                <Button
                  label="New Task"
                  icon="plus"
                  onPress={() => router.push(routes.newTask(workspaceId))}
                />
              ) : null}
              <Button
                label="New Session"
                icon="message-circle-plus"
                variant={createsTasks ? "outline" : "filled"}
                onPress={() => openNewChat(workspaceId)}
              />
            </>
          ) : null
        }
      />
    </ScrollView>
  );
}

/** The end of the list: more sessions that load, and the workspaces that the list leaves out. */
function SessionListFooter({
  loading,
  showsUnlisted,
}: {
  loading: boolean;
  showsUnlisted: boolean;
}): ReactElement {
  const color = useAppTheme().desktop.sidebarMutedForeground;
  return (
    <>
      {loading ? (
        <View style={styles.footer} accessibilityRole="progressbar">
          {/* The Android spinner can delay the first tab press while the list loads. */}
          {Platform.OS === "android" ? (
            <Icon name="loader-circle" size={14} colorValue={color} />
          ) : (
            <LoaderSpinner size={14} color={color} />
          )}
          <Text variant="footnote" style={styles.footerText}>
            Loading more sessions…
          </Text>
        </View>
      ) : null}
      {showsUnlisted ? <UnlistedWorkspacesNote /> : null}
    </>
  );
}

const SESSION_LIST_DRAW_DISTANCE = 1000;

const styles = StyleSheet.create((theme) => ({
  column: { flex: 1, width: "100%", maxWidth: 760, alignSelf: "center" },
  body: { flex: 1 },
  skeleton: { ...StyleSheet.absoluteFillObject, backgroundColor: theme.desktop.sidebar },
  grow: { flexGrow: 1 },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingHorizontal: theme.layout.screenPadding,
    paddingVertical: theme.space.xs,
  },
  searchInput: { flex: 1, minHeight: theme.touchTarget, justifyContent: "center" },
  searchFeedback: {
    ...StyleSheet.absoluteFillObject,
    borderWidth: 1,
    borderColor: theme.colors.secondaryLabel,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
  },
  scope: {
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.sm,
    paddingBottom: theme.space.xs,
  },
  headerActions: { flexDirection: "row", alignItems: "center", gap: theme.space.xs },
  issue: { paddingHorizontal: theme.layout.screenPadding, paddingTop: theme.space.md },
  // The desktop status line: a turning loader and `text-sidebar-muted-foreground`.
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.space.sm,
    padding: theme.space.lg,
  },
  footerText: { color: theme.desktop.sidebarMutedForeground },
  // The desktop note: `rounded-lg border border-sidebar-border px-2.5 py-2 text-xs`.
  unlisted: {
    gap: 6,
    marginHorizontal: theme.layout.screenPadding,
    marginTop: theme.space.md,
    paddingHorizontal: 10,
    paddingVertical: theme.space.sm,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.sidebarBorder,
  },
}));
