import { RouteSessionTitle } from "@/features/session/header/session-header-title";
import { runnerPickerHint } from "@openducktor/frontend-core/connection/runner-selection";
import type { WorkspaceRecord } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { workspaceSessionDraftTitle } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { useNewWorkspaceSessionDraft } from "@openducktor/frontend-core/drafts/use-new-workspace-session-drafts";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import {
  findSavedWorkspaceStartupAttemptForDraft,
  savedWorkspaceRecordOf,
  startupIsPending,
} from "@openducktor/frontend-core/sessions/startup/startup-navigation";
import { useChatStart } from "@openducktor/frontend-core/sessions/startup/use-chat-start";
import {
  useStartupAttempt,
  useStartupAttemptsSelector,
} from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import {
  type NativeStackNavigationOptions,
  Stack,
  useFocusEffect,
  useNavigation,
  useRouter,
} from "expo-router";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useChatRecord } from "@/features/chats/use-chat-record";
import { SavedUnboundSessionMcpSection } from "@/features/session-mcp/session-mcp-editable-sheet";
import { InlineStartupLease } from "@/features/session-startup/inline-startup-lease";
import { PendingFirstMessage } from "@/features/session/transcript/pending-first-message";
import { TranscriptStartupTrace } from "@/features/session/transcript/transcript-notice";
import { closeScreen } from "@/navigation/close-screen";
import { startedDraftSessionRoute } from "@/navigation/routes";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { KEYBOARD_DISMISS_ON_DRAG } from "@/ui/keyboard-dismiss";
import { KeyboardInsetView } from "@/ui/keyboard-inset-view";
import { KeyboardInputScroll } from "@/ui/keyboard-input-scroll";
import { Screen } from "@/ui/screen";
import { LoadingState } from "@/ui/states";
import { Text } from "@/ui/text";
import { NewChatComposerDock, NewChatHeroView } from "./new-chat-composer-dock";
import { DraftModelOptionsSheet, NewChatOptionChips } from "./new-chat-options-sheet";
import {
  type NewChatDraftViewProps,
  type SavedUnboundState,
  useNewChatDraftController,
} from "./use-new-chat-draft-controller";

/** Recovery screen for a saved-but-unbound startup attempt opened from notifications or sessions. */
export function StartupAttemptRecoveryScreen({
  workspace,
  startupAttemptId,
}: {
  workspace: WorkspaceRecord;
  startupAttemptId: string;
}): ReactElement {
  const initialAttempt = useStartupAttempt(startupAttemptId);
  const savedRecord = savedWorkspaceRecordOf(initialAttempt);
  if (initialAttempt && savedRecord) {
    return (
      <SavedUnboundRecoveryView
        workspace={workspace}
        recovery={{
          record: savedRecord,
          attemptId: initialAttempt.id,
          submittedComposer: initialAttempt.submittedComposer ?? null,
        }}
      />
    );
  }
  return (
    <Screen>
      <Stack.Screen options={{ title: "Session" }} />
      <View style={styles.centered}>
        <Text variant="subhead" tone="secondary">
          Startup progress is no longer active. Check the Sessions tab to open this session.
        </Text>
      </View>
    </Screen>
  );
}

/** Replaces a retired draft screen with its bound workspace session once the screen has focus. */
function SavedBoundDraftRedirect({
  route,
  attemptId,
  title,
}: {
  route: NonNullable<ReturnType<typeof startedDraftSessionRoute>>;
  attemptId: string;
  title: string;
}): ReactElement {
  const { startupAttempts } = useClientConnection();
  const navigation = useNavigation();
  const router = useRouter();
  const replacedRef = useRef(false);

  const replaceIfFocused = useCallback(() => {
    if (replacedRef.current || !navigation.isFocused()) return;
    replacedRef.current = true;
    const attempt = startupAttempts.getAttempt(attemptId);
    if (attempt?.presentation === "notification") {
      startupAttempts.returnToInline(attemptId);
    }
    router.replace(route);
  }, [attemptId, navigation, route, router, startupAttempts]);

  useEffect(() => {
    replaceIfFocused();
  }, [replaceIfFocused]);

  useFocusEffect(
    useCallback(() => {
      replaceIfFocused();
    }, [replaceIfFocused]),
  );

  return (
    <Screen>
      <Stack.Screen options={{ title }} />
      <LoadingState label="Opening session" />
    </Screen>
  );
}

/**
 * Immediate pushed screen for creating a new workspace session. Keeps options and message text
 * as a frontend draft until the user sends the first valid message, then shows in-transcript
 * creation steps and transitions into the saved bound session.
 */
