import { AgentChatEarlierMessagesBar } from "./agent-chat-earlier-messages-bar";
import { usePendingMessageGlide } from "./use-pending-message-glide";
import { AgentChatPendingFirstMessage } from "./agent-chat-pending-first-message";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { AgentChatForkActionsContext } from "./agent-chat-fork-context";
import type { ToolPartSession } from "@openducktor/frontend-core/queries/agent-session-tool-part";
import { AgentOperationsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { ToolPartSessionContext } from "@openducktor/frontend-core/sessions/messages/use-tool-part-details";
import { AgentChatImageSessionContext } from "./agent-chat-image-session-context";
import type { AgentSessionLiveRef, AgentSessionScope } from "@openducktor/contracts";
import type { AgentSessionTodoItem } from "@openducktor/core";
import { AlertTriangle, Info, LoaderCircle, RefreshCcw, Sparkles } from "lucide-react";
import {
  memo,
  type ReactElement,
  type RefObject,
  use,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { TranscriptSessionsContext } from "@openducktor/frontend-core/sessions/transcript/transcript-session-references";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { useStableAgentSessionIdentity } from "@openducktor/frontend-core/lib/use-stable-agent-session-identity";
import { pendingInputIdentity } from "@openducktor/frontend-core/lib/pending-input-identity";
import { approvalRejectScope } from "@openducktor/frontend-core/sessions/pending-input/agent-session-approval-card-model";
import { AgentChatInterruptedTurnResume } from "./agent-chat-interrupted-turn-resume";
import { AgentChatWorktreeNotice } from "./agent-chat-worktree-notice";
import type { AgentChatThreadModel } from "./agent-chat.types";
import type { TaskWorktreeIssue } from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import type { AgentChatUserMessageAnchor } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { useAgentChatSettings } from "./agent-chat-settings-context";
import { AgentChatTurnGroup } from "./agent-chat-turn-group";
import {
  AgentChatTranscriptSkeleton,
  LeavingAgentChatTranscriptSkeleton,
} from "./agent-chat-transcript-skeleton";
import { AgentChatToolDetailsBeside } from "./agent-chat-tool-details-panel";
import {
  createToolDetailsStore,
  type ToolCallSource,
  ToolCallSourceContext,
  type ToolCallSourceContextValue,
  type ToolDetailsStore,
  ToolDetailsStoreContext,
} from "./agent-chat-tool-details-store";
import { createToolRunFoldStore, ToolRunActionsContext } from "./agent-chat-tool-run-folds";
import { AgentSessionApprovalCard } from "./agent-session-approval-card";
import { AgentSessionQuestionCard } from "./agent-session-question-card";
import { buildQuestionCardKey } from "@openducktor/frontend-core/sessions/pending-input/agent-session-question-keys";
import { MINIMAP_GUTTER_PX } from "./conversation-minimap/constants";
import { ConversationMinimap } from "./conversation-minimap/conversation-minimap";
import { useMinimapRailHeight } from "./conversation-minimap/use-minimap-rail-height";
import { AgentSessionTodoPanel } from "./agent-session-todo-panel";
import {
  getActionableSessionTodo,
  getVisibleSessionTodos,
} from "@openducktor/frontend-core/sessions/session-view/agent-session-todo-panel-model";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { ScrollToEdgeButton } from "./scroll-to-edge-button";
import {
  type AgentChatRenderedTurn,
  type AgentChatTranscriptView,
  useAgentChatRenderedTranscript,
} from "./use-agent-chat-rendered-transcript";
import type { AgentChatTranscriptNavigation } from "./use-agent-chat-transcript-navigation";
import type {
  AgentChatMessage,
  SessionHistoryPaginationState,
} from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  ChatCitationNavigatorContext,
  useTranscriptCitations,
} from "@/features/chat-citations/chat-citation-navigator";
import { ChatCitationOwnerContext } from "@/features/chat-citations/chat-citation-owner";
import { CitationSurface } from "@/features/chat-citations/citation-surface";
import { ArtifactCitationsContext } from "@/features/chat-citations/artifact-citations";

const useEarlierHistoryHandler = ({
  onLoadEarlierHistory,
  session,
  prepareLoadEarlier,
}: {
  onLoadEarlierHistory: AgentChatThreadModel["onLoadEarlierHistory"];
  session: AgentChatThreadModel["transcript"]["session"];
  prepareLoadEarlier: () => void;
}): (() => void) | null => {
  const operations = use(AgentOperationsContext);
  const loadEarlier = operations?.loadEarlierAgentSessionHistory;
  const identity = useStableAgentSessionIdentity(session);
  return useMemo<(() => void) | null>(() => {
    let loader: (() => void) | null = null;
    if (onLoadEarlierHistory !== undefined) {
      loader = onLoadEarlierHistory;
    } else if (identity && loadEarlier) {
      loader = () => {
        void loadEarlier(identity);
      };
    }
    if (!loader) return null;
    return () => {
      prepareLoadEarlier();
      loader();
    };
  }, [identity, loadEarlier, onLoadEarlierHistory, prepareLoadEarlier]);
};

const resolveThreadMeta = (model: AgentChatThreadModel, visitKey: number | string) => {
  const { session } = model.transcript;
  const sessionKey = JSON.stringify([
    model.transcript.workspaceId,
    session ? agentSessionIdentityKey(session) : null,
  ]);
  const hasVisibleTodo = getActionableSessionTodo(getVisibleSessionTodos(model.todos)) !== null;
  const hasWaitingInput =
    model.pendingQuestionRequests.length > 0 || model.pendingApprovalRequests.length > 0;
  const runtimeStatusMessage =
    model.isSessionWorking && session ? session.runtimeStatusMessage : null;
  return {
    sessionKey,
    collapseResetKey: JSON.stringify([sessionKey, visitKey]),
    runtimeStatusMessage,
    transcriptEmptyState: session === null ? model.emptyState : null,
    hasBottomStack: resolveHasBottomStack({
      hasSession: Boolean(session),
      hasWaitingInput,
      hasVisibleTodo,
      sessionAuxiliaryError: model.sessionAuxiliaryError,
      runtimeStatusMessage,
      hasInterruptedTurnResume: model.interruptedTurnResume !== undefined,
      hasWorktreeIssue: Boolean(model.worktreeIssue),
    }),
  };
};

export function AgentChatThread({
  model,
  visitKey = 0,
}: {
  model: AgentChatThreadModel;
  visitKey?: number | string;
}): ReactElement {
  const {
    transcript,
    runtimePresentation,
    isInteractionEnabled,
    modelCatalog,
    isStarting,
    pendingApprovalRequests,
    pendingQuestionRequests,
    subagentPendingApprovalCountBySessionKey,
    subagentPendingQuestionCountBySessionKey,
    todos,
    sessionAccentColor,
    canSubmitQuestionAnswers,
    isSubmittingQuestionByRequestId,
    onSubmitQuestionAnswers,
    canReplyToApprovals,
    isSubmittingApprovalByRequestId,
    approvalReplyErrorByRequestId,
    onReplyApproval,
    interruptedTurnResume,
    worktreeIssue = null,
    sessionAuxiliaryError,
    isSessionWorking,
    todoPanelCollapsed,
    onToggleTodoPanel,
    messagesContainerRef,
    scrollToBottomOnSendRef,
    topContent,
    pendingFirstMessage = null,
    onLoadEarlierHistory,
  } = model;
  const { session, target: transcriptTarget } = transcript;
  const {
    sessionKey,
    collapseResetKey,
    runtimeStatusMessage,
    transcriptEmptyState,
    hasBottomStack,
  } = resolveThreadMeta(model, visitKey);
  const { imageSessionRef, toolPartSession, toolDetails, ownToolDetails, toolCallSourceContext } =
    useTranscriptToolCalls({ transcript, sessionKey, runtimePresentation });
  const [toolRunFolds] = useState(createToolRunFoldStore);
  const {
    messagesContentRef,
    turnsClipRef,
    turnsRef,
    renderedTurns,
    windowStart,
    historyPagination,
    transcriptSessions,
    view: transcriptView,
    isNearBottom,
    isNearTop,
    scrollToBottom,
    scrollToTop,
    prepareLoadEarlier,
    toolRunActions,
    userMessageAnchors,
    navigation,
  } = useAgentChatRenderedTranscript({
    transcript,
    runtimePresentation,
    messagesContainerRef,
    scrollToBottomOnSendRef,
    toolRunFolds,
    hasPendingFirstMessage: pendingFirstMessage !== null,
  });
  const handleLoadEarlierHistory = useEarlierHistoryHandler({
    onLoadEarlierHistory,
    session,
    prepareLoadEarlier,
  });

  const citationOwnerKey = use(ChatCitationOwnerContext);
  const artifactCitations = use(ArtifactCitationsContext);
  const citations = useTranscriptCitations(
    {
      messages: session?.messages.items ?? NO_MESSAGES,
      navigation,
      containerRef: messagesContainerRef,
      openArtifact: artifactCitations?.navigator.open ?? null,
    },
    sessionKey,
  );

  return (
    <AgentChatForkActionsContext value={model.forkActions ?? null}>
      <ChatCitationNavigatorContext value={citations.navigator}>
        <CitationSurface
          registry={citations.navigator}
          ownerKey={citationOwnerKey}
          containerRef={messagesContainerRef}
          sourceOf={citations.sourceOf}
        >
          <AgentChatImageSessionContext value={imageSessionRef}>
            <ToolPartSessionContext value={toolPartSession}>
              <ToolDetailsStoreContext value={toolDetails}>
                <ToolCallSourceContext value={toolCallSourceContext}>
                  <ToolRunActionsContext value={toolRunActions}>
                    <div className="relative flex min-h-0 flex-1 flex-col [container-type:size]">
                      {/* Details beside the transcript take the width of its rows, not of its bottom cards. */}
                      <div className="flex min-h-0 flex-1">
                        <div className="@container-size/transcript relative flex min-h-0 min-w-0 flex-1 flex-col">
                          <TranscriptSessionsContext value={transcriptSessions}>
                            <AgentChatTranscript
                              topContent={topContent}
                              pendingFirstMessage={pendingFirstMessage}
                              windowStart={windowStart}
                              historyPagination={historyPagination}
                              onLoadEarlierHistory={handleLoadEarlierHistory}
                              emptyState={transcriptEmptyState}
                              modelCatalog={modelCatalog}
                              isStarting={isStarting}
                              isInteractionEnabled={isInteractionEnabled}
                              subagentPendingApprovalCountBySessionKey={
                                subagentPendingApprovalCountBySessionKey
                              }
                              subagentPendingQuestionCountBySessionKey={
                                subagentPendingQuestionCountBySessionKey
                              }
                              transcriptTarget={transcriptTarget}
                              runtimePresentation={runtimePresentation}
                              messagesContainerRef={messagesContainerRef}
                              messagesContentRef={messagesContentRef}
                              turnsClipRef={turnsClipRef}
                              turnsRef={turnsRef}
                              renderedTurns={renderedTurns}
                              view={transcriptView}
                              userMessageAnchors={userMessageAnchors}
                              navigation={navigation}
                            />
                          </TranscriptSessionsContext>
                          {session ? (
                            <div className="[@container_transcript_(height<7rem)]:hidden">
                              <ScrollToEdgeButton
                                edge="top"
                                visible={!isNearTop}
                                onClick={scrollToTop}
                              />
                              <ScrollToEdgeButton
                                edge="bottom"
                                visible={!isNearBottom}
                                onClick={scrollToBottom}
                              />
                            </div>
                          ) : null}
                        </div>
                        {ownToolDetails ? (
                          <AgentChatToolDetailsBeside store={ownToolDetails} />
                        ) : null}
                      </div>

                      {hasBottomStack ? (
                        <div className="min-h-0 overflow-y-auto">
                          <AgentChatBottomStack
                            sessionKey={sessionKey}
                            collapseResetKey={collapseResetKey}
                            interruptedTurnResume={interruptedTurnResume}
                            worktreeIssue={worktreeIssue}
                            resumeDisabled={!isInteractionEnabled || isStarting}
                            pendingQuestions={pendingQuestionRequests}
                            pendingApprovals={pendingApprovalRequests}
                            todos={todos}
                            canSubmitQuestionAnswers={canSubmitQuestionAnswers}
                            isSubmittingQuestionByRequestId={isSubmittingQuestionByRequestId}
                            onSubmitQuestionAnswers={onSubmitQuestionAnswers}
                            canReplyToApprovals={canReplyToApprovals}
                            runtimeSupportedApprovalReplyOutcomes={
                              runtimePresentation.supportedApprovalReplyOutcomes
                            }
                            isSubmittingApprovalByRequestId={isSubmittingApprovalByRequestId}
                            approvalReplyErrorByRequestId={approvalReplyErrorByRequestId}
                            onReplyApproval={onReplyApproval}
                            sessionAuxiliaryError={sessionAuxiliaryError}
                            runtimeStatusMessage={runtimeStatusMessage}
                            todoPanelCollapsed={todoPanelCollapsed}
                            isSessionWorking={isSessionWorking}
                            sessionAccentColor={sessionAccentColor}
                            onToggleTodoPanel={onToggleTodoPanel}
                          />
                        </div>
                      ) : null}
                    </div>
                  </ToolRunActionsContext>
                </ToolCallSourceContext>
              </ToolDetailsStoreContext>
            </ToolPartSessionContext>
          </AgentChatImageSessionContext>
        </CitationSurface>
      </ChatCitationNavigatorContext>
      {model.forkDialog}
    </AgentChatForkActionsContext>
  );
}

const NO_MESSAGES: readonly AgentChatMessage[] = [];

/** The session facts that the tool calls of a transcript read, and the store of their details. */
type TranscriptToolCalls = {
  imageSessionRef: AgentSessionLiveRef | null;
  toolPartSession: ToolPartSession | null;
  toolDetails: ToolDetailsStore;
  /** The store of details that the transcript shows beside itself, without session panels. */
  ownToolDetails: ToolDetailsStore | null;
  toolCallSourceContext: ToolCallSourceContextValue;
};

const useTranscriptToolCalls = ({
  transcript,
  sessionKey,
  runtimePresentation,
}: {
  transcript: AgentChatThreadModel["transcript"];
  sessionKey: string;
  runtimePresentation: AgentChatThreadModel["runtimePresentation"];
}): TranscriptToolCalls => {
  const { session, target: transcriptTarget, workspaceId } = transcript;
  // A page with session panels shows the details of a call in its right panel. Elsewhere, the
  // transcript shows them beside itself.
  const pageToolDetails = use(ToolDetailsStoreContext);
  const [ownToolDetails] = useState(createToolDetailsStore);
  const toolDetails = pageToolDetails ?? ownToolDetails;
  const runnerId = session?.runnerId;
  const runtimeKind = session?.runtimeKind;
  const workingDirectory = session?.workingDirectory ?? null;
  const externalSessionId = session?.externalSessionId;
  const imageSessionRef = useMemo(
    () =>
      workspaceId && runnerId && runtimeKind && workingDirectory && externalSessionId
        ? { runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId }
        : null,
    [runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId],
  );
  // Stabilize sessionScope by its primitive fields so streaming transcriptTarget updates never
  // churn ToolPartSessionContext or ToolCallSourceContext across completed tool rows.
  const rawScope = transcriptTarget?.sessionScope ?? null;
  const scopeKind = rawScope?.kind ?? null;
  const scopeWorkspaceId = rawScope?.workspaceId ?? null;
  const scopeTitle = rawScope?.kind === "repository" ? rawScope.title : undefined;
  const scopeTaskId = rawScope?.kind === "workflow" ? rawScope.taskId : null;
  const scopeRole = rawScope?.kind === "workflow" ? rawScope.role : null;
  const toolPartSessionScope = useMemo<AgentSessionScope | null>(() => {
    if (scopeKind === "repository" && scopeWorkspaceId !== null) {
      return scopeTitle !== undefined
        ? { kind: "repository", workspaceId: scopeWorkspaceId, title: scopeTitle }
        : { kind: "repository", workspaceId: scopeWorkspaceId };
    }
    if (
      scopeKind === "workflow" &&
      scopeWorkspaceId !== null &&
      scopeTaskId !== null &&
      scopeRole !== null
    ) {
      return {
        kind: "workflow",
        workspaceId: scopeWorkspaceId,
        taskId: scopeTaskId,
        role: scopeRole,
      };
    }
    return null;
  }, [scopeKind, scopeRole, scopeTaskId, scopeTitle, scopeWorkspaceId]);
  const toolPartSession = useMemo<ToolPartSession | null>(
    () => (imageSessionRef ? { ...imageSessionRef, sessionScope: toolPartSessionScope } : null),
    [imageSessionRef, toolPartSessionScope],
  );
  const chatSettings = useAgentChatSettings();
  const toolCallSource = useMemo<ToolCallSource>(
    () => ({
      key: sessionKey,
      runnerId: runnerId ?? transcriptTarget?.runnerId ?? null,
      workingDirectory,
      runtimePresentation,
      toolPartSession,
      chatSettings,
    }),
    [
      chatSettings,
      runnerId,
      runtimePresentation,
      sessionKey,
      transcriptTarget?.runnerId,
      workingDirectory,
      toolPartSession,
    ],
  );
  const sessionRef = useRef(session);
  const toolCallSourceContext = useMemo<ToolCallSourceContextValue>(
    () => ({ source: toolCallSource, sessionRef }),
    [toolCallSource],
  );
  // The details of a call of this transcript follow its live messages and its settings.
  useLayoutEffect(() => {
    sessionRef.current = session;
    toolDetails.syncTranscript(toolCallSource, session);
  }, [session, toolCallSource, toolDetails]);
  return {
    imageSessionRef,
    toolPartSession,
    toolDetails,
    ownToolDetails: pageToolDetails ? null : ownToolDetails,
    toolCallSourceContext,
  };
};

type AgentChatTranscriptProps = {
  topContent?: AgentChatThreadModel["topContent"];
  pendingFirstMessage: AgentChatComposerDraft | null;
  windowStart: number;
  historyPagination: SessionHistoryPaginationState | null;
  onLoadEarlierHistory: (() => void) | null;
  emptyState: AgentChatThreadModel["emptyState"];
  modelCatalog: AgentChatThreadModel["modelCatalog"];
  isStarting: boolean;
  isInteractionEnabled: boolean;
  transcriptTarget: AgentSessionTranscriptTarget | null;
  subagentPendingApprovalCountBySessionKey: AgentChatThreadModel["subagentPendingApprovalCountBySessionKey"];
  subagentPendingQuestionCountBySessionKey: AgentChatThreadModel["subagentPendingQuestionCountBySessionKey"];
  messagesContainerRef: AgentChatThreadModel["messagesContainerRef"];
  messagesContentRef: RefObject<HTMLDivElement | null>;
  turnsClipRef: RefObject<HTMLDivElement | null>;
  turnsRef: RefObject<HTMLDivElement | null>;
  renderedTurns: AgentChatRenderedTurn[];
  view: AgentChatTranscriptView;
  runtimePresentation: AgentChatThreadModel["runtimePresentation"];
  userMessageAnchors: AgentChatUserMessageAnchor[];
  navigation: AgentChatTranscriptNavigation;
};

const AgentChatTranscriptNotice = memo(function AgentChatTranscriptNotice({
  notice,
}: {
  notice: NonNullable<AgentChatThreadModel["transcript"]["notice"]>;
}): ReactElement {
  const isLoadingNotice = notice.severity === "loading";
  const action = notice.action;

  return (
    <div className="sticky top-0 z-20 mb-4">
      <div
        className={cn(
          "mx-auto flex max-w-3xl items-start gap-3 rounded-xl border px-4 py-3 text-sm shadow-sm backdrop-blur",
          isLoadingNotice
            ? "border-border bg-card/95 supports-[backdrop-filter]:bg-card/85"
            : "border-destructive-border bg-destructive-surface text-destructive-muted",
        )}
      >
        <div
          className={cn(
            "mt-0.5 rounded-full p-2",
            isLoadingNotice ? "bg-muted text-muted-foreground" : "text-destructive-muted",
          )}
        >
          {isLoadingNotice ? (
            <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <AlertTriangle className="size-4" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className={cn("font-medium", isLoadingNotice ? "text-foreground" : "")}>
            {notice.title}
          </p>
          <p className={isLoadingNotice ? "text-muted-foreground" : ""}>{notice.description}</p>
          {notice.details && notice.details.length > 0 ? (
            <details className="mt-2">
              <summary className="cursor-pointer select-none font-medium">Show details</summary>
              <dl className="mt-2 space-y-1 text-xs">
                {notice.details.map((detail) => (
                  <div key={detail.label} className="grid grid-cols-[auto_1fr] gap-2">
                    <dt className="font-medium">{detail.label}</dt>
                    <dd className="min-w-0 break-words font-mono">{detail.value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ) : null}
        </div>
        {action ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 border-destructive-border bg-card text-destructive-muted hover:bg-destructive-hover"
            disabled={action.disabled}
            onClick={action.onAction}
          >
            <RefreshCcw
              className={cn(
                "size-3.5",
                action.isPending ? "animate-spin motion-reduce:animate-none" : "",
              )}
            />
            {action.label}
          </Button>
        ) : null}
      </div>
    </div>
  );
});

type AgentChatBottomStackProps = {
  sessionKey: string;
  collapseResetKey: string;
  interruptedTurnResume: AgentChatThreadModel["interruptedTurnResume"];
  worktreeIssue: TaskWorktreeIssue | null;
  resumeDisabled: boolean;
  pendingQuestions: AgentChatThreadModel["pendingQuestionRequests"];
  pendingApprovals: AgentChatThreadModel["pendingApprovalRequests"];
  todos: readonly AgentSessionTodoItem[];
  sessionAuxiliaryError: string | null;
  runtimeStatusMessage: string | null;
  canSubmitQuestionAnswers: boolean;
  isSubmittingQuestionByRequestId: AgentChatThreadModel["isSubmittingQuestionByRequestId"];
  onSubmitQuestionAnswers: AgentChatThreadModel["onSubmitQuestionAnswers"];
  canReplyToApprovals: boolean;
  runtimeSupportedApprovalReplyOutcomes: AgentChatThreadModel["runtimePresentation"]["supportedApprovalReplyOutcomes"];
  isSubmittingApprovalByRequestId: AgentChatThreadModel["isSubmittingApprovalByRequestId"];
  approvalReplyErrorByRequestId: AgentChatThreadModel["approvalReplyErrorByRequestId"];
  onReplyApproval: AgentChatThreadModel["onReplyApproval"];
  todoPanelCollapsed: boolean;
  isSessionWorking: boolean;
  sessionAccentColor: string | undefined;
  onToggleTodoPanel: () => void;
};

function AgentChatTranscriptHeader({
  topContent,
  hidesWait,
  windowStart,
  historyPagination,
  onLoadEarlierHistory,
  view,
  emptyState,
  emptyStateDisabled,
}: {
  topContent: AgentChatThreadModel["topContent"];
  /** The pending first message shows, so a loader or an empty note does not take its place. */
  hidesWait: boolean;
  windowStart: number;
  historyPagination: SessionHistoryPaginationState | null;
  onLoadEarlierHistory: (() => void) | null;
  view: AgentChatTranscriptView;
  emptyState: AgentChatThreadModel["emptyState"];
  emptyStateDisabled: boolean;
}): ReactElement {
  return (
    <>
      {topContent}
      {view.kind === "content" && windowStart === 0 && historyPagination ? (
        <AgentChatEarlierMessagesBar
          pagination={historyPagination}
          onLoadEarlier={onLoadEarlierHistory}
        />
      ) : null}
      {view.kind === "content" &&
      view.notice &&
      !(hidesWait && view.notice.severity === "loading") ? (
        <AgentChatTranscriptNotice notice={view.notice} />
      ) : null}
      {view.kind === "skeleton" && !hidesWait ? (
        <AgentChatTranscriptSkeleton label={view.label} />
      ) : null}
      {view.kind === "content" && !view.notice && emptyState && !hidesWait ? (
        <AgentChatTranscriptEmptyState emptyState={emptyState} disabled={emptyStateDisabled} />
      ) : null}
    </>
  );
}

const AgentChatTranscript = memo(function AgentChatTranscript({
  topContent,
  pendingFirstMessage,
  windowStart,
  historyPagination,
  onLoadEarlierHistory,
  emptyState,
  modelCatalog,
  isStarting,
  isInteractionEnabled,
  transcriptTarget,
  subagentPendingApprovalCountBySessionKey,
  subagentPendingQuestionCountBySessionKey,
  messagesContainerRef,
  messagesContentRef,
  turnsClipRef,
  turnsRef,
  renderedTurns,
  view,
  runtimePresentation,
  userMessageAnchors,
  navigation,
}: AgentChatTranscriptProps): ReactElement {
  // The frame holds the scroll container and the minimap rail, which stays outside the container.
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const showsPendingFirstMessage = pendingFirstMessage !== null && userMessageAnchors.length === 0;
  const pendingMessageRef = usePendingMessageGlide({
    pendingMessage: showsPendingFirstMessage ? pendingFirstMessage : null,
    userRowKey: userMessageAnchors[0]?.rowKey ?? null,
    turnsRef,
  });
  // The pending message already takes the gutter, so nothing moves when the session reports it.
  const minimapRailMaxHeight = useMinimapRailHeight(
    frame,
    showsPendingFirstMessage ? 1 : userMessageAnchors.length,
  );

  return (
    <div ref={setFrame} className="relative flex min-h-0 flex-1 flex-col">
      {/* Before the rows, so the rows that come in paint above the skeleton that leaves. */}
      <LeavingAgentChatTranscriptSkeleton view={view} />
      <div
        ref={messagesContainerRef}
        className="agent-chat-scroll-region hide-scrollbar relative min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-4"
        // The gutter keeps the resting ticks clear of the messages.
        style={minimapRailMaxHeight === null ? undefined : { paddingLeft: MINIMAP_GUTTER_PX }}
      >
        {/* A skeleton fills the transcript and clips its turns, so it never scrolls. */}
        <div
          ref={messagesContentRef}
          className={view.kind === "skeleton" ? "flex h-full flex-col" : undefined}
        >
          <AgentChatTranscriptHeader
            topContent={topContent}
            hidesWait={showsPendingFirstMessage}
            windowStart={windowStart}
            historyPagination={historyPagination}
            onLoadEarlierHistory={onLoadEarlierHistory}
            view={view}
            emptyState={emptyState}
            emptyStateDisabled={!isInteractionEnabled || isStarting}
          />
          {showsPendingFirstMessage ? (
            <div ref={pendingMessageRef}>
              <AgentChatPendingFirstMessage composer={pendingFirstMessage} />
            </div>
          ) : null}

          <div ref={turnsClipRef}>
            <div ref={turnsRef}>
              {renderedTurns.map((turn) => (
                <AgentChatTurnGroup
                  key={turn.key}
                  turn={turn}
                  modelCatalog={modelCatalog}
                  transcriptTarget={transcriptTarget}
                  runtimePresentation={runtimePresentation}
                  subagentPendingApprovalCountBySessionKey={
                    subagentPendingApprovalCountBySessionKey
                  }
                  subagentPendingQuestionCountBySessionKey={
                    subagentPendingQuestionCountBySessionKey
                  }
                />
              ))}
            </div>
          </div>
        </div>
      </div>
      {minimapRailMaxHeight !== null && frame && !showsPendingFirstMessage ? (
        <ConversationMinimap
          anchors={userMessageAnchors}
          navigation={navigation}
          railMaxHeight={minimapRailMaxHeight}
          frame={frame}
        />
      ) : null}
    </div>
  );
});

/** The note of a transcript without a session, with its action, such as a kickoff. */
function AgentChatTranscriptEmptyState({
  emptyState,
  disabled,
}: {
  emptyState: NonNullable<AgentChatThreadModel["emptyState"]>;
  disabled: boolean;
}): ReactElement {
  return (
    <div className="space-y-3 rounded-lg border border-dashed border-input bg-card p-4 text-sm text-muted-foreground">
      <p>{emptyState.title}</p>
      {emptyState.actionLabel && emptyState.onAction ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={emptyState.onAction}
        >
          <Sparkles className="size-3.5" />
          {emptyState.actionLabel}
        </Button>
      ) : null}
    </div>
  );
}

const AgentChatBottomStack = memo(function AgentChatBottomStack({
  sessionKey,
  collapseResetKey,
  interruptedTurnResume,
  worktreeIssue,
  resumeDisabled,
  pendingQuestions,
  pendingApprovals,
  todos,
  sessionAuxiliaryError,
  runtimeStatusMessage,
  canSubmitQuestionAnswers,
  isSubmittingQuestionByRequestId,
  onSubmitQuestionAnswers,
  canReplyToApprovals,
  runtimeSupportedApprovalReplyOutcomes,
  isSubmittingApprovalByRequestId,
  approvalReplyErrorByRequestId,
  onReplyApproval,
  todoPanelCollapsed,
  isSessionWorking,
  sessionAccentColor,
  onToggleTodoPanel,
}: AgentChatBottomStackProps): ReactElement {
  const hasVisibleTodo = getActionableSessionTodo(getVisibleSessionTodos(todos)) !== null;
  const shouldAddComposerGap = !hasVisibleTodo;

  return (
    <div
      className={cn(
        "agent-chat-bottom-stack shrink-0 space-y-2 px-4 pt-3",
        shouldAddComposerGap ? "pb-3" : "pb-0",
      )}
    >
      {worktreeIssue ? (
        <AgentChatWorktreeNotice key={worktreeIssue.taskId} {...worktreeIssue} />
      ) : interruptedTurnResume ? (
        <AgentChatInterruptedTurnResume {...interruptedTurnResume} disabled={resumeDisabled} />
      ) : null}

      {pendingQuestions.map((request) => (
        <AgentSessionQuestionCard
          key={buildQuestionCardKey(sessionKey, request)}
          request={request}
          collapseResetKey={collapseResetKey}
          disabled={!canSubmitQuestionAnswers}
          isSubmitting={Boolean(isSubmittingQuestionByRequestId[request.requestId])}
          onSubmit={onSubmitQuestionAnswers}
        />
      ))}

      {pendingApprovals.map((request) => (
        <div
          key={JSON.stringify([sessionKey, "permission", pendingInputIdentity(request)])}
          className="relative z-30"
        >
          <AgentSessionApprovalCard
            request={request}
            rejectScope={approvalRejectScope(request, pendingApprovals)}
            collapseResetKey={collapseResetKey}
            runtimeSupportedReplyOutcomes={runtimeSupportedApprovalReplyOutcomes}
            disabled={!canReplyToApprovals}
            isSubmitting={Boolean(isSubmittingApprovalByRequestId[request.requestId])}
            errorMessage={approvalReplyErrorByRequestId[request.requestId]}
            onReply={onReplyApproval}
          />
        </div>
      ))}

      {sessionAuxiliaryError ? (
        <div
          role="alert"
          className="rounded-md border border-destructive-border bg-destructive-surface px-3 py-2 text-sm text-destructive-surface-foreground"
          data-notification-attention-kind="error"
          tabIndex={-1}
        >
          {sessionAuxiliaryError}
        </div>
      ) : null}

      {runtimeStatusMessage ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-info-border bg-info-surface px-3 py-2 text-sm text-info-surface-foreground"
        >
          <Info className="mt-0.5 size-4 shrink-0 text-info-accent" aria-hidden="true" />
          <span>{runtimeStatusMessage}</span>
        </div>
      ) : null}

      <AgentSessionTodoPanel
        todos={todos}
        collapsed={todoPanelCollapsed}
        isSessionWorking={isSessionWorking}
        accentColor={sessionAccentColor}
        onToggleCollapse={onToggleTodoPanel}
      />
    </div>
  );
});

const resolveHasBottomStack = (input: {
  hasSession: boolean;
  hasWaitingInput: boolean;
  hasVisibleTodo: boolean;
  sessionAuxiliaryError: string | null;
  runtimeStatusMessage: string | null;
  hasInterruptedTurnResume: boolean;
  hasWorktreeIssue: boolean;
}): boolean =>
  input.sessionAuxiliaryError !== null ||
  input.hasWorktreeIssue ||
  (input.hasSession &&
    (input.hasWaitingInput ||
      input.hasVisibleTodo ||
      input.runtimeStatusMessage !== null ||
      input.hasInterruptedTurnResume));
