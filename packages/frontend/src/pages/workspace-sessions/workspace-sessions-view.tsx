import { RunnerHistoryUnavailable } from "@/components/features/runners/runner-history-unavailable";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import {
  readableCheckout,
  readableWorkspace,
  type WorkspaceAccessRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useWorkspaceAccess } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { SessionChildTabsProvider } from "@/features/session-panels/session-child-tabs-provider";
import { useSessionChildTabs } from "@/features/session-panels/session-child-tabs";

import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { dropChatArchiveDrafts } from "@/components/features/agents/file-preview/use-retained-archive-file-draft";
import {
  type AgentChatRef,
  checkoutForRunner,
  workspaceSessionReadDirectory,
} from "@openducktor/contracts";
import { useBrowserPanelModel } from "@/features/browser";
import {
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { SetURLSearchParams } from "react-router";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import {
  BottomPanelSplit,
  BulkCloseDialog,
  type SessionPanelOwner,
  SessionPanelsRoot,
  type SessionPanelsModel,
  sessionPanelOwnerKey,
  type ToolTabKind,
  useSessionPanels,
} from "@/features/session-panels";
import { useOwnerHasUnsavedFiles } from "@/features/file-tabs/file-tab-registry";
import {
  FileTabsLeaveDialog,
  useFileTabsLeaveController,
  useFileTabsLeaveGuard,
} from "@/features/file-tabs/use-file-tabs-leave-controller";
import { useWorkspacePreviewTransitionGuard } from "@/components/layout/workspace-preview-transition-guard";
import { SessionNavigationError } from "@/features/session-navigation/session-navigation-error";
import type { SessionNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { usePublishVisibleSessionTarget } from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import {
  OnSessionViewHide,
  WhileSessionViewShown,
} from "@/features/session-navigation/session-view-visibility";
import { useSharedValue } from "@openducktor/frontend-core/lib/use-shared-value";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { workspaceSessionIdentity } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  useArchiveWorkspaceSession,
  useWorkspaceSessionClosing,
} from "@openducktor/frontend-core/workspace-sessions/use-archive-workspace-session";
import { workspaceSessionRoleKindLabel } from "@openducktor/frontend-core/workspace-sessions/workspace-session-role-label";
import { useOpenNewWorkspaceSession } from "@/features/session-navigation/use-open-new-workspace-session";
import type { ActiveWorkspace } from "@/types/state-slices";
import type { BrowserTabOwner, WorkspaceSession } from "@openducktor/contracts";
import { useRunnerDraftTools } from "@openducktor/frontend-core/queries/runners";
import {
  type SessionSubject,
  sessionWorkFolder,
  sessionSubjectId,
  type SessionWorkFolder,
} from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import { useSessionSubjectRunner } from "@openducktor/frontend-core/workspace-sessions/use-session-subject-runner";
import { useSessionDraftToolItems } from "@/features/session-drafts/use-session-draft-tool-items";
import {
  WorkspaceSessionContent,
  WorkspaceSessionReadModelNotice,
} from "./workspace-session-content";
import { TERMINAL_PANEL_SPLIT_IDS } from "./workspace-session-panel-split-ids";
import { WorkspaceSessionDraftPane } from "./workspace-session-draft-view";
import { useWorkspaceSessionDraftActions } from "./use-workspace-session-draft-actions";
import type { WorkspaceSessionDraftViewProps } from "./use-workspace-session-draft-controller";
import { WorkspaceSessionEmptyState } from "./workspace-session-empty-state";
import {
  type ArchiveSessionFiles,
  WorkspaceSessionArchiveDialog,
} from "./workspace-session-archive-dialog";
import { SessionViewControls } from "@/components/features/agents/session-view-controls";
import { SessionRepoActions } from "@/components/features/repository-actions/session-repo-actions";
import { SessionDetailsOverlay } from "@/components/features/agents/session-details-overlay";
import {
  openSessionDiffsPanel,
  useCachedRuntimeModelCatalog,
  useCachedSessionGitSummary,
} from "@/components/features/agents/session-details-data";
import type { SessionMcpControlProps } from "@/components/features/agents/session-mcp/session-mcp-control";
import { useSavedDraftMcpOverrides } from "@openducktor/frontend-core/session-mcp/use-saved-draft-mcp-overrides";
import { useSelectedSessionContextUsage } from "@openducktor/frontend-core/sessions/composer/context-usage/use-selected-session-context-usage";
import { useAgentSessionField } from "@openducktor/frontend-core/sessions/session-store-hooks";
import { useWorkspaceSessionStartupPending } from "@openducktor/frontend-core/sessions/startup/use-startup-attempts";
import { toast } from "sonner";
import { WorkspaceSessionPullRequestMergeChoice } from "./workspace-session-pull-request-merge-choice";
import { type HeaderChromeReveal, WorkspaceSessionHeader } from "./workspace-session-header";
import { useWorkspaceSessionTerminals } from "./use-workspace-session-terminals";
import { replaceEqualDeep } from "@tanstack/react-query";
import { useMountedRef } from "@openducktor/frontend-core/lib/use-mounted-ref";
import {
  useHandedOffSessionState,
  useWorkspaceSessionDraftLifecycle,
} from "./use-workspace-session-draft-lifecycle";
import { useWorkspaceSessionSelection } from "./use-workspace-session-selection";
import { useVisibleSessionId } from "./use-visible-session-id";
import {
  PageToolDetailsProvider,
  usePageToolDetails,
} from "@/features/session-panels/page-tool-details";
import { ComposerTerminalTargetProvider } from "@/components/features/agents/agent-chat/agent-chat-terminal-target";

export type WorkspaceSessionsViewState = {
  workspace: ActiveWorkspace;
  sessions: WorkspaceSession[];
  recordsError: Error | null;
  searchParams: URLSearchParams;
  locationKey: string;
  navigationType: "POP" | "PUSH" | "REPLACE";
};
type WorkspaceSessionsProps = WorkspaceSessionsViewState & {
  isActive: boolean;
  setSearchParams: SetURLSearchParams;
  retryRecords: () => void;
};

/** The folder that the tools of a session or its draft use now. */
const subjectWorkFolder = (
  subject: SessionSubject | null,
  access: WorkspaceAccessRef | null,
  runnerReason: string | null,
): SessionWorkFolder =>
  subject === null || (subject.kind === "draft" && access === null)
    ? { kind: "unavailable", reason: runnerReason ?? "Select a runner for this session first." }
    : sessionWorkFolder(subject, access?.repoPath ?? "");

/** A session without a repository has no changes to show, so its right panel opens on Files. */
const SESSION_FOLDER_PANELS = {
  defaultRightSelection: "files",
  unavailableKinds: new Set<ToolTabKind>(["diffs"]),
} as const;

function useWorkspaceChatPanels(
  workspace: ActiveWorkspace,
  /** The session or the draft whose panels show, a stable object, or null. */
  subject: SessionSubject | null,
  runnerId: string | null,
  folder: SessionWorkFolder,
) {
  const selected = subject?.kind === "session" ? subject.record : null;
  const selectedId = selected?.id ?? null;
  // The session takes the ID of its draft, so the panels keep their owner when the session starts.
  const ownerId = subject && sessionSubjectId(subject);
  const isDraft = subject?.kind === "draft";
  const terminals = useWorkspaceSessionTerminals({ workspace, subject, runnerId, folder });
  const panelOwner = useMemo<Extract<SessionPanelOwner, { kind: "chat" }> | null>(
    () =>
      ownerId === null
        ? null
        : { kind: "chat", workspaceId: workspace.workspaceId, sessionId: ownerId },
    [ownerId, workspace.workspaceId],
  );
  const browserOwner = useMemo<BrowserTabOwner | null>(
    () =>
      ownerId === null
        ? null
        : { kind: "workspace_session", workspaceId: workspace.workspaceId, sessionId: ownerId },
    [ownerId, workspace.workspaceId],
  );
  const browser = useBrowserPanelModel(browserOwner, ownerId === null ? null : runnerId);
  const toolDetails = usePageToolDetails(selectedId);
  const childParent = useMemo<AgentChatRef | null>(
    () =>
      selectedId === null
        ? null
        : { kind: "workspace_session", workspaceId: workspace.workspaceId, sessionId: selectedId },
    [selectedId, workspace.workspaceId],
  );
  const childIdentity = useStableAgentSessionIdentity(
    selected && workspaceSessionIdentity(selected),
  );
  const childTabs = useSessionChildTabs(
    childParent,
    childIdentity,
    selected?.archivedAt != null,
    selected?.handoff?.links,
  );
  const panels = useSessionPanels({
    // A side chat and a subagent need a saved parent session.
    ...(!isDraft && { children: childTabs }),
    ...(!hasRepository(workspace) && SESSION_FOLDER_PANELS),
    owner: panelOwner,
    selectionKey: "chat",
    terminals,
    browser,
    toolCallTab: toolDetails.toolCallTab,
  });
  useSessionDraftToolItems({
    draft: isDraft ? panelOwner : null,
    terminals,
    browser,
    openFiles: panels.files.openFiles,
  });
  return { panels, panelOwner, childTabs, toolDetails };
}

// The page joins the navigation, draft, archive, and panel state of each Workspace Session.
// react-doctor-disable-next-line react-doctor/no-high-complexity-react-function
export const WorkspaceSessions = memo(function WorkspaceSessions({
  workspace,
  sessions,
  recordsError,
  searchParams,
  locationKey,
  navigationType,
  isActive,
  setSearchParams,
  retryRecords,
}: WorkspaceSessionsProps): ReactElement {
  const openNewWorkspaceSession = useOpenNewWorkspaceSession();
  const { run: guardWorkspaceChange, cancelPending } = useWorkspacePreviewTransitionGuard();
  const archiveCloseAutoFocusRef = useRef<((event: Event) => void) | null>(null);
  const mounted = useMountedRef();
  const {
    isLive,
    sessionId,
    changingSession,
    draftId,
    updateNavigation,
    matchingDraftId,
    draftOptions,
    handedOffSession,
    setHandedOffSession,
    handleSwitchDraftWorkspace,
    handleSwitchDraftRunner,
    handleSavedDraftRecord,
  } = useWorkspaceSessionDraftLifecycle({
    workspaceId: workspace.workspaceId,
    locationKey,
    navigationType,
    searchParams,
    setSearchParams,
    isActive,
    sessions,
    mounted,
  });
  const isDraftMode = draftId !== null;
  const effectiveSessions = useMemo(
    () =>
      handedOffSession?.record &&
      handedOffSession.workspaceId === workspace.workspaceId &&
      !sessions.some((entry) => entry.id === handedOffSession.id)
        ? [handedOffSession.record, ...sessions]
        : sessions,
    [handedOffSession, sessions, workspace.workspaceId],
  );

  const {
    selected: requestedSelected,
    missingSessionId,
    navigationPersistenceError,
    navigationPersistenceOperation,
    retryNavigationPersistence,
    isRetryingNavigationPersistence,
  } = useWorkspaceSessionSelection({
    workspaceId: workspace.workspaceId,
    sessions: effectiveSessions,
    requestedSessionId: sessionId,
    isActive,
    draftActive: isDraftMode,
  });
  const requestedSelectedId = isDraftMode ? null : (requestedSelected?.id ?? null);
  const { visibleSelectedId, leaveRemovedChat, completeArchive } = useVisibleSessionId(
    requestedSelectedId,
    guardWorkspaceChange,
    updateNavigation,
    cancelPending,
    workspace.workspaceId,
  );
  const archiveCompleted = useCompletedArchiveLeave({
    workspace,
    archiveSessionId: sessionId === undefined ? visibleSelectedId : sessionId,
    sessions: effectiveSessions,
    isActive: isActive && !isDraftMode,
    cancelPending,
    completeArchive,
  });
  const resolvedSelected = useVisibleSessionRecord(
    workspace.workspaceId,
    effectiveSessions,
    visibleSelectedId,
    requestedSelected,
  );
  const selected = isDraftMode ? null : resolvedSelected;
  const selectedId = selected?.id ?? null;
  const closing = useWorkspaceSessionClosing(workspace.workspaceId, selectedId);
  const { headerChromeReveal, startupTitleFallback } = useHandedOffSessionState(
    workspace.workspaceId,
    selectedId,
    isDraftMode,
    handedOffSession,
    setHandedOffSession,
  );
  const { workspaceId } = workspace;
  const subject = useMemo<SessionSubject | null>(() => {
    if (matchingDraftId !== null && draftOptions)
      return { kind: "draft", draft: { id: matchingDraftId, workspaceId, options: draftOptions } };
    return selected && { kind: "session", record: selected };
  }, [draftOptions, matchingDraftId, selected, workspaceId]);
  const subjectRunner = useSessionSubjectRunner(workspace, subject);
  const { choice, target } = subjectRunner;
  const runner = useMemo<SubjectRunner>(() => ({ choice, target }), [choice, target]);
  const supportsDraftTools = useRunnerDraftTools(choice.runnerId);
  // A start saves its session some times, and the panels render again only for a new folder.
  const folder = useSharedValue(
    useMemo(
      () => subjectWorkFolder(subject, readableWorkspace(target), choice.reason),
      [choice.reason, subject, target],
    ),
  );
  const { panels, panelOwner, childTabs, toolDetails } = useWorkspaceChatPanels(
    workspace,
    // An older host runs no terminal or web page for a draft, so the draft has no panels there.
    subject?.kind === "draft" && !supportsDraftTools ? null : subject,
    choice.runnerId,
    folder,
  );
  const repoPath = subject
    ? (checkoutForRunner(workspace, choice.runnerId)?.repoPath ?? null)
    : null;
  const fileTabsLeave = useChatFileTabsLeave(workspace, repoPath, panelOwner, leaveRemovedChat);
  useEffect(() => {
    if (
      !isDraftMode &&
      !navigationPersistenceError &&
      missingSessionId === null &&
      sessionId !== requestedSelectedId
    )
      updateNavigation({ sessionId: requestedSelectedId });
  }, [
    isDraftMode,
    navigationPersistenceError,
    missingSessionId,
    requestedSelectedId,
    sessionId,
    updateNavigation,
  ]);
  const visibleTarget = useMemo<SessionNavigationTarget | null>(() => {
    if (matchingDraftId !== null) {
      return {
        kind: "workspace_session_draft",
        workspaceId: workspace.workspaceId,
        draftId: matchingDraftId,
      };
    }
    return selectedId === null
      ? null
      : { kind: "workspace_session", workspaceId: workspace.workspaceId, sessionId: selectedId };
  }, [matchingDraftId, selectedId, workspace.workspaceId]);
  usePublishVisibleSessionTarget(
    !isLive || navigationPersistenceError ? null : visibleTarget,
    selected ? workspaceSessionIdentity(selected) : null,
  );
  const { archive, archiveTarget, setArchiveTarget, beginArchive } = useWorkspaceSessionArchive({
    workspace,
    isActive,
    selectedId,
    guardWorkspaceChange,
  });
  const handleCreate = useCallback(() => {
    openNewWorkspaceSession(workspace.workspaceId);
  }, [openNewWorkspaceSession, workspace.workspaceId]);
  // The content below is memoized, so these props keep their identity while nothing changes.
  const { bottomToggle, rightToggle } = panels;
  const viewControls = useMemo(
    () => <SessionViewControls bottom={bottomToggle} right={rightToggle} />,
    [bottomToggle, rightToggle],
  );
  const dismissMissing = useCallback(
    () => updateNavigation({ sessionId: null }),
    [updateNavigation],
  );
  const { onDiscard, onSwitchWorkspace, onSwitchRunner, switchQuestion } =
    useWorkspaceSessionDraftActions({
      workspaceId: workspace.workspaceId,
      draftId: matchingDraftId,
      isBottomPanelOpen: bottomToggle.isOpen,
      onMoveToWorkspace: handleSwitchDraftWorkspace,
      onMoveToRunner: handleSwitchDraftRunner,
    });
  const draftActions = useMemo<WorkspaceSessionDraftActions>(
    () => ({
      supportsTools: supportsDraftTools,
      onDiscard,
      onSwitchWorkspace,
      onSwitchRunner,
      onSavedRecord: handleSavedDraftRecord,
    }),
    [handleSavedDraftRecord, onDiscard, onSwitchRunner, onSwitchWorkspace, supportsDraftTools],
  );
  const hasSessions = effectiveSessions.length > 0;
  const withRepository = hasRepository(workspace);
  const selection = useMemo(
    () => ({
      missingSessionId,
      changingSession: archiveCompleted || changingSession,
      onDismissMissing: dismissMissing,
      hasSessions,
      withRepository,
      onCreate: handleCreate,
    }),
    [
      archiveCompleted,
      changingSession,
      dismissMissing,
      handleCreate,
      hasSessions,
      missingSessionId,
      withRepository,
    ],
  );
  const archiveSelected = useCallback(
    (onCloseAutoFocus: (event: Event) => void) => {
      if (!selected) return;
      archiveCloseAutoFocusRef.current = onCloseAutoFocus;
      setArchiveTarget(selected);
    },
    [selected, setArchiveTarget],
  );
  const header = useMemo(
    () => ({
      onArchive: archiveSelected,
      isArchiving: archive.isPending || closing,
      chromeReveal: headerChromeReveal,
      startupTitleFallback,
    }),
    [archive.isPending, archiveSelected, closing, headerChromeReveal, startupTitleFallback],
  );
  if (navigationPersistenceError)
    return (
      <SessionNavigationError
        scopeLabel="Workspace sessions"
        repositoryPath={repoPath}
        error={navigationPersistenceError}
        operation={navigationPersistenceOperation}
        onRetry={retryNavigationPersistence}
        isPending={isRetryingNavigationPersistence}
      />
    );
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      <WorkspaceSessionReadModelNotice
        runnerId={(isDraftMode ? draftOptions?.runnerId : selected?.runnerId) ?? null}
      />
      <WorkspaceSessionRecordsRefreshNotice error={recordsError} onRetry={retryRecords} />
      {isDraftMode && matchingDraftId === null ? null : (
        <ComposerTerminalTargetProvider>
          <PageToolDetailsProvider details={toolDetails}>
            <SessionChildTabsProvider tabs={childTabs}>
              <WorkspaceSessionActiveContent
                workspace={workspace}
                runner={runner}
                subject={subject}
                folder={folder}
                draftActions={draftActions}
                isActive={isActive}
                panels={panels}
                viewControls={viewControls}
                selection={selection}
                header={header}
              />
            </SessionChildTabsProvider>
          </PageToolDetailsProvider>
        </ComposerTerminalTargetProvider>
      )}
      <OnSessionViewHide
        onHide={() => {
          if (archiveTarget !== null) setArchiveTarget(null);
        }}
      />
      <WhileSessionViewShown>
        <FileTabsLeaveDialog
          dialog={fileTabsLeave.dialog}
          onShowFile={(file) => panels.files.open(file, { focus: true })}
        />
        <BulkCloseDialog model={switchQuestion} onConfirm={switchQuestion.onConfirm} />
        <WorkspaceSessionDialogs
          key={workspace.workspaceId}
          workspace={workspace}
          archiveTarget={archiveTarget}
          archivePending={archive.isPending}
          onArchiveCloseAutoFocus={(event) => archiveCloseAutoFocusRef.current?.(event)}
          onArchive={beginArchive}
          onArchiveClose={() => {
            setArchiveTarget(null);
          }}
        />
      </WhileSessionViewShown>
    </div>
  );
});