export function NewChatDraftScreen({
  workspace,
  draftId,
}: {
  workspace: WorkspaceRecord;
  draftId: string;
}): ReactElement {
  const connection = useClientConnection();
  const navigation = useNavigation();
  const router = useRouter();
  const draftStore = connection.drafts.newWorkspaceSessions;
  const draft = useNewWorkspaceSessionDraft(draftId);
  const savedAttemptForDraft = useStartupAttemptsSelector(
    useCallback(
      (attempts) => findSavedWorkspaceStartupAttemptForDraft(attempts, draftId),
      [draftId],
    ),
  );
  const [savedUnbound, setSavedUnbound] = useState<SavedUnboundState | null>(null);
  const isLaunching = useChatStart(draftId) !== null;
  const [opensSession, setOpensSession] = useState(false);
  const onOpenSession = useCallback(() => setOpensSession(true), []);
  // The save of the session removes the draft. Its view stays until the session takes its place.
  const [lastDraft, setLastDraft] = useState(draft);
  if (draft && draft !== lastDraft) setLastDraft(draft);
  const isStarting =
    opensSession ||
    isLaunching ||
    (savedAttemptForDraft !== null && startupIsPending(savedAttemptForDraft));
  const shownDraft = draft ?? (isStarting ? lastDraft : null);

  if (savedUnbound) {
    return <SavedUnboundRecoveryView workspace={workspace} recovery={savedUnbound} />;
  }

  if (!shownDraft) {
    if (savedAttemptForDraft) {
      const savedRecord = savedAttemptForDraft.ownership.target.record;
      const boundRoute = startedDraftSessionRoute(
        workspace.workspaceId,
        savedRecord,
        savedAttemptForDraft.id,
      );
      if (boundRoute) {
        return (
          <SavedBoundDraftRedirect
            route={boundRoute}
            attemptId={savedAttemptForDraft.id}
            title={workspaceSessionTitle(savedRecord)}
          />
        );
      }
      return (
        <SavedUnboundRecoveryView
          workspace={workspace}
          recovery={{
            record: savedRecord,
            attemptId: savedAttemptForDraft.id,
            submittedComposer: savedAttemptForDraft.submittedComposer ?? null,
          }}
        />
      );
    }

    return (
      <Screen>
        <Stack.Screen options={{ title: "New Session" }} />
        <View style={styles.centered}>
          <Text variant="subhead" tone="secondary" style={styles.centeredText}>
            This draft is no longer available.
          </Text>
          <View style={styles.missingActions}>
            <Button
              label="New Session"
              onPress={() => {
                const next = draftStore.createDraft(workspace.workspaceId);
                router.setParams({ workspaceId: workspace.workspaceId, draftId: next.id });
              }}
            />
            <Button label="Back" variant="outline" onPress={() => closeScreen(navigation)} />
          </View>
        </View>
      </Screen>
    );
  }

  return (
    <NewChatDraftView
      workspace={workspace}
      draft={shownDraft}
      onSavedUnbound={setSavedUnbound}
      opensSession={opensSession}
      onOpenSession={onOpenSession}
    />
  );
}

function StartupTranscriptScroll({
  attemptId,
  canContinueInBackground,
  dismissedNotice,
  submittedComposer,
  isNewMessage = false,
  recoveryControls,
}: {
  attemptId: string | null;
  canContinueInBackground: boolean;
  dismissedNotice?: string;
  submittedComposer: AgentChatComposerDraft | null;
  isNewMessage?: boolean;
  recoveryControls?: ReactNode;
}): ReactElement {
  const { startupAttempts } = useClientConnection();
  const navigation = useNavigation();
  return (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={styles.startupScroll}
      keyboardDismissMode={KEYBOARD_DISMISS_ON_DRAG}
      keyboardShouldPersistTaps="handled"
    >
      {attemptId ? (
        <TranscriptStartupTrace
          attemptId={attemptId}
          onContinueInBackground={
            canContinueInBackground
              ? () => {
                  startupAttempts.continueInBackground(attemptId);
                  closeScreen(navigation);
                }
              : undefined
          }
        />
      ) : dismissedNotice ? (
        <Text variant="subhead" tone="secondary">
          {dismissedNotice}
        </Text>
      ) : null}
      {recoveryControls}
      {submittedComposer ? (
        <PendingFirstMessage composer={submittedComposer} arrives={isNewMessage} />
      ) : null}
    </ScrollView>
  );
}

/** Keeps a saved-but-unbound session in place when post-save runtime preparation fails. */
function SavedUnboundRecoveryView({
  workspace,
  recovery,
}: {
  workspace: WorkspaceRecord;
  recovery: SavedUnboundState;
}): ReactElement {
  const navigation = useNavigation();
  const router = useRouter();
  const handedOffRef = useRef(false);
  const isHandedOff = useCallback(() => handedOffRef.current, []);
  const attempt = useStartupAttempt(recovery.attemptId);
  const liveRead = useChatRecord(workspace.workspaceId, recovery.record.id);

  const attemptRecord = savedWorkspaceRecordOf(attempt) ?? recovery.record;
  const boundRecord = liveRead.status === "ready" ? liveRead.record : attemptRecord;

  const tryHandoff = useCallback(() => {
    const boundRoute = startedDraftSessionRoute(
      workspace.workspaceId,
      boundRecord,
      recovery.attemptId,
    );
    if (!boundRoute || handedOffRef.current || !navigation.isFocused()) return;
    handedOffRef.current = true;
    router.replace(boundRoute);
  }, [boundRecord, navigation, recovery.attemptId, router, workspace.workspaceId]);

  useEffect(() => {
    tryHandoff();
  }, [tryHandoff]);

  useFocusEffect(
    useCallback(() => {
      tryHandoff();
    }, [tryHandoff]),
  );

  const submittedComposer = attempt?.submittedComposer ?? recovery.submittedComposer;

  const isAttemptPending = attempt !== null && startupIsPending(attempt);

  return (
    <Screen>
      <Stack.Screen options={{ title: workspaceSessionTitle(recovery.record) }} />
      <InlineStartupLease attemptId={recovery.attemptId} suppressBackground={isHandedOff} />
      <StartupTranscriptScroll
        attemptId={attempt ? recovery.attemptId : null}
        canContinueInBackground={isAttemptPending}
        dismissedNotice="Startup progress was dismissed. Return to the Sessions tab to inspect this session."
        submittedComposer={submittedComposer}
        recoveryControls={
          <SavedUnboundSessionMcpSection
            workspace={workspace}
            record={boundRecord}
            disabled={isAttemptPending}
          />
        }
      />
    </Screen>
  );
}

