import { takesComposerFocus } from "@/features/composer/composer-focus-handover";
import type { ResolvedTaskCard } from "@openducktor/workflows";
import { useTaskSessionGroups } from "@/features/tasks/details/use-task-session-groups";
import { composerBoundingHeight } from "@/features/composer/composer-presentation";
import { matchesStartupScope } from "@openducktor/frontend-core/sessions/startup/startup-navigation";
import {
  type StartupAttempt,
  useStartupAttemptsSelector,
} from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import type { AgentChatRef } from "@openducktor/contracts";
import { childScope, SideChatContext } from "@openducktor/frontend-core/sessions/side-chats";
import { isSubagentChat } from "@openducktor/frontend-core/queries/subagents";
import { ChildNavigationContext, useChildNavigation, useSessionChildren } from "./child-navigation";
import { SessionChildHeader } from "./header/session-child-header";
import { SessionInteractionProvider } from "./session-interaction-provider";
import { sideChatSessionTarget, subagentSessionTarget } from "./session-owner-model";
import { SessionNoticeRow } from "./session-notice-row";
import { FlashList } from "@/ui/flash-list";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { Text } from "@/ui/text";
import {
  type ComponentRef,
  memo,
  type PropsWithChildren,
  type ReactElement,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, type ScrollView, useWindowDimensions, View } from "react-native";
import { useRoute } from "expo-router/react-navigation";
import { LayoutAnimationConfig } from "react-native-reanimated";
import { InlineSwipePane } from "@/navigation/swipe-back-detector";
import { StyleSheet } from "react-native-unistyles";
import { SessionComposer } from "@/features/composer/session-composer";
import { InlineStartupLease } from "@/features/session-startup/inline-startup-lease";
import { KeyboardInsetView } from "@/ui/keyboard-inset-view";
import { KeyboardInputScroll } from "@/ui/keyboard-input-scroll";
import { Screen } from "@/ui/screen";
import { useCompactHeight, useWideLayout } from "@/ui/window-metrics";
import { SessionHeader } from "./header/session-header";
import { SessionResumeNotice } from "./header/session-resume-notice";
import { SessionWorktreeNotice } from "./session-worktree-notice";
import { useWorktreeIssue } from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import { SessionSidePanel } from "./panels/session-side-panel";
import { SessionTodosPanel } from "./panels/session-todos-panel";
import { SessionPendingInput } from "./pending-input/session-pending-input";
import { SessionRuntimeStatus } from "./session-runtime-status";
import { SessionGitConflict } from "./session-git-conflict";
import { SessionLoaders } from "./session-loaders";
import { SessionTaskContext } from "./session-task-context";
import { type SessionTarget, useSessionRoute, useSessionTarget } from "./session-target";
import {
  ArchivedSessionTranscript,
  LiveSessionTranscript,
  ReadOnlySessionTranscript,
} from "./session-transcript-source";
import { Touchable } from "@/ui/touchable";
import { SubagentIcon } from "./subagent-run";
import { createJumpToLatestSignal } from "./transcript/jump-to-latest-signal";
import { PublishVisibleSession } from "./publish-visible-session";
import { SessionForkProvider, useSessionForkStartupAttemptId } from "./fork/session-fork";

const MAX_INPUT_AREA_HEIGHT_SHARE = 0.62;

const matchesSessionAttempt = (attempt: StartupAttempt, target: SessionTarget): boolean => {
  if (target.owner.kind === "chat") {
    return matchesStartupScope(attempt, {
      kind: "workspace",
      workspaceId: target.workspace.workspaceId,
      sessionId: target.owner.record.id,
    });
  }
  if (target.owner.kind === "task") {
    return matchesStartupScope(attempt, {
      kind: "task",
      workspaceId: target.workspace.workspaceId,
      taskId: target.owner.taskId,
      role: target.owner.role,
    });
  }
  return false;
};

type ChildAlert = ReturnType<typeof useSessionChildren>["sideChats"]["alerts"][number];