/** Leaves a shown session whose background archive ended. True while the session is archived. */
function useCompletedArchiveLeave({
  workspace,
  archiveSessionId,
  sessions,
  isActive,
  cancelPending,
  completeArchive,
}: {
  workspace: ActiveWorkspace;
  archiveSessionId: string | null;
  sessions: readonly WorkspaceSession[];
  isActive: boolean;
  cancelPending: () => void;
  completeArchive: (nextSessionId: string | null) => void;
}): boolean {
  const { backgroundOperations } = useClientConnection();
  const hasCompletedArchive = () =>
    archiveSessionId !== null &&
    backgroundOperations.hasCompletedArchive(workspace, archiveSessionId);
  const archiveCompleted = useSyncExternalStore(
    backgroundOperations.subscribe,
    hasCompletedArchive,
    hasCompletedArchive,
  );
  useEffect(() => {
    if (
      !isActive ||
      !archiveCompleted ||
      archiveSessionId === null ||
      sessions.some((record) => record.id === archiveSessionId)
    )
      return;
    if (!backgroundOperations.consumeCompletedArchive(workspace, archiveSessionId)) return;
    cancelPending();
    completeArchive(sessions[0]?.id ?? null);
  }, [
    archiveCompleted,
    archiveSessionId,
    backgroundOperations,
    cancelPending,
    completeArchive,
    sessions,
    isActive,
    workspace,
  ]);
  return archiveCompleted;
}