function NewChatDraftView(props: NewChatDraftViewProps): ReactElement {
  const { workspace } = props;
  const { runner, ui, startup, optionsModel, model, composer, actions } =
    useNewChatDraftController(props);
  const { discard } = actions;
  const { isStarting } = startup;
  const modelDisabled = startup.isReadOnly || !runner.choice.ready;
  const sendNotice = runnerPickerHint(composer.policy.sendBlockedReason);
  const choosingSuggestion = composer.trigger !== null && composer.suggestions.visible;
  const [availableHeight, setAvailableHeight] = useState(0);
  const sessionTitle = startup.showingTranscript
    ? workspaceSessionDraftTitle(props.draft, startup.submittedComposer)
    : null;
  const headerOptions = useMemo(
    (): NativeStackNavigationOptions => ({
      title: sessionTitle ?? "New Session",
      // The title of the session, so it does not move when the session takes this screen.
      headerTitle:
        sessionTitle === null
          ? "New Session"
          : () => <RouteSessionTitle title={sessionTitle} task={false} />,
      headerRight: () => (
        <IconButton
          icon="trash-2"
          color="label"
          accessibilityLabel="Discard draft"
          disabled={isStarting}
          onPress={discard}
        />
      ),
    }),
    [discard, isStarting, sessionTitle],
  );

  return (
    <Screen>
      <Stack.Screen options={headerOptions} />
      <InlineStartupLease attemptId={startup.attemptId} suppressBackground={startup.isHandedOff} />
      <KeyboardInsetView style={styles.fill} barSafeArea>
        <View
          style={styles.fill}
          onLayout={(event) => setAvailableHeight(event.nativeEvent.layout.height)}
        >
          {startup.showingTranscript ? (
            <StartupTranscriptScroll
              attemptId={startup.attemptId}
              canContinueInBackground={startup.isAttemptPending}
              submittedComposer={startup.submittedComposer}
              isNewMessage
            />
          ) : choosingSuggestion && !ui.preSaveError ? (
            <View style={styles.fill} />
          ) : (
            <NewChatHeroView
              title={
                hasRepository(workspace)
                  ? `Start a new session in ${workspace.workspaceName}`
                  : "Start a new session without a project"
              }
              preSaveError={ui.preSaveError}
              hostValidationError={ui.hostValidationError}
            />
          )}

          <KeyboardInputScroll revealEnd>
            {sendNotice ? (
              <Text
                variant="footnote"
                tone="secondary"
                accessibilityRole="text"
                style={styles.sendNotice}
              >
                {sendNotice}
              </Text>
            ) : null}
            {!startup.showingTranscript ? (
              <NewChatOptionChips
                runner={runner}
                workspace={workspace}
                workspaces={ui.workspaces}
                runtimeKind={model.runtimeKind}
                runtimeProfileId={model.runtimeProfileId ?? undefined}
                optionsModel={optionsModel}
                disabled={startup.isStarting}
                onSwitchWorkspace={actions.switchWorkspace}
              />
            ) : null}

            <NewChatComposerDock
              composer={composer}
              availableHeight={availableHeight}
              runtimeKind={model.runtimeKind}
              modelDisabled={modelDisabled}
              onOpenModelSheet={actions.openModelSheet}
              onSend={actions.send}
            />
          </KeyboardInputScroll>
        </View>
      </KeyboardInsetView>

      <DraftModelOptionsSheet
        runnerId={runner.choice.runnerId}
        visible={ui.modelSheetOpen}
        onClose={() => ui.setModelSheetOpen(false)}
        model={model}
        repoConfig={optionsModel.repoConfig}
        disabled={modelDisabled}
      />
    </Screen>
  );
}

const styles = StyleSheet.create((theme) => ({
  fill: { flex: 1 },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.space.md,
    padding: theme.space.xl,
  },
  centeredText: { textAlign: "center" },
  missingActions: { flexDirection: "row", gap: theme.space.sm },
  // A short transcript rests on the composer, as in the session that takes its place.
  startupScroll: { flexGrow: 1, justifyContent: "flex-end" },
  sendNotice: { paddingHorizontal: theme.space.md },
}));
