import type { ResolvedTaskCard } from "@openducktor/workflows";
import { matchesStartupScope } from "@openducktor/frontend-core/sessions/startup/startup-navigation";
import {
  type StartupAttempt,
  useStartupAttemptsSelector,
} from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import type { AgentChatRef } from "@openducktor/contracts";
import { SideChatContext } from "@openducktor/frontend-core/sessions/side-chats";
import { ChildNavigationContext, useChildNavigation, useSessionChildren } from "./child-navigation";
import { SessionChildHeader } from "./header/session-child-header";
import { SessionInteractionProvider } from "./session-interaction-provider";
import { sideChatSessionTarget, subagentSessionTarget } from "./session-owner-model";
import { SessionNoticeRow } from "./session-notice-row";
import { IconButton } from "@/ui/icon-button";
import { Text } from "@/ui/text";
import { type ComponentRef, memo, type ReactElement, useCallback, useRef, useState } from "react";
import { type ScrollView, useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SessionComposer } from "@/features/composer/session-composer";
import { InlineStartupLease } from "@/features/session-startup/inline-startup-lease";
import { KeyboardInsetView } from "@/ui/keyboard-inset-view";
import { KeyboardInputScroll } from "@/ui/keyboard-input-scroll";
import { Screen } from "@/ui/screen";
import { useCompactHeight, useWideLayout } from "@/ui/window-metrics";
import { SessionHeader } from "./header/session-header";
import { SessionResumeNotice } from "./header/session-resume-notice";
import { SessionSidePanel } from "./panels/session-side-panel";
import { SessionTodosPanel } from "./panels/session-todos-panel";
import { SessionPendingInput } from "./pending-input/session-pending-input";
import { SessionRuntimeStatus } from "./session-runtime-status";
import { SessionGitConflict } from "./session-git-conflict";
import { SessionLoaders } from "./session-loaders";
import {
  type SessionTarget,
  useFocusPendingInput,
  useRouteStartupAttemptId,
  useSessionTarget,
} from "./session-target";
import { LiveSessionTranscript, ReadOnlySessionTranscript } from "./session-transcript-source";
import { createJumpToLatestSignal } from "./transcript/jump-to-latest-signal";
import { PublishVisibleSession } from "./publish-visible-session";
import { SessionForkProvider, useSessionFork } from "./fork/session-fork";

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

/** Keep both providers mounted across a rotation, including the hidden parent on a phone. */
export const SessionView = memo(function SessionView({
  parent,
  task,
  initialSideChatId,
}: {
  parent: AgentChatRef | null;
  task: ResolvedTaskCard | null;
  initialSideChatId: string | undefined;
}): ReactElement {
  const target = useSessionTarget();
  const wide = useWideLayout();
  const taskClosed = target.owner.kind === "task" && (!task || task.status === "closed");
  const children = useSessionChildren(parent, initialSideChatId, taskClosed, wide);
  const { child, fullScreen, sideChats, navigation } = children;
  return (
    <Screen>
      <PublishVisibleSession target={target} />
      <ChildNavigationContext value={navigation}>
        <View style={styles.row}>
          <View style={[styles.main, fullScreen && styles.hidden]}>
            <SideChatContext value={sideChats}>
              <SessionForkProvider task={task}>
                <ParentSession key={target.sessionKey} split={child !== null} hidden={fullScreen} />
              </SessionForkProvider>
            </SideChatContext>
          </View>
          {child ? (
            <View style={[styles.main, wide && styles.childPane]}>
              <ChildSession model={children} />
            </View>
          ) : null}
        </View>
      </ChildNavigationContext>
    </Screen>
  );
});

function ChildSession({ model }: { model: ReturnType<typeof useSessionChildren> }): ReactElement {
  const parent = useSessionTarget();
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
  return (
    <SessionInteractionProvider
      target={childTarget}
      focusPendingInput={false}
      startupAttemptId={null}
      key={childTarget.sessionKey}
    >
      <SideChatContext value="child">
        <SessionChildHeader title={title} fullScreen={fullScreen} parentReadOnly={parentReadOnly} />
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

function ParentSession({ split, hidden }: { split: boolean; hidden: boolean }): ReactElement {
  const target = useSessionTarget();
  const fork = useSessionFork();
  const routeStartupAttemptId = useRouteStartupAttemptId();
  const preferredId = fork?.startupAttemptId ?? routeStartupAttemptId;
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
  const separator = matchedStartupKey?.indexOf("\0") ?? -1;
  const startupId =
    matchedStartupKey && separator !== -1 ? matchedStartupKey.slice(0, separator) : null;
  const inlineStartupId =
    matchedStartupKey && separator !== -1 && matchedStartupKey.slice(separator + 1) === "inline"
      ? startupId
      : null;
  const wide = useWideLayout();
  const compact = useCompactHeight();
  const side = !split && (wide || compact);
  return (
    <View style={styles.row}>
      <InlineStartupLease attemptId={startupId} />
      <View style={styles.main}>
        <SessionHeader showsRail={!side} hidden={hidden} />
        {target.readOnly ? null : <SessionGitConflict />}
        <SessionColumn side={side} startupAttemptId={inlineStartupId} />
      </View>
      {side ? <SessionSidePanel compact={compact} /> : null}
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
  const { readOnly, sideChat } = useSessionTarget();
  const { openSubagent } = useChildNavigation();
  const focusPendingInput = useFocusPendingInput();
  const [latestSignal] = useState(createJumpToLatestSignal);
  const [availableHeight, setAvailableHeight] = useState(0);
  const Transcript = readOnly && !sideChat ? ReadOnlySessionTranscript : LiveSessionTranscript;
  return (
    <KeyboardInsetView style={styles.column} bottomSafeArea={readOnly} barSafeArea={!readOnly}>
      <View
        style={styles.column}
        onLayout={(event) => setAvailableHeight(event.nativeEvent.layout.height)}
      >
        <View style={styles.transcript}>
          <Transcript
            latestSignal={latestSignal}
            onOpenSubagent={openSubagent}
            startupAttemptId={startupAttemptId}
          />
        </View>
        {readOnly ? (
          <>
            {sideChat ? <SessionLoaders /> : null}
            <SessionRuntimeStatus />
            {side ? null : <SessionTodosPanel variant="inline" />}
          </>
        ) : (
          <SessionInputArea
            side={side}
            availableHeight={availableHeight}
            focusPendingInput={focusPendingInput}
            onSent={latestSignal.emit}
          />
        )}
      </View>
    </KeyboardInsetView>
  );
}

/** The bottom stack scrolls as one unit when the keyboard leaves little room above it. */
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
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  return (
    <KeyboardInputScroll
      scrollRef={scrollRef}
      style={{ maxHeight: Math.round(height * MAX_INPUT_AREA_HEIGHT_SHARE) }}
    >
      <SessionResumeNotice />
      <SessionPendingInput focus={focusPendingInput} scrollRef={scrollRef} />
      <SessionLoaders />
      <SessionRuntimeStatus />
      {side ? null : <SessionTodosPanel variant="inline" />}
      <SessionComposer onSent={onSent} availableHeight={availableHeight} />
    </KeyboardInputScroll>
  );
}

const styles = StyleSheet.create((theme) => ({
  hidden: { display: "none" },
  childPane: { borderLeftColor: theme.desktop.border, borderLeftWidth: theme.hairline },
  missing: { padding: theme.space.md, gap: theme.space.md },
  row: { flex: 1, flexDirection: "row" },
  main: { flex: 1, minWidth: 0 },
  column: { flex: 1 },
  transcript: { flex: 1 },
}));