function ChildAlertButton({ alert, compact = false }: { alert: ChildAlert; compact?: boolean }) {
  return (
    <Touchable
      accessibilityRole={alert.open ? "button" : "text"}
      accessibilityLiveRegion="polite"
      accessibilityLabel={`${alert.title} · ${alert.label}`}
      feedback="highlight"
      onPress={alert.open}
      disabled={!alert.open}
      dimWhenDisabled={false}
      style={[styles.alert, compact && styles.compactAlert]}
    >
      <SubagentIcon runtimeKind={alert.runtimeKind} tone="warning" />
      <View style={compact ? styles.main : styles.alertLine}>
        <Text variant="footnote" weight="medium" numberOfLines={2} style={styles.alertTitle}>
          {alert.title}
        </Text>
        <Text variant="caption1" tone="secondary">
          {alert.label}
        </Text>
      </View>
      {alert.open && <Icon name="chevron-right" size={14} color="secondaryLabel" />}
    </Touchable>
  );
}

const renderAlert = ({ item }: { item: ChildAlert }) => <ChildAlertButton alert={item} compact />;
const alertKey = (item: ChildAlert) => item.id;

function ChildAlerts({ alerts }: { alerts: ChildAlert[] }) {
  if (!alerts.length) return null;
  if (alerts.length === 1 && alerts[0]) return <ChildAlertButton alert={alerts[0]} />;
  return (
    <FlashList
      horizontal
      data={alerts}
      keyExtractor={alertKey}
      contentContainerStyle={styles.alertContent}
      showsHorizontalScrollIndicator={false}
      renderItem={renderAlert}
    />
  );
}

/** Keep both providers mounted across a rotation, including the hidden parent on a phone. */
export const SessionView = memo(function SessionView({
  parent,
  task,
  routeSideChatId,
}: {
  parent: AgentChatRef | null;
  task: ResolvedTaskCard | null;
  routeSideChatId: string | undefined;
}): ReactElement {
  const target = useSessionTarget();
  const wide = useWideLayout();
  const taskClosed = target.owner.kind === "task" && (!task || task.status === "closed");
  const children = useSessionChildren(parent, routeSideChatId, taskClosed, wide);
  const { child, row, fullScreen, sideChats, navigation, previousTitle } = children;
  const overlay =
    fullScreen && (Platform.OS === "android" || (row && isSubagentChat(row.sideChat)));
  return (
    <Screen inlineHeader={Platform.OS === "android"}>
      <PublishVisibleSession target={target} />
      <ChildNavigationContext value={navigation}>
        <View style={styles.row}>
          <View
            aria-hidden={fullScreen}
            pointerEvents={fullScreen ? "none" : "auto"}
            style={[styles.main, fullScreen && !overlay && styles.hidden]}
          >
            <SideChatContext value={sideChats}>
              <SessionForkProvider task={task}>
                <SessionTaskProvider task={task}>
                  <ParentSession
                    key={target.sessionKey}
                    alerts={sideChats.alerts}
                    split={child !== null}
                    hidden={fullScreen}
                  />
                </SessionTaskProvider>
              </SessionForkProvider>
            </SideChatContext>
          </View>
          {overlay && previousTitle !== null ? (
            <View aria-hidden pointerEvents="none" style={[styles.overlay, styles.backHint]}>
              <Icon name="arrow-left" color="secondaryLabel" />
              <Text
                variant="callout"
                tone="secondary"
                weight="medium"
                numberOfLines={1}
                style={styles.main}
              >
                Back to {previousTitle}
              </Text>
            </View>
          ) : null}
          {child ? (
            <InlineSwipePane
              close={overlay ? navigation.close : null}
              style={[styles.main, wide && styles.childPane, overlay && styles.overlay]}
            >
              <ChildSession model={children} />
            </InlineSwipePane>
          ) : null}
        </View>
      </ChildNavigationContext>
    </Screen>
  );
});

function ChildSession({ model }: { model: ReturnType<typeof useSessionChildren> }): ReactElement {
  const { target: parent, closing } = useSessionRoute();
  const { child, row, fullScreen, parentReadOnly, sideChats, navigation } = model;
  const wide = !fullScreen;
  let childTarget: SessionTarget;
  let title: string;
  if (row) {
    childTarget = sideChatSessionTarget(parent, row);
    title = row.title;
  } else if (child?.kind === "subagent") {
    childTarget = subagentSessionTarget(parent, child.target);
    title = child.title;
  } else
    return (
      <View style={styles.missing}>
        <IconButton
          icon={wide ? "x" : "arrow-left"}
          accessibilityLabel={wide ? "Close" : "Back to parent"}
          onPress={navigation.close}
        />
        <Text>
          {sideChats.error?.message ??
            (sideChats.ready ? "This side chat is no longer available." : "Loading side chat…")}
        </Text>
      </View>
    );
  const scope = childScope(row?.sideChat, sideChats);
  return (
    <SessionInteractionProvider
      target={childTarget}
      closing={closing}
      focusPendingInput={Boolean(row?.pendingCount)}
      startupAttemptId={null}
      key={childTarget.sessionKey}
    >
      <SideChatContext value={scope}>
        <SessionChildHeader title={title} fullScreen={fullScreen} parentReadOnly={parentReadOnly} />
        <ChildAlerts alerts={scope.alerts} />
        {row?.sideChat.copy ? (
          <SessionNoticeRow tone="info">
            {row.sideChat.copy.partialHistory
              ? "This side chat started from a copy of the parent conversation. Earlier messages did not fit."
              : "This side chat started from a copy of the parent conversation."}
          </SessionNoticeRow>
        ) : null}
        <SessionColumn side={false} startupAttemptId={null} />
      </SideChatContext>
    </SessionInteractionProvider>
  );
}