/** A failed chat-list refresh shows beside the chats, which stay usable. */
function WorkspaceSessionRecordsRefreshNotice({
  error,
  onRetry,
}: {
  error: Error | null;
  onRetry: () => void;
}): ReactElement | null {
  if (!error) return null;
  return (
    <div role="alert" className="flex items-center gap-3 border-b border-border p-3 text-sm">
      <span className="flex-1 text-destructive">
        Could not refresh sessions: {errorMessage(error)}
      </span>
      <Button size="sm" variant="outline" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

type WorkspaceSessionActiveSelection = {
  missingSessionId: string | null;
  changingSession: boolean;
  onDismissMissing: () => void;
  hasSessions: boolean;
  withRepository: boolean;
  onCreate: () => void;
};

function WorkspaceSessionPlaceholder({
  missingSessionId,
  changingSession,
  onDismissMissing,
  ...emptyState
}: WorkspaceSessionActiveSelection) {
  if (missingSessionId === null) return <WorkspaceSessionEmptyState {...emptyState} />;
  if (changingSession)
    return (
      <p role="status" className="p-6 text-muted-foreground">
        Loading sessions…
      </p>
    );
  return <WorkspaceSessionUnavailable onDismiss={onDismissMissing} />;
}

type WorkspaceSessionActiveHeader = {
  onArchive: (onCloseAutoFocus: (event: Event) => void) => void;
  isArchiving: boolean;
  chromeReveal: HeaderChromeReveal;
  startupTitleFallback: string | null;
};

type WorkspaceSessionDraftActions = Pick<
  WorkspaceSessionDraftViewProps,
  "supportsTools" | "onDiscard" | "onSwitchWorkspace" | "onSwitchRunner" | "onSavedRecord"
>;

type SubjectRunner = Pick<ReturnType<typeof useSessionSubjectRunner>, "choice" | "target">;

const WorkspaceSessionActiveContent = memo(function WorkspaceSessionActiveContent({
  workspace,
  runner,
  subject,
  folder,
  draftActions,
  isActive,
  panels,
  viewControls,
  selection,
  header,
}: {
  workspace: ActiveWorkspace;
  runner: SubjectRunner;
  subject: SessionSubject | null;
  folder: SessionWorkFolder;
  draftActions: WorkspaceSessionDraftActions;
  isActive: boolean;
  panels: SessionPanelsModel;
  viewControls: ReactNode;
  selection: WorkspaceSessionActiveSelection;
  header: WorkspaceSessionActiveHeader;
}): ReactElement {
  const { choice: owner, target } = runner;
  const selected = subject?.kind === "session" ? subject.record : null;
  const draftId = subject?.kind === "draft" ? subject.draft.id : null;
  const isChatActive =
    isActive && subject !== null && !header.isArchiving && (draftId !== null || owner.ready);
  // The draft view gives the header, because its title and actions follow the first send.
  const [draftHeaderSlot, setDraftHeaderSlot] = useState<HTMLDivElement | null>(null);
  const draftMain = useMemo(
    () =>
      draftId !== null && (
        <WorkspaceSessionDraftPane
          key={draftId}
          workspace={workspace}
          draftId={draftId}
          headerSlot={draftHeaderSlot}
          viewControls={draftActions.supportsTools ? viewControls : null}
          {...draftActions}
        />
      ),
    [draftId, draftActions, draftHeaderSlot, viewControls, workspace],
  );
  const runnerId = selected && owner.ready ? selected.runnerId : null;
  const repoActions = useMemo(
    () =>
      runnerId ? (
        <SessionRepoActions
          runnerId={runnerId}
          workspace={workspace}
          terminal={{
            startBlockedReason: panels.startBlockedReason,
            onRunAction: panels.runAction,
          }}
        />
      ) : null,
    [panels.runAction, panels.startBlockedReason, runnerId, workspace],
  );
  const mcpControl = useMemo(
    () =>
      selected && owner.ready ? (
        <WorkspaceSessionDetails workspace={workspace} record={selected} panels={panels} />
      ) : null,
    [owner.ready, panels, selected, workspace],
  );
  return (
    <>
      {draftId !== null && <div ref={setDraftHeaderSlot} className="shrink-0" />}
      {/* Keep the header mounted directly so warm switches do not tear down its effects. */}
      {selected && (
        <WorkspaceSessionHeader
          key={selected.id}
          workspace={workspace}
          record={selected}
          owner={owner}
          repoActions={repoActions}
          mcpControl={mcpControl}
          viewControls={owner.ready ? viewControls : null}
          onArchive={header.onArchive}
          isArchiving={header.isArchiving}
          chromeReveal={header.chromeReveal}
          startupTitleFallback={header.startupTitleFallback}
        />
      )}
      {selected && !owner.ready ? (
        <RunnerHistoryUnavailable
          owner={owner}
          identity={{ workspaceId: workspace.workspaceId, workspaceSessionId: selected.id }}
        />
      ) : subject ? (
        <WorkspaceSessionContent
          workspace={workspace}
          runner={target}
          subject={subject}
          folder={folder}
          draftMain={draftMain}
          isActive={isChatActive}
          panels={panels}
        />
      ) : (
        <SessionPanelsRoot panels={panels} isActive={isChatActive}>
          <BottomPanelSplit
            ids={TERMINAL_PANEL_SPLIT_IDS}
            model={panels.bottom}
            className="min-h-0 min-w-0 flex-1 overflow-hidden"
            mainClassName="flex h-full min-h-0 flex-col"
          >
            <WorkspaceSessionPlaceholder {...selection} />
          </BottomPanelSplit>
        </SessionPanelsRoot>
      )}
    </>
  );
});

const findCatalogModelEntry = (
  catalog: ReturnType<typeof useCachedRuntimeModelCatalog>,
  selectedModel: { readonly providerId: string; readonly modelId: string } | null | undefined,
) => {
  if (!catalog || !selectedModel) return null;
  return (
    catalog.models.find(
      (model) =>
        model.providerId === selectedModel.providerId && model.modelId === selectedModel.modelId,
    ) ?? null
  );
};

const WorkspaceSessionDetails = memo(function WorkspaceSessionDetails({
  workspace,
  record,
  panels,
}: {
  workspace: ActiveWorkspace;
  record: WorkspaceSession;
  panels: SessionPanelsModel;
}): ReactElement {
  const identity = useMemo(() => workspaceSessionIdentity(record), [record]);
  // Field reads: streamed text and other session changes do not render the details again.
  const sessionSelectedModel = useAgentSessionField(identity, "selectedModel");
  const sessionContextUsage = useAgentSessionField(identity, "contextUsage");
  const mcpNotices = useAgentSessionField(identity, "mcpNotices");
  const isStartupPending = useWorkspaceSessionStartupPending(workspace.workspaceId, record.id);
  const reportSaveError = useCallback((message: string) => {
    toast.error("Could not update MCP servers", { description: message });
  }, []);
  const draftMcp = useSavedDraftMcpOverrides({
    workspace,
    record,
    disabled: identity !== null || record.archivedAt !== null || isStartupPending,
    onSaveError: reportSaveError,
  });
  const { workingDirectory } = record.executionTarget;
  const access = useWorkspaceAccess(workspace, record.runnerId);
  const isWorktree = record.executionTarget.kind === "local_worktree";
  const fallbackBranch =
    record.executionTarget.kind === "local_worktree" ? record.executionTarget.branchName : null;
  const gitSummary = useCachedSessionGitSummary({
    checkout: readableCheckout(access),
    workingDirectory,
    fallbackBranch,
  });
  const catalog = useCachedRuntimeModelCatalog({
    runnerId: record.runnerId,
    workspaceId: workspace.workspaceId,
    runtimeKind: record.runtimeKind,
    runtimeProfileId: record.runtimeProfileId,
    workingDirectory,
  });
  const selectedModel = sessionSelectedModel ?? record.selectedModel;
  const selectedModelEntry = findCatalogModelEntry(catalog, selectedModel);
  const resolvedContextUsage = useSelectedSessionContextUsage({
    contextUsage: sessionContextUsage,
    catalog,
    selectedModelEntry,
  });
  const usage = resolvedContextUsage ?? sessionContextUsage;
  const totalTokens = usage?.totalTokens;
  const contextWindow = usage?.contextWindow;
  const outputLimit = usage?.outputLimit;
  const contextUsage = useMemo(
    () => (totalTokens === undefined ? null : { totalTokens, contextWindow, outputLimit }),
    [contextWindow, outputLimit, totalTokens],
  );
  const handleOpenDiffs = useCallback(() => {
    openSessionDiffsPanel(panels);
  }, [panels]);
  const readonlyMcp = useMemo<SessionMcpControlProps | null>(
    () =>
      identity === null
        ? null
        : {
            mode: "readonly",
            session: { workspaceId: workspace.workspaceId, ...identity },
            mcpNotices,
          },
    [identity, mcpNotices, workspace.workspaceId],
  );
  const mcp: SessionMcpControlProps = readonlyMcp ?? {
    mode: "editable",
    workspace: access,
    runtimeKind: record.runtimeKind,
    runtimeProfileId: record.runtimeProfileId,
    target: { workingDirectory: workspaceSessionReadDirectory(record) },
    overrides: draftMcp.overrides,
    onChangeOverrides: (next) => {
      void draftMcp.saveDraftMcpServers(next).catch(() => undefined);
    },
    disabled: isStartupPending || record.archivedAt !== null,
  };

  const pullRequestMergeChoice = useMemo(
    () => (
      <WorkspaceSessionPullRequestMergeChoice workspaceId={workspace.workspaceId} record={record} />
    ),
    [record, workspace.workspaceId],
  );

  return (
    <SessionDetailsOverlay
      runnerId={record.runnerId}
      roleLabel={record.roleSnapshot?.name ?? null}
      roleKindLabel={
        record.roleSnapshot ? workspaceSessionRoleKindLabel(record.roleSnapshot) : null
      }
      workingDirectory={workingDirectory}
      isWorktree={isWorktree}
      branchName={fallbackBranch}
      gitSummary={gitSummary}
      onOpenDiffs={handleOpenDiffs}
      externalSessionId={record.externalSessionId}
      contextUsage={contextUsage}
      mcp={mcp}
      pullRequestMergeChoice={pullRequestMergeChoice}
    />
  );
});

function WorkspaceSessionUnavailable({ onDismiss }: { onDismiss: () => void }): ReactElement {
  return (
    <section
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-panel p-6 text-center"
      role="alert"
    >
      <h1 className="text-lg font-semibold">This session is unavailable</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        The requested workspace session is archived, removed, or not in this workspace. Restore it
        from Archived sessions or choose another session.
      </p>
      <Button variant="outline" onClick={onDismiss}>
        Close
      </Button>
    </section>
  );
}

function useVisibleSessionRecord(
  workspaceId: string,
  sessions: WorkspaceSession[],
  visibleId: string | null,
  fallback: WorkspaceSession | null,
): WorkspaceSession | null {
  const visible = sessions.find((record) => record.id === visibleId) ?? null;
  const lastVisible = useRef<{ workspaceId: string; record: WorkspaceSession } | null>(null);
  useLayoutEffect(() => {
    if (visible) lastVisible.current = { workspaceId, record: visible };
  }, [visible, workspaceId]);
  const shown =
    visible ??
    (lastVisible.current?.workspaceId === workspaceId && lastVisible.current.record.id === visibleId
      ? lastVisible.current.record
      : fallback);
  return useRecordWithoutActivity(shown);
}

/**
 * Keeps the record of the page while only its activity times change. Each message saves them, and
 * only the session lists show them, so a send does not render the page again.
 */
function useRecordWithoutActivity(record: WorkspaceSession | null): WorkspaceSession | null {
  const [current, setCurrent] = useState(record);
  if (record === current) return current;
  if (record !== null && current !== null) {
    const { updatedAt, lastActivityAt } = current;
    if (replaceEqualDeep(current, { ...record, updatedAt, lastActivityAt }) === current)
      return current;
  }
  setCurrent(record);
  return record;
}

/**
 * Asks before an action leaves unsaved file tabs of the shown chat. A removed chat that waited for
 * its unsaved files leaves once none is left.
 */
function useChatFileTabsLeave(
  workspace: ActiveWorkspace,
  repoPath: string | null,
  panelOwner: SessionPanelOwner | null,
  leaveRemovedChat: () => void,
) {
  const { backgroundOperations } = useClientConnection();
  const ownerKey = panelOwner ? sessionPanelOwnerKey(panelOwner) : null;
  const sessionId = panelOwner?.kind === "chat" ? panelOwner.sessionId : null;
  const fileTabsLeave = useFileTabsLeaveController({
    ownerKey,
    repoPath,
    onDiscardDrafts: (drafts) => {
      if (sessionId === null) return;
      dropChatArchiveDrafts(
        backgroundOperations,
        { workspaceId: workspace.workspaceId, sessionId },
        drafts,
      );
    },
  });
  useFileTabsLeaveGuard(fileTabsLeave);
  const hasUnsavedFiles = useOwnerHasUnsavedFiles(ownerKey);
  useEffect(() => {
    if (!hasUnsavedFiles) leaveRemovedChat();
  }, [hasUnsavedFiles, leaveRemovedChat]);
  return fileTabsLeave;
}

function useWorkspaceSessionArchive({
  workspace,
  isActive,
  selectedId,
  guardWorkspaceChange,
}: {
  workspace: ActiveWorkspace;
  isActive: boolean;
  selectedId: string | null;
  guardWorkspaceChange: ReturnType<typeof useWorkspacePreviewTransitionGuard>["run"];
}) {
  const [archiveScope, setArchiveScope] = useState<{
    workspaceId: string;
    target: WorkspaceSession | null;
  }>({ workspaceId: workspace.workspaceId, target: null });
  const archiveTarget =
    archiveScope.workspaceId === workspace.workspaceId ? archiveScope.target : null;
  if (
    archiveScope.workspaceId !== workspace.workspaceId ||
    (!isActive && archiveScope.target !== null)
  ) {
    setArchiveScope({ workspaceId: workspace.workspaceId, target: null });
  }
  const { workspaceId } = workspace;
  const setArchiveTarget = useCallback(
    (target: WorkspaceSession | null) => setArchiveScope({ workspaceId, target }),
    [workspaceId],
  );
  const archive = useArchiveWorkspaceSession(
    workspace.workspaceId,
    archiveTarget?.id ?? selectedId,
  );
  const beginArchive = (
    { id: sessionId, runnerId }: WorkspaceSession,
    files: ArchiveSessionFiles,
  ) => {
    const apply = (archiveDrafts?: readonly ArchiveFileDraft[]) => {
      const archived = archive.submit(
        {
          workspaceId: workspace.workspaceId,
          runnerId,
          sessionId,
          confirmStop: true,
          ...files,
        },
        {
          workspaceLabel: workspace.workspaceName,
          targetLabel: archiveTarget ? workspaceSessionTitle(archiveTarget) : sessionId,
        },
        archiveDrafts,
      );
      setArchiveTarget(null);
      return archived;
    };
    if (sessionId === selectedId)
      guardWorkspaceChange(apply, undefined, { waitForSuccess: true, kind: "archive_chat" });
    else void apply();
  };
  return { archive, archiveTarget, setArchiveTarget, beginArchive };
}

function WorkspaceSessionDialogs({
  workspace,
  archiveTarget,
  archivePending,
  onArchiveCloseAutoFocus,
  onArchive,
  onArchiveClose,
}: {
  workspace: ActiveWorkspace;
  archiveTarget: WorkspaceSession | null;
  archivePending: boolean;
  onArchiveCloseAutoFocus: (event: Event) => void;
  onArchive: (session: WorkspaceSession, files: ArchiveSessionFiles) => void;
  onArchiveClose: () => void;
}): ReactElement | null {
  const archiveMounted = useDialogPresence(archiveTarget !== null);
  const lastArchiveTarget = useRef(archiveTarget);
  useLayoutEffect(() => {
    if (archiveTarget) lastArchiveTarget.current = archiveTarget;
  }, [archiveTarget]);
  // The closing dialog still needs its record after selection moves to the next chat.
  const closingTarget = archiveTarget ?? lastArchiveTarget.current;
  if (!archiveMounted || !closingTarget) return null;
  return (
    <WorkspaceSessionArchiveDialog
      key={closingTarget.id}
      open={archiveTarget !== null}
      onCloseAutoFocus={onArchiveCloseAutoFocus}
      workspaceId={workspace.workspaceId}
      record={closingTarget}
      isArchiving={archivePending}
      onArchive={(files) => onArchive(closingTarget, files)}
      onClose={onArchiveClose}
    />
  );
}