/** Reads the sessions of the task once, for the header and the workflow rail. */
function SessionTaskProvider({
  task,
  children,
}: PropsWithChildren<{ task: ResolvedTaskCard | null }>): ReactElement {
  const { readOnly, workspace } = useSessionTarget();
  // A Read-only Session View has no task menus and no workflow rail.
  const { groups, summaries } = useTaskSessionGroups(
    { workspaceId: workspace.workspaceId },
    readOnly ? null : task,
  );
  const value = useMemo(() => ({ task, groups, summaries }), [groups, summaries, task]);
  return <SessionTaskContext value={value}>{children}</SessionTaskContext>;
}

function ParentSession({
  alerts,
  split,
  hidden,
}: {
  alerts: ChildAlert[];
  split: boolean;
  hidden: boolean;
}): ReactElement {
  const { target, startupAttemptId: routeStartupAttemptId } = useSessionRoute();
  const forkStartupAttemptId = useSessionForkStartupAttemptId();
  const preferredId = forkStartupAttemptId ?? routeStartupAttemptId;
  const matchedStartupKey = useStartupAttemptsSelector(
    useCallback(
      (attempts) => {
        const matched =
          (preferredId ? attempts.find((attempt) => attempt.id === preferredId) : undefined) ??
          attempts.findLast((attempt) => matchesSessionAttempt(attempt, target)) ??
          null;
        return matched ? `${matched.id}\0${matched.presentation}` : null;
      },
      [preferredId, target],
    ),
  );
  const [startupId = null, presentation] = matchedStartupKey?.split("\0") ?? [];
  const inlineStartupId = presentation === "inline" ? startupId : null;
  const wide = useWideLayout();
  const compact = useCompactHeight();
  const side = !split && (wide || compact);
  return (
    <View style={styles.main}>
      <InlineStartupLease attemptId={startupId} />
      <SessionHeader showsRail={!side} hidden={hidden}>
        <ChildAlerts alerts={alerts} />
      </SessionHeader>
      <View style={styles.row}>
        <View style={styles.main}>
          {target.readOnly ? null : <SessionGitConflict />}
          <SessionColumn side={side} startupAttemptId={inlineStartupId} />
        </View>
        {side ? <SessionSidePanel compact={compact} /> : null}
      </View>
    </View>
  );
}

function SessionColumn({
  side,
  startupAttemptId,
}: {
  side: boolean;
  startupAttemptId: string | null;
}): ReactElement {
  const {
    target: { readOnly, sessionKey, sideChat },
    archive,
    closing,
    focusPendingInput,
  } = useSessionRoute();
  const { openSubagent } = useChildNavigation();
  const [latestSignal] = useState(createJumpToLatestSignal);
  const [opensWithKeyboard] = useState(() => takesComposerFocus(sessionKey));
  // The Android keyboard animation can retain a list mounted with its container.
  // Measure on attach so the reply appears before the first frame. onLayout tracks resizes.
  const measureBeforeTranscript = Platform.OS === "android" && sideChat !== undefined;
  const [measured, setMeasured] = useState(!measureBeforeTranscript);
  const [composerHeight, setComposerHeight] = useState(0);
  const measureColumn = useCallback((view: ComponentRef<typeof View> | null) => {
    if (!view) return;
    setComposerHeight(composerBoundingHeight(view.getBoundingClientRect().height));
    setMeasured(true);
  }, []);
  const Transcript = readOnly && !sideChat ? ReadOnlySessionTranscript : LiveSessionTranscript;
  const transcript = archive ? (
    <ArchivedSessionTranscript
      history={archive}
      latestSignal={latestSignal}
      onOpenSubagent={openSubagent}
    />
  ) : (
    <Transcript
      latestSignal={latestSignal}
      onOpenSubagent={openSubagent}
      startupAttemptId={startupAttemptId}
    />
  );
  return (
    <KeyboardInsetView
      style={styles.column}
      bottomSafeArea={readOnly}
      barSafeArea={!readOnly}
      opensWithKeyboard={opensWithKeyboard}
    >
      <View
        ref={measureBeforeTranscript ? measureColumn : undefined}
        style={styles.column}
        onLayout={(event) =>
          setComposerHeight(composerBoundingHeight(event.nativeEvent.layout.height))
        }
      >
        <View style={styles.transcript}>{measured ? transcript : null}</View>
        {readOnly ? (
          <>
            {sideChat && !archive && !closing ? <SessionLoaders /> : null}
            <SessionRuntimeStatus />
            {side ? null : <SessionTodosPanel variant="inline" />}
          </>
        ) : (
          <SessionInputArea
            side={side}
            availableHeight={composerHeight}
            focusPendingInput={focusPendingInput}
            onSent={latestSignal.emit}
          />
        )}
      </View>
    </KeyboardInsetView>
  );
}

/**
 * The bottom stack scrolls as one unit when the keyboard leaves little room above it. The requests
 * and queued messages that the app has show with the screen. Only later ones fade in.
 */
function SessionInputArea({
  side,
  availableHeight,
  focusPendingInput,
  onSent,
}: {
  side: boolean;
  availableHeight: number;
  focusPendingInput: boolean;
  onSent: () => void;
}): ReactElement {
  const { height } = useWindowDimensions();
  const { archive, closing } = useSessionRoute();
  // A preloaded screen loads nothing before its push.
  const { isPreloaded } = useRoute();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const target = useSessionTarget();
  const worktreeIssue = useWorktreeIssue(
    target.workspace.workspaceId,
    target.owner.kind === "task" ? target.owner.taskId : null,
    target.worktreeUnavailable,
  );
  return (
    <KeyboardInputScroll
      scrollRef={scrollRef}
      style={{ maxHeight: Math.round(height * MAX_INPUT_AREA_HEIGHT_SHARE) }}
    >
      <LayoutAnimationConfig skipEntering>
        {worktreeIssue && !target.readOnly ? (
          <SessionWorktreeNotice key={worktreeIssue.taskId} {...worktreeIssue} />
        ) : (
          <SessionResumeNotice />
        )}
        <SessionPendingInput focus={focusPendingInput} scrollRef={scrollRef} />
        {archive || closing || isPreloaded ? null : <SessionLoaders />}
        <SessionRuntimeStatus />
        {side ? null : <SessionTodosPanel variant="inline" />}
        <SessionComposer onSent={onSent} availableHeight={availableHeight} />
      </LayoutAnimationConfig>
    </KeyboardInputScroll>
  );
}

const styles = StyleSheet.create((theme, rt) => ({
  hidden: { display: "none" },
  backHint: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingHorizontal: theme.space.lg,
  },
  overlay: {
    position: "absolute",
    inset: 0,
    backgroundColor: theme.colors.background,
    boxShadow: theme.shadows.raised,
  },
  alertContent: { paddingHorizontal: theme.space.md },
  alert: {
    minHeight: theme.touchTarget,
    marginVertical: theme.space.xs,
    marginHorizontal: theme.space.sm,
    paddingHorizontal: theme.space.md,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    borderRadius: theme.radius.md,
    borderWidth: theme.hairline,
    borderColor: theme.desktop.input,
    backgroundColor: theme.desktop.chatSurface,
  },
  compactAlert: {
    width: 180,
    marginHorizontal: theme.space.xs,
    paddingHorizontal: theme.space.sm,
    paddingVertical: theme.space.xs,
  },
  alertLine: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
  },
  alertTitle: { flexShrink: 1 },
  childPane: { borderLeftColor: theme.desktop.border, borderLeftWidth: theme.hairline },
  // No navigation bar lies above this pane on Android.
  missing: {
    padding: theme.space.md,
    paddingTop: theme.space.md + (Platform.OS === "android" ? rt.insets.top : 0),
    gap: theme.space.md,
  },
  row: { flex: 1, flexDirection: "row" },
  main: { flex: 1, minWidth: 0 },
  column: { flex: 1 },
  transcript: { flex: 1 },
}));
